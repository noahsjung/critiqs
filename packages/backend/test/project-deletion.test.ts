import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { PROJECT_RESTORE_WINDOW_DAYS, PROJECT_RESTORE_WINDOW_MS } from "@critiqs/core";
import { frameHostHash } from "@critiqs/server/review-links";
import { sha256Hex } from "@critiqs/server";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { anchor, reviewer, setup, upload } from "./harness";

const SECRET = "proxy-secret-for-tests-0123456789abcdefghij";
const ENV: Record<string, string> = {
  CRITIQS_REVIEW_PROXY_URL: "http://review.localhost:5260",
  CRITIQS_PROXY_SECRET: SECRET,
  CRITIQS_WEB_URL: "https://critiqs.example",
  CONVEX_SITE_URL: "https://test.convex.site",
  CRITIQS_AUTH_ISSUER: "https://test.convex.site",
};
const CLEARED = ["CRITIQS_WEB_RISK_API_KEY", "CRITIQS_REVIEW_TEST_UNSAFE_HOSTS", "RESEND_API_KEY", "CRITIQS_EMAIL_FROM", "CRITIQS_PLANS"];
const saved = new Map<string, string | undefined>();
const nativeFetch = globalThis.fetch;

beforeEach(() => {
  for (const name of [...Object.keys(ENV), ...CLEARED]) saved.set(name, process.env[name]);
  Object.assign(process.env, ENV);
  for (const name of CLEARED) delete process.env[name];
});

afterEach(() => {
  globalThis.fetch = nativeFetch;
  setSystemTime();
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

async function errorCode(work: Promise<unknown>): Promise<string | null> {
  try {
    await work;
    return null;
  } catch (error) {
    return (error as { data?: { code?: string } }).data?.code ?? "error";
  }
}

async function resolve(t: ReturnType<typeof setup>, frameOrigin: string) {
  const label = new URL(frameOrigin).hostname.split(".")[0]!;
  const response = await t.fetch("/internal/review/v1/resolve", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${SECRET}` },
    body: JSON.stringify({ hostHash: await frameHostHash(label) }),
  });
  return { status: response.status, body: response.ok ? ((await response.json()) as { kind: string }) : null };
}

test("Convex: /critiqs/config advertises projectDeletion and /critiqs/health reports soft-deleted projects as missing", async () => {
  const t = setup();
  const config = (await (await t.fetch("/critiqs/config")).json()) as Record<string, unknown>;
  expect(config.projectDeletion).toBe(true);

  const dana = t.withIdentity(reviewer("Dana"));
  const anyoneId = await dana.mutation(api.projects.create, { name: "Public proto", reviewUrl: "https://proto.acme.com", reviewAccess: "anyone" });
  const orgOnlyId = await dana.mutation(api.projects.create, { name: "Org proto", reviewUrl: "https://org.acme.com" });
  await dana.mutation(api.projects.setReviewAccess, { projectId: orgOnlyId, reviewAccess: "organization" });

  expect((await (await t.fetch(`/critiqs/health?projectId=${anyoneId}`)).json()).project).toBe("found");
  expect((await (await dana.fetch(`/critiqs/health?projectId=${orgOnlyId}`)).json()).project).toBe("found");

  await dana.mutation(api.projects.remove, { projectId: anyoneId });
  await dana.mutation(api.projects.remove, { projectId: orgOnlyId });

  // Soft-deleted projects answer "missing" so <Critiqs /> hides cleanly on host apps.
  expect((await (await t.fetch(`/critiqs/health?projectId=${anyoneId}`)).json()).project).toBe("missing");
  expect((await (await dana.fetch(`/critiqs/health?projectId=${orgOnlyId}`)).json()).project).toBe("missing");

  // Restoring makes health answer "found" again.
  await dana.mutation(api.projects.restore, { projectId: anyoneId });
  expect((await (await t.fetch(`/critiqs/health?projectId=${anyoneId}`)).json()).project).toBe("found");
});

test("Convex: soft delete immediately revokes review links, ends shared builds, deletes leases, and blocks mockups and captures", async () => {
  const t = setup();
  const dana = t.withIdentity(reviewer("Dana"));
  const projectId = await dana.mutation(api.projects.create, { name: "Proto" });

  // 1. Active live review link + active lease.
  const createdLink = await dana.mutation(api.reviewLinks.createLive, { projectId, address: "https://app.acme.com/home" });
  await t.finishAllScheduledFunctions(() => undefined);
  const linkKey = createdLink.url.split("/r/")[1]!;
  const opened = await dana.mutation(api.reviewLinks.open, { key: linkKey });
  expect(opened.kind).toBe("ready");
  if (opened.kind !== "ready") throw new Error("expected ready lease");
  expect(await resolve(t, opened.entry.origin)).toMatchObject({ status: 200, body: { kind: "site" } });

  // 2. Ready shared build.
  const htmlBytes = new TextEncoder().encode("<!doctype html><h1>Hello</h1>");
  const digest = await sha256Hex(htmlBytes);
  const begun = await dana.mutation(api.reviewBuilds.begin, {
    projectId,
    files: [{ path: "index.html", size: htmlBytes.byteLength, sha256: digest }],
    spa: true,
  });
  const uploadPath = new URL(begun.uploads[0]!.url);
  const uploadResponse = await t.fetch(`${uploadPath.pathname}${uploadPath.search}`, { method: "POST", body: htmlBytes });
  expect(uploadResponse.status).toBe(201);
  const published = await dana.mutation(api.reviewBuilds.publish, { buildId: begun.buildId });

  // 3. Mockup + snapshot + thread capture.
  const snapshotFileId = await upload(dana, projectId, "<html><body><main>Draft</main></body></html>", { purpose: "pageCopy", type: "text/html" });
  const mockupId = await dana.action(api.mockups.create, {
    projectId,
    title: "Hero tweak",
    source: { url: "https://app.acme.com/home", screen: "home", viewState: {}, revision: null, persona: null },
    snapshot: { storageId: snapshotFileId as Id<"_storage">, width: 1280, height: 800, scrollY: 0, viewportHeight: 800, capturedAt: Date.now() },
  });
  const mockupDetail = await dana.query(api.mockups.get, { mockupId });
  const snapshotId = mockupDetail.snapshots[0]!._id;

  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
  const captureFileId = await upload(dana, projectId, pngBytes, { purpose: "capture", type: "image/png" });
  const threadId = await dana.mutation(api.threads.create, {
    projectId,
    anchor,
    body: "Capture test",
    tags: [],
    capture: { status: "captured", storageId: captureFileId as Id<"_storage"> },
  });
  expect((await dana.fetch(`/capture?threadId=${threadId}`)).status).toBe(200);
  expect((await dana.fetch(`/mockup/snapshot?snapshotId=${snapshotId}`)).status).toBe(200);

  // Soft-delete the project.
  await dana.mutation(api.projects.remove, { projectId });

  // Review link & shared build are immediately revoked/deleted, lease ended, proxy resolves as denied.
  const linkRow = await t.run((ctx) => ctx.db.get(createdLink.linkId));
  const buildRow = await t.run((ctx) => ctx.db.get(published.buildId));
  const shareLinkRow = await t.run((ctx) => ctx.db.get(published.linkId));
  expect(linkRow?.status).toBe("revoked");
  expect(buildRow?.status).toBe("deleted");
  expect(shareLinkRow?.status).toBe("revoked");
  expect((await dana.query(api.reviewLinks.leaseState, { leaseId: opened.entry.leaseId, renewalSecret: opened.entry.renewalSecret })).kind).toBe("ended");
  expect((await dana.mutation(api.reviewLinks.renew, { leaseId: opened.entry.leaseId, renewalSecret: opened.entry.renewalSecret })).kind).toBe("ended");
  expect((await dana.mutation(api.reviewLinks.open, { key: linkKey })).kind).toBe("unavailable");
  expect((await resolve(t, opened.entry.origin)).status).toBe(404);
  expect(await errorCode(dana.mutation(api.reviewLinks.createLive, { projectId, address: "https://app.acme.com/" }))).toBe("forbidden");

  // Mockups and captures reject reads & writes.
  expect(await errorCode(dana.query(api.mockups.list, { projectId, screen: "home" }))).toBe("not-found");
  expect(await errorCode(dana.query(api.mockups.get, { mockupId }))).toBe("not-found");
  expect(await errorCode(dana.mutation(api.mockups.rename, { mockupId, title: "Nope" }))).toBe("not-found");
  expect(await errorCode(dana.mutation(api.captures.generateUploadUrl, { projectId }))).toBe("not-found");
  expect((await dana.fetch(`/capture?threadId=${threadId}`)).status).toBe(404);
  expect((await dana.fetch(`/mockup/snapshot?snapshotId=${snapshotId}`)).status).toBe(404);
});

test("Convex: soft delete emails organization admins once (idempotent) and indexes purgeAfter", async () => {
  process.env.RESEND_API_KEY = "re_test_key";
  process.env.CRITIQS_EMAIL_FROM = "Critiqs <noreply@critiqs.example>";
  const sent: { to: string; subject: string; text: string; idempotencyKey: string | null }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "https://api.resend.com/emails") {
      const body = JSON.parse(String(init?.body)) as { to: string[]; subject: string; text: string };
      const headers = new Headers(init?.headers);
      sent.push({
        to: body.to[0]!,
        subject: body.subject,
        text: body.text,
        idempotencyKey: headers.get("Idempotency-Key"),
      });
      return Response.json({ id: "email_1" });
    }
    return await nativeFetch(input, init);
  }) as typeof fetch;

  const start = Date.UTC(2026, 11, 7, 16, 0, 0);
  setSystemTime(new Date(start));
  const t = setup();
  const dana = t.withIdentity(reviewer("Dana"));
  const kim = t.withIdentity(reviewer("Kim"));
  const lee = t.withIdentity(reviewer("Lee"));
  const projectId = await dana.mutation(api.projects.create, { name: "Billing portal" });
  const [org] = await dana.query(api.organizations.mine, {});
  await dana.mutation(api.organizations.invite, { organizationId: org!.id, email: "kim@example.com", role: "admin" });
  await dana.mutation(api.organizations.invite, { organizationId: org!.id, email: "lee@example.com", role: "member" });
  await kim.mutation(api.users.sync, {});
  await lee.mutation(api.users.sync, {});
  await t.finishAllScheduledFunctions(() => undefined);
  sent.length = 0;

  const first = await kim.mutation(api.projects.remove, { projectId });
  await t.finishAllScheduledFunctions(() => undefined);
  expect(first.deletedAt).toBeGreaterThanOrEqual(start);
  expect(first.purgeAfter).toBe(first.deletedAt + PROJECT_RESTORE_WINDOW_MS);
  expect(sent.map((e) => e.to).sort()).toEqual(["dana@example.com", "kim@example.com"]);
  for (const email of sent) {
    expect(email.subject).toBe("Billing portal was deleted from Dana's organization");
    expect(email.text).toContain("Kim (kim@example.com) deleted the project Billing portal from Dana's organization on Dec 7, 2026 (UTC).");
    expect(email.text).toContain("It's kept until Jan 6, 2027 (UTC).");
    expect(email.text).toContain("https://critiqs.example/projects");
    expect(email.text).toContain("deleted for good.");
    expect(email.text).toContain("You get this email as an admin of Dana's organization.");
    expect(email.idempotencyKey).toContain(`critiqs-project-deleted:${projectId}:${first.deletedAt}:`);
  }

  // Calling remove a second time is idempotent and sends no additional email.
  const second = await dana.mutation(api.projects.remove, { projectId });
  await t.finishAllScheduledFunctions(() => undefined);
  expect(second).toEqual(first);
  expect(sent).toHaveLength(2);

  // Verify the by_purge_after index finds expired projects cleanly.
  const beforeDue = await t.run((ctx) =>
    ctx.db
      .query("projects")
      .withIndex("by_purge_after", (q) => q.gt("purgeAfter", 0).lte("purgeAfter", first.purgeAfter - 1))
      .collect(),
  );
  expect(beforeDue).toEqual([]);
  const atDue = await t.run((ctx) =>
    ctx.db
      .query("projects")
      .withIndex("by_purge_after", (q) => q.gt("purgeAfter", 0).lte("purgeAfter", first.purgeAfter))
      .collect(),
  );
  expect(atDue.map((p) => p._id)).toEqual([projectId]);

  // Verify recentlyDeleted lists the project for admins and not for regular members.
  expect((await dana.query(api.projects.recentlyDeleted, {})).projects.map((p) => p._id)).toEqual([projectId]);
  expect((await lee.query(api.projects.recentlyDeleted, {})).projects).toEqual([]);
});

test("Convex: soft delete clears Allow Critiqs verification and recheck schedule so restore requires re-verification", async () => {
  const start = Date.UTC(2026, 11, 7, 16, 0, 0);
  setSystemTime(new Date(start));
  const t = setup();
  const dana = t.withIdentity(reviewer("Dana"));
  const projectId = await dana.mutation(api.projects.create, { name: "Protected app", reviewUrl: "https://app.acme.com/" });

  // Seed a verified Allow Critiqs row with a scheduled recheck.
  const danaUser = (await t.run((ctx) => ctx.db.query("users").collect()))[0]!;
  const allowId = await t.run((ctx) =>
    ctx.db.insert("reviewAllow", {
      projectId,
      origin: "https://app.acme.com",
      version: 1,
      verifiedAt: start,
      recheckAt: start + 24 * 60 * 60_000,
      createdBy: danaUser._id,
      createdAt: start,
    }),
  );

  // Soft delete clears both verifiedAt and recheckAt so restore cannot resume an un-rechecked allowance.
  await dana.mutation(api.projects.remove, { projectId });
  const afterDelete = await t.run((ctx) => ctx.db.get(allowId));
  expect(afterDelete?.verifiedAt).toBeUndefined();
  expect(afterDelete?.recheckAt).toBeUndefined();

  // Even if a verified row somehow still hit startRecheck while deleted, startRecheck clears both fields.
  await t.run((ctx) => ctx.db.patch(allowId, { verifiedAt: start, recheckAt: start }));
  const recheck = await t.mutation(internal.reviewAllow.startRecheck, { rowId: allowId });
  expect(recheck).toBeNull();
  const afterRecheck = await t.run((ctx) => ctx.db.get(allowId));
  expect(afterRecheck?.verifiedAt).toBeUndefined();
  expect(afterRecheck?.recheckAt).toBeUndefined();

  // After restore, the allowance stays unverified until re-checked.
  await dana.mutation(api.projects.restore, { projectId });
  const afterRestore = await t.run((ctx) => ctx.db.get(allowId));
  expect(afterRestore?.verifiedAt).toBeUndefined();
  expect(afterRestore?.recheckAt).toBeUndefined();
});

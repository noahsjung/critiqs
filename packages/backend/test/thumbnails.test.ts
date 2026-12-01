import { afterEach, expect, setSystemTime, test } from "bun:test";
import { THUMBNAIL_RULES } from "@critiqs/core";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { jpegFile } from "@critiqs/server/test-images";
import { anchor, reviewer, setup, upload } from "./harness";

const keys = ["CONVEX_SITE_URL", "CRITIQS_AUTH_ISSUER"];
const original = new Map(keys.map((key) => [key, process.env[key]]));
afterEach(() => {
  setSystemTime();
  for (const key of keys) {
    const value = original.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

async function fixture() {
  process.env.CONVEX_SITE_URL = "https://test.convex.site";
  setSystemTime(new Date("2026-11-29T12:00:00Z"));
  const t = setup();
  const dana = t.withIdentity(reviewer("Dana"));
  const lee = t.withIdentity(reviewer("Lee"));
  const riley = t.withIdentity(reviewer("Riley"));
  const projectId = await dana.mutation(api.projects.create, { name: "Acme" });
  const organizationId = (await dana.query(api.projects.get, { projectId })).organization!.id as Id<"organizations">;
  await lee.mutation(api.users.sync, {});
  await t.run(async (ctx) => {
    const user = await ctx.db.query("users").withIndex("by_token", (q) => q.eq("tokenIdentifier", "https://auth.example|lee")).unique();
    await ctx.db.insert("memberships", { organizationId, userId: user!._id, role: "member", createdAt: Date.now() });
  });
  const jpeg = (who: typeof dana, body: BlobPart = jpegFile()) => upload(who, projectId, body, { type: "image/jpeg" }) as Promise<Id<"_storage">>;
  const served = async (path: string) => new Uint8Array(await (await dana.fetch(path)).arrayBuffer());
  const thumbnailOf = async () => (await dana.query(api.projects.workspace, {})).projects.find((project) => project._id === projectId)!.thumbnail;
  return { t, dana, lee, riley, projectId, jpeg, served, thumbnailOf };
}

test("a member's uploaded screenshot becomes the project's thumbnail, served through the protected capture route", async () => {
  const f = await fixture();
  expect(await f.thumbnailOf()).toBeNull();
  const fileId = await f.jpeg(f.lee);
  await f.lee.mutation(api.projects.setThumbnail, { projectId: f.projectId, fileId });

  const thumbnail = (await f.thumbnailOf())!;
  expect(thumbnail).toEqual({ url: `https://test.convex.site/capture?thumbnail=${f.projectId}&at=${Date.now()}`, capturedAt: Date.now() });
  // The address names the project, never the stored file, and grants nothing without a sign-in that may read the project.
  expect(thumbnail.url).not.toContain(fileId);
  const path = new URL(thumbnail.url).pathname + new URL(thumbnail.url).search;
  const served = await f.dana.fetch(path);
  expect(served.status).toBe(200);
  expect(new Uint8Array(await served.arrayBuffer())).toEqual(jpegFile());
  expect(served.headers.get("Cache-Control")).toBe("private, no-store");
  expect(served.headers.get("Content-Security-Policy")).toContain("sandbox");
  expect((await f.t.fetch(path)).status).toBe(401);
  // Only its owners and organization members read it: a reviewer of a project open to anyone doesn't.
  expect((await f.lee.fetch(path)).status).toBe(200);
  expect((await f.riley.fetch(path)).status).toBe(403);
  await f.dana.mutation(api.projects.setReviewAccess, { projectId: f.projectId, reviewAccess: "organization" });
  expect((await f.riley.fetch(path)).status).toBe(403);
  expect((await f.lee.fetch(path)).status).toBe(200);
});

test("only the uploader's fresh screenshot for this project attaches, once, and never as a thread's image too", async () => {
  const f = await fixture();
  const danas = await f.jpeg(f.dana);
  await expect(f.lee.mutation(api.projects.setThumbnail, { projectId: f.projectId, fileId: danas })).rejects.toThrow("not uploaded by you");
  const other = await f.dana.mutation(api.projects.create, { name: "Other" });
  await expect(f.dana.mutation(api.projects.setThumbnail, { projectId: other, fileId: danas })).rejects.toThrow("not uploaded by you");
  // Another reviewer may upload to a project open to anyone, but not set its thumbnail.
  const rileys = await f.jpeg(f.riley);
  await expect(f.riley.mutation(api.projects.setThumbnail, { projectId: f.projectId, fileId: rileys })).rejects.toThrow("owners and its organization's members");

  await f.dana.mutation(api.projects.setThumbnail, { projectId: f.projectId, fileId: danas });
  await expect(
    f.dana.mutation(api.threads.create, { projectId: f.projectId, anchor, body: "Look", tags: [], capture: { status: "captured", storageId: danas } }),
  ).rejects.toThrow("This image is already a project's thumbnail.");
});

test("an upload whose bytes aren't a PNG or JPEG never replaces the thumbnail, whatever type it declared", async () => {
  const f = await fixture();
  const kept = await f.jpeg(f.dana);
  await f.dana.mutation(api.projects.setThumbnail, { projectId: f.projectId, fileId: kept });
  setSystemTime(new Date(Date.now() + THUMBNAIL_RULES.intervalMs));
  for (const body of ["plain text, not a picture", "<svg xmlns='http://www.w3.org/2000/svg'/>", jpegFile(THUMBNAIL_RULES.maxWidth + 1, 800)]) {
    const fileId = await f.jpeg(f.dana, body);
    await expect(f.dana.mutation(api.projects.setThumbnail, { projectId: f.projectId, fileId })).rejects.toThrow(/must be a PNG or JPEG image|limited to 1280 by 4096 pixels/);
  }
  const thumbnail = (await f.thumbnailOf())!;
  expect(thumbnail.capturedAt).toBe(Date.now() - THUMBNAIL_RULES.intervalMs);
  expect(await f.served(new URL(thumbnail.url).pathname + new URL(thumbnail.url).search)).toEqual(jpegFile());
});

test("a new thumbnail, at most once an hour, replaces the old one and deletes its stored file", async () => {
  const f = await fixture();
  const first = await f.jpeg(f.dana, jpegFile(1280, 801));
  await f.dana.mutation(api.projects.setThumbnail, { projectId: f.projectId, fileId: first });
  const second = await f.jpeg(f.lee, jpegFile(1280, 802));
  await expect(f.lee.mutation(api.projects.setThumbnail, { projectId: f.projectId, fileId: second })).rejects.toThrow("less than an hour ago");

  setSystemTime(new Date(Date.now() + THUMBNAIL_RULES.intervalMs));
  const third = await f.jpeg(f.lee, jpegFile(1280, 803));
  await f.lee.mutation(api.projects.setThumbnail, { projectId: f.projectId, fileId: third });
  const thumbnail = (await f.thumbnailOf())!;
  expect(thumbnail.capturedAt).toBe(Date.now());
  expect(await f.served(new URL(thumbnail.url).pathname + new URL(thumbnail.url).search)).toEqual(jpegFile(1280, 803));
  expect(await f.t.run((ctx) => ctx.db.system.get(first))).toBeNull();
  expect(await f.t.run((ctx) => ctx.db.query("uploads").withIndex("by_storage", (q) => q.eq("storageId", first)).first())).toBeNull();
});

test("an image larger than a thumbnail may be is refused", async () => {
  const f = await fixture();
  const large = await f.jpeg(f.dana, jpegFile(1280, 800, THUMBNAIL_RULES.maxBytes + 1));
  await expect(f.dana.mutation(api.projects.setThumbnail, { projectId: f.projectId, fileId: large })).rejects.toThrow("limited to 500 KB");
  expect(await f.thumbnailOf()).toBeNull();
});

test("the deployment reports thumbnails", async () => {
  process.env.CRITIQS_AUTH_ISSUER = "https://auth.example";
  const t = setup();
  const config = await (await t.fetch("/critiqs/config")).json();
  expect(config.thumbnails).toBe(true);
});

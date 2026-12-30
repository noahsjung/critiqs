import { loadExport } from "@critiqs/core";
import { Database } from "bun:sqlite";
import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressCheckDeps } from "../src/address-check.ts";
import { createCritiqsHandler, type CritiqsAiOptions, type CritiqsHandler, type HostUser } from "../src/http/index.ts";
import { ADDRESS_CHECKS_PER_HOUR, ADDRESS_CHECKS_PER_PERSON_PER_HOUR, claimAddressCheck } from "../src/onboarding.ts";
import { MailError, type Mailer, type MailMessage } from "../src/signin.ts";
import { bunDriver } from "../src/sqlite/index.ts";
import { anchor } from "./contract.ts";
import { browser, signIn, SITE } from "./http-browser.ts";
const handlers: CritiqsHandler[] = [];
afterEach(() => {
  for (const handler of handlers.splice(0)) handler.close();
});

async function server(
  options: {
    identify?: (request: Request) => HostUser | null;
    mail?: MailMessage[];
    database?: Database;
    ai?: CritiqsAiOptions;
    aiFetch?: typeof fetch;
    addressCheck?: AddressCheckDeps | false;
    webUrl?: string;
    publicUrl?: string;
    mailer?: Mailer;
  } = {},
) {
  const sent = options.mail ?? [];
  const handler = await createCritiqsHandler({
    database: bunDriver(options.database ?? new Database(":memory:")),
    identify: options.identify,
    ai: options.ai,
    ...(options.aiFetch === undefined ? {} : { aiFetch: options.aiFetch }),
    ...(options.addressCheck === undefined ? {} : { addressCheck: options.addressCheck }),
    ...(options.webUrl === undefined ? {} : { webUrl: options.webUrl }),
    ...(options.publicUrl === undefined ? {} : { publicUrl: options.publicUrl }),
    mailer: options.mailer ?? { send: async (message) => void sent.push(message) },
  });
  handlers.push(handler);
  return { handler, sent };
}

test("a change and the version clients poll commit together: when the version can't move, the change rolls back", async () => {
  const database = new Database(":memory:");
  const mail: MailMessage[] = [];
  const { handler } = await server({ database, mail });
  const dana = await signIn(handler, mail, "dana@example.com", "Dana");
  const version = async () => (await (await handler.fetch(new Request(`${SITE}/critiqs/changes`))).json()).version as number;
  const projectId = (await dana.api("createProject", { name: "Pilot" })).body.value as string;
  const before = await version();
  const comments = (body: string) => database.query<{ n: number }, [string]>("SELECT count(*) AS n FROM messages WHERE body = ?").get(body)!.n;
  database.exec("CREATE TRIGGER stuck_version BEFORE UPDATE ON settings WHEN NEW.key = 'revision' BEGIN SELECT RAISE(ABORT, 'version unavailable'); END");
  const original = console.error;
  console.error = () => {};
  try {
    expect((await dana.api("createThread", { projectId, anchor, body: "Never announced", tags: [], capture: { status: "failed", failureReason: "x" } })).status).toBe(500);
  } finally {
    console.error = original;
  }
  expect(comments("Never announced")).toBe(0);
  expect(await version()).toBe(before);
  database.exec("DROP TRIGGER stuck_version");
  expect((await dana.api("createThread", { projectId, anchor, body: "Announced", tags: [], capture: { status: "failed", failureReason: "x" } })).status).toBe(200);
  expect(comments("Announced")).toBe(1);
  expect(await version()).toBe(before + 1);
});

test("reports itself as a server in the host app, current with the component", async () => {
  const { handler } = await server();
  const config = await (await handler.fetch(new Request(`${SITE}/critiqs/critiqs/config`))).json();
  expect(config).toEqual({
    protocol: 5,
    transport: "http",
    signIn: "email",
    signInUrl: `${SITE}/critiqs`,
    ai: { managed: false, defaultProvider: null, keysStorable: false },
    personalAi: true,
    modelLists: true,
    localAi: true,
    organizations: true,
    organizationMembers: true,
    overageCap: true,
    addressCheck: true,
    onboardingAnswers: true,
    developerEmails: false,
    reviewAccess: true,
    startupVisibility: true,
    projectAccess: true,
    projectInviteResend: true,
    threadPages: true,
    addressLists: true,
    addressEdits: true,
    addressNotes: true,
    createKeys: true,
    presetTags: true,
    connections: true,
    developerResends: true,
    threadMadeWith: true,
    threadMentions: true,
    anchorTrigger: true,
    sites: true,
    projectDeletion: true,
    webhooks: { allowLocalUrls: true },
  });
  expect((await handler.fetch(new Request(`${SITE}/elsewhere`))).status).toBe(404);
});

test("the component's report that it loaded at the project's address marks the project connected, from the page's origin", async () => {
  const { handler, sent } = await server();
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const projectId = (await dana.api("createProject", { name: "Pilot", reviewUrl: SITE })).body.value;
  const report = (body: string, origin?: string) =>
    handler.fetch(new Request(`${SITE}/critiqs/critiqs/connected`, { method: "POST", body, headers: origin === undefined ? {} : { Origin: origin } }));
  for (const response of [await report(projectId), await report(projectId, "chrome-extension://abc"), await report("p_00000000000000000000000000000000", SITE)]) {
    expect([response.status, response.headers.get("Access-Control-Allow-Origin")]).toEqual([204, "*"]);
  }
  expect((await dana.api("projectSetup", { projectId })).body.value.connected).toBeNull();
  expect((await report(projectId, SITE)).status).toBe(204);
  expect((await report(projectId, "https://elsewhere.example")).status).toBe(204);
  expect((await dana.api("projectSetup", { projectId })).body.value.connected).toEqual({ at: expect.any(Number), origin: SITE, clearable: true });
  // Its owner clears it.
  expect((await dana.api("clearConnected", { projectId })).body).toEqual({ value: null });
  expect((await dana.api("projectSetup", { projectId })).body.value.connected).toBeNull();
});

test("serves address lists, recording opened projects, and the project lookup, without telling other tabs anything changed", async () => {
  const { handler, sent } = await server();
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const projectId = (await dana.api("createProject", { name: "Pilot", reviewAccess: "anyone" })).body.value;
  expect((await dana.api("setProjectAddresses", { projectId, addresses: ["https://Proto.Example/"] })).body).toEqual({ value: ["https://proto.example"] });
  expect((await dana.api("projectAddresses", { projectId })).body).toEqual({ value: ["https://proto.example"] });
  expect((await dana.api("setProjectAddresses", { projectId, addresses: "https://proto.example" })).body.error?.code).toBe("invalid");
  const found = (await dana.api("findProjectsForOrigin", { origin: "https://proto.example" })).body.value;
  expect(found).toMatchObject({ status: "found", project: { _id: projectId, name: "Pilot" } });

  const lee = await signIn(handler, sent, "lee@example.com", "Lee");
  expect((await lee.api("findProjectsForOrigin", { origin: "https://proto.example" })).body).toEqual({ value: { status: "none" } });
  const before = (await (await lee.request("/critiqs/changes")).json()).version;
  expect((await lee.api("recordProjectOpened", { projectId })).body).toEqual({ value: null });
  expect((await (await lee.request("/critiqs/changes")).json()).version).toBe(before);
  expect((await lee.api("findProjectsForOrigin", { origin: "https://proto.example" })).body).toEqual({ value: { status: "none" } });
});

test("serves adding and removing one address, the projects a person manages, and keyed creates", async () => {
  const { handler, sent } = await server();
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const create = { name: "proto.example", idempotencyKey: "8d0c4f1e-2a3b-4c5d-9e8f-0a1b2c3d4e5f" };
  const projectId = (await dana.api("createProject", create)).body.value;
  expect((await dana.api("createProject", create)).body).toEqual({ value: projectId });
  expect((await dana.api("createProject", { ...create, idempotencyKey: 7 })).body.error?.code).toBe("invalid");
  expect((await dana.api("addProjectAddress", { projectId, address: "https://Proto.Example/" })).body).toEqual({ value: ["https://proto.example"] });
  expect((await dana.api("addProjectAddress", { projectId, address: "https://*.proto.example" })).body).toEqual({
    value: ["https://proto.example", "https://*.proto.example"],
  });
  expect((await dana.api("removeProjectAddress", { projectId, address: "https://proto.example" })).body).toEqual({ value: ["https://*.proto.example"] });
  expect((await dana.api("addProjectAddress", { projectId, addresses: ["https://proto.example"] })).body.error?.code).toBe("invalid");
  const manageable = (await dana.api("manageableProjects")).body.value;
  expect(manageable).toMatchObject({ projects: [{ _id: projectId, name: "proto.example", isOwner: true }], complete: true });

  const lee = await signIn(handler, sent, "lee@example.com", "Lee");
  expect((await lee.api("addProjectAddress", { projectId, address: "https://lee.example" })).body.error?.code).toBe("forbidden");
  expect((await lee.api("manageableProjects")).body).toEqual({ value: { projects: [], complete: true } });
});

test("serves a project's sites and its owners' names for them, none linked, since this server has no review links", async () => {
  const { handler, sent } = await server();
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const projectId = (await dana.api("createProject", { name: "Pilot", reviewUrl: "https://app.acme.com/home", reviewAccess: "anyone" })).body.value;
  await dana.api("setProjectAddresses", { projectId, addresses: ["https://qa.acme.com", "http://localhost:5173"] });
  expect((await dana.api("updateProjectAddress", { projectId, address: "https://qa.acme.com", name: "QA", hidden: false })).body).toEqual({
    value: { address: "https://qa.acme.com", name: "QA", hidden: false, site: true, forms: ["https://qa.acme.com", "https://www.qa.acme.com"] },
  });
  expect((await dana.api("updateProjectAddress", { projectId, address: "https://qa.acme.com", name: 7, hidden: false })).body.error?.code).toBe("invalid");
  expect((await dana.api("updateProjectAddress", { projectId, address: "https://qa.acme.com", name: "QA" })).body.error?.code).toBe("invalid");
  expect((await dana.api("projectAddressEntries", { projectId })).body.value).toEqual([
    { address: "https://qa.acme.com", name: "QA", hidden: false, site: true, forms: ["https://qa.acme.com", "https://www.qa.acme.com"] },
    { address: "http://localhost:5173", name: null, hidden: false, site: false },
  ]);
  expect((await dana.api("projectSites", { projectId })).body).toEqual({
    value: [
      { origin: "https://app.acme.com", forms: ["https://app.acme.com", "https://www.app.acme.com"], name: null, primary: true, linked: false, installed: false },
      { origin: "https://qa.acme.com", forms: ["https://qa.acme.com", "https://www.qa.acme.com"], name: "QA", primary: false, linked: false, installed: false },
    ],
  });
  const lee = await signIn(handler, sent, "lee@example.com", "Lee");
  expect((await lee.api("projectSites", { projectId })).body).toEqual({ value: null });
  expect((await lee.api("updateProjectAddress", { projectId, address: "https://qa.acme.com", name: null, hidden: true })).body.error?.code).toBe("forbidden");
});

test("an admin invites someone by email, who joins when they sign in; members can't invite", async () => {
  const { handler, sent } = await server();
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const projectId = (await dana.api("createProject", { name: "Pilot", reviewUrl: "https://proto.example/app" })).body.value;
  const [organization] = (await dana.api("myOrganizations")).body.value;
  const invited = await dana.api("inviteMember", { organizationId: organization.id, email: " Riley@Example.com ", role: "member", projectId });
  expect(invited.body.value).toEqual({ status: "invited", email: "sent" });
  const email = sent.at(-1)!;
  expect(email).toMatchObject({ to: "riley@example.com", subject: "Dana invited you to Dana's organization on Critiqs" });
  expect(email.text).toContain("Sign in to Critiqs with this address (riley@example.com) and you'll join Dana's organization automatically.");
  expect(email.text).toContain("Open the prototype: https://proto.example/app");
  expect((await dana.api("inviteMember", { organizationId: organization.id, email: "riley@example.com", role: "admin" })).body.value).toEqual({ status: "pending" });

  const riley = await signIn(handler, sent, "riley@example.com", "Riley");
  await riley.api("sync");
  expect((await riley.api("myOrganizations")).body.value).toEqual([{ ...organization, role: "member", home: false }]);
  const refused = await riley.api("inviteMember", { organizationId: organization.id, email: "sam@example.com", role: "member" });
  expect(refused).toMatchObject({ status: 403, body: { error: { code: "forbidden" } } });
  expect((await dana.api("organization", { organizationId: organization.id })).body.value.members.map((member: { name: string; role: string }) => [member.name, member.role])).toEqual([
    ["Dana", "admin"],
    ["Riley", "member"],
  ]);
});

test("an invite says whether its email went out: not without a mail service, nor when the send fails", async () => {
  const call = async (handler: CritiqsHandler, name: string, body: unknown) =>
    (
      await (
        await handler.fetch(
          new Request(`${SITE}/critiqs/api/${name}`, { method: "POST", headers: { "X-Critiqs-Request": "1", "Content-Type": "application/json" }, body: JSON.stringify(body) }),
        )
      ).json()
    ).value;
  const pat = () => ({ id: "42", name: "Pat", email: "pat@acme.test" });
  for (const mailer of [undefined, { send: async () => Promise.reject(new Error("Resend is down")) }]) {
    const handler = await createCritiqsHandler({ database: bunDriver(new Database(":memory:")), identify: pat, ...(mailer === undefined ? {} : { mailer }) });
    handlers.push(handler);
    await call(handler, "createProject", { name: "Pilot" });
    const [organization] = await call(handler, "myOrganizations", {});
    expect(await call(handler, "inviteMember", { organizationId: organization.id, email: "riley@example.com", role: "member" })).toEqual({ status: "invited", email: "not-sent" });
  }
});

test("inviting and withdrawing an address uses up its invite emails, but another organization can still invite it", async () => {
  const { handler, sent } = await server();
  const mallory = await signIn(handler, sent, "mallory@example.com", "Mallory");
  await mallory.api("createProject", { name: "Theirs" });
  const [theirs] = (await mallory.api("myOrganizations")).body.value;
  const toRiley = () => sent.filter((message) => message.to === "riley@example.com").length;
  for (let round = 1; round <= 5; round++) {
    expect((await mallory.api("inviteMember", { organizationId: theirs.id, email: "riley@example.com", role: "member" })).body.value).toEqual({ status: "invited", email: "sent" });
    const [pending] = (await mallory.api("organization", { organizationId: theirs.id })).body.value.invites;
    expect((await mallory.api("revokeInvite", { inviteId: pending._id })).status).toBe(200);
    expect(toRiley()).toBe(round);
  }
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  await dana.api("createProject", { name: "Pilot" });
  const [organization] = (await dana.api("myOrganizations")).body.value;
  expect((await dana.api("inviteMember", { organizationId: organization.id, email: "Riley+work@example.com", role: "member" })).body.value).toEqual({ status: "invited", email: "not-sent" });
  expect(sent.filter((message) => message.to === "riley+work@example.com")).toEqual([]);
  expect((await dana.api("inviteMember", { organizationId: organization.id, email: "riley@example.com", role: "member" })).body.value).toEqual({ status: "invited", email: "not-sent" });
  expect(toRiley()).toBe(5);
  const riley = await signIn(handler, sent, "riley@example.com", "Riley");
  await riley.api("sync");
  expect((await riley.api("myOrganizations")).body.value.map((each: { name: string }) => each.name)).toEqual(["Dana's organization"]);
});

test("the self-hosted server changes a project's preset tags for its owner only, checking the arguments", async () => {
  const { handler, sent } = await server();
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const projectId = (await dana.api("createProject", { name: "Pilot" })).body.value;
  const previous = (await dana.api("project", { projectId })).body.value.tags;
  expect((await dana.api("setPresetTags", { projectId, tags: ["Defect", ...previous.slice(1)], previous })).status).toBe(200);
  expect((await dana.api("project", { projectId })).body.value.tags[0]).toBe("Defect");
  expect(await dana.api("setPresetTags", { projectId, tags: [3] })).toMatchObject({ status: 400, body: { error: { code: "invalid" } } });
  expect(await dana.api("setPresetTags", { projectId, tags: ["Ok"], extra: true })).toMatchObject({ status: 400, body: { error: { code: "invalid" } } });
  // The list being changed is required, so no caller overwrites a change made meanwhile by leaving it out.
  expect(await dana.api("setPresetTags", { projectId, tags: ["Ok"] })).toMatchObject({ status: 400, body: { error: { code: "invalid" } } });
  const lee = await signIn(handler, sent, "lee@example.com", "Lee");
  expect(await lee.api("setPresetTags", { projectId, tags: ["Mine"], previous: ["Defect", ...previous.slice(1)] })).toMatchObject({ status: 403, body: { error: { code: "forbidden" } } });
  expect((await dana.api("project", { projectId })).body.value.tags[0]).toBe("Defect");
});

test("signs a reviewer in with an emailed code, keeps the session in a cookie, and signs out", async () => {
  const { handler, sent } = await server();
  const dana = await signIn(handler, sent, "Dana@Example.com", "Dana");
  expect(sent[0]!.to).toBe("dana@example.com");
  expect((await (await dana.request("/critiqs/me")).json()).reviewer).toMatchObject({ name: "Dana", email: "dana@example.com" });
  // Signing in again finds the same reviewer, without asking for a name.
  const again = await signIn(handler, sent, "dana@example.com", "Ignored");
  const first = (await (await dana.request("/critiqs/me")).json()).reviewer.id;
  expect((await (await again.request("/critiqs/me")).json()).reviewer.id).toBe(first);
  await dana.request("/critiqs/auth/sign-out", { method: "POST", headers: { "X-Critiqs-Request": "1", Origin: SITE } });
  expect((await (await dana.request("/critiqs/me")).json()).reviewer).toBeNull();
  expect(dana.jar.has("critiqs_session")).toBe(false);
});

test("refuses wrong codes, and codes from another browser's sign-in", async () => {
  const { handler, sent } = await server();
  const b = browser(handler);
  const key = /name="key" value="([^"]+)"/.exec(await (await b.request("/critiqs/auth/start?state=s")).text())![1]!;
  await b.form("/critiqs/auth/email", { key, email: "lee@example.com" });
  const code = /(\d{6})/.exec(sent[0]!.subject)![1]!;
  const wrong = code === "000000" ? "111111" : "000000";
  expect(await (await b.form("/critiqs/auth/code", { key, code: wrong })).text()).toContain("That code isn&#39;t right");
  // Another browser, without this sign-in's cookie, can't use the key.
  const other = browser(handler);
  expect(await (await other.form("/critiqs/auth/code", { key, code })).text()).toContain("This sign-in window has expired");
  for (let i = 0; i < 4; i++) await b.form("/critiqs/auth/code", { key, code: wrong });
  expect(await (await b.form("/critiqs/auth/code", { key, code })).text()).toContain("Too many wrong codes");
});

test("runs Critiqs's operations for signed-in reviewers, and only from this site", async () => {
  const { handler, sent } = await server();
  const anonymous = browser(handler);
  expect((await anonymous.api("createProject", { name: "Pilot" })).body.error?.code).toBe("unauthenticated");
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const projectId = (await dana.api("createProject", { name: "Pilot", reviewUrl: null })).body.value;
  const before = (await (await dana.request("/critiqs/changes")).json()).version;
  const threadId = (
    await dana.api("createThread", { projectId, anchor, body: "Too small", tags: [], capture: { status: "failed", failureReason: "Blocked" }, mentions: [] })
  ).body.value;
  expect((await (await dana.request("/critiqs/changes")).json()).version).toBeGreaterThan(before);
  await dana.api("reply", { threadId, body: "Agreed", revision: null, mentions: [] });
  const thread = (await dana.api("thread", { threadId })).body.value;
  expect(thread.messages.map((message: { body: string }) => message.body)).toEqual(["Too small", "Agreed"]);
  expect((await dana.api("threads", { projectId })).body.value).toHaveLength(1);
  expect((await dana.api("myOrganizations", {})).body.value).toEqual([{ id: expect.any(String), name: "Dana's organization", role: "admin", plan: null, home: true }]);
  expect((await dana.api("project", { projectId })).body.value).toMatchObject({ isOwner: true, organization: { name: "Dana's organization", role: "admin" } });
  expect((await anonymous.api("myOrganizations", {})).status).toBe(401);
  const organizationId = (await dana.api("myOrganizations", {})).body.value[0].id;
  expect((await dana.api("setOverageCap", { organizationId, cap: 500 })).status).toBe(200);
  expect((await dana.api("setOverageCap", { organizationId, cap: 0 })).status).toBe(200);
  expect((await dana.api("setOverageCap", { organizationId, cap: 100_000_000 })).status).toBe(200);
  expect((await dana.api("setOverageCap", { organizationId, cap: null })).status).toBe(200);
  expect((await dana.api("setOverageCap", { organizationId, cap: "default" })).status).toBe(200);
  expect((await dana.api("setOverageCap", { organizationId, cap: "lots" })).body.error?.code).toBe("invalid");
  for (const bad of [-1, 2.5, 100_000_001]) {
    const refused = await dana.api("setOverageCap", { organizationId, cap: bad });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toEqual({
      code: "invalid",
      message: "The cap must be a whole number of credits from 0 to 100,000,000, none, or the plan's default.",
    });
  }
  expect((await anonymous.api("setOverageCap", { organizationId, cap: 100_000_001 })).status).toBe(401);
  const lee = await signIn(handler, sent, "lee@example.com", "Lee");
  const outsider = await lee.api("setOverageCap", { organizationId, cap: 1 });
  expect([outsider.status, outsider.body.error]).toEqual([403, { code: "forbidden", message: "Only an organization's admins can change its name, members, or billing." }]);
  expect((await lee.api("setOverageCap", { organizationId, cap: 100_000_001 })).status).toBe(403);
  expect((await dana.api("dropTables", {})).status).toBe(404);
  for (const name of ["constructor", "toString", "valueOf", "hasOwnProperty", "__proto__"]) expect([name, (await dana.api(name, {})).status]).toEqual([name, 404]);
  // This server doesn't build mockups: it says so and offers none, rather than storing a thread the sidebar would show.
  const mockup = { mockupId: "m1", snapshotId: null, node: null };
  const refused = await dana.api("createThread", { projectId, anchor, body: "Mock", tags: [], capture: { status: "failed", failureReason: "x" }, mockup });
  expect(refused.body.error?.code).toBe("unavailable");
  expect((await dana.api("threads", { projectId })).body.value).toHaveLength(1);
  const config = await (await dana.request("/critiqs/critiqs/config")).json();
  expect(config).toMatchObject({ protocol: 5, transport: "http" });
  expect(config.mockups).toBeUndefined();

  // Another site's page can't call the API with the reviewer's cookie.
  const forged = await dana.request("/critiqs/api/remove", {
    method: "POST",
    headers: { "X-Critiqs-Request": "1", "Content-Type": "application/json", Origin: "https://evil.example" },
    body: JSON.stringify({ threadId }),
  });
  expect(forged.status).toBe(403);
  const plainForm = await dana.request("/critiqs/api/remove", { method: "POST", body: JSON.stringify({ threadId }) });
  expect(plainForm.status).toBe(403);
});

test("lists a project's threads newest created first with `order: \"newest\"`, as Convex's `threads:list` takes it, and refuses any other order", async () => {
  const { handler, sent } = await server();
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const projectId = (await dana.api("createProject", { name: "Pilot" })).body.value;
  const ids: string[] = [];
  for (const body of ["First", "Second", "Third"]) {
    ids.push((await dana.api("createThread", { projectId, anchor, body, tags: [], capture: { status: "failed", failureReason: "Blocked" } })).body.value);
  }
  // A reply moves nothing: the order is by creation.
  await dana.api("reply", { threadId: ids[0], body: "Still small", revision: null });
  const listed = async (args: Record<string, unknown>) => {
    const result = await dana.api("threads", { projectId, ...args });
    return [result.status, result.status === 200 ? result.body.value.map((thread: { _id: string }) => thread._id) : result.body.error?.message];
  };
  expect(await listed({ order: "newest" })).toEqual([200, [...ids].reverse()]);
  expect(await listed({})).toEqual([200, ids]);
  expect(await listed({ order: "recent" })).toEqual([400, 'args.order must be "newest".']);
  // This server has no mockups (`mockups:listPage`, `mockups:get`), so it has no mockup arguments to accept.
  expect((await dana.api("mockupsListPage", { projectId, scope: { all: true } })).status).toBe(404);
});

test("lists every thread of a project after one access check a request, and refuses the next request once access ends", async () => {
  const base = bunDriver(new Database(":memory:"));
  let statements: string[] = [];
  const sent: MailMessage[] = [];
  const handler = await createCritiqsHandler({
    database: { ...base, get: (sql, params) => (statements.push(sql), base.get(sql, params)), all: (sql, params) => (statements.push(sql), base.all(sql, params)) },
    mailer: { send: async (message) => void sent.push(message) },
  });
  handlers.push(handler);
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const projectId = (await dana.api("createProject", { name: "Pilot" })).body.value as string;
  // More than one page of the 200 the server reads at a time.
  for (let i = 0; i < 205; i++) await dana.api("createThread", { projectId, anchor, body: `Thread ${i}`, tags: [], capture: { status: "failed", failureReason: "x" } });
  const organizationId = (await dana.api("project", { projectId })).body.value.organization.id as string;
  await dana.api("inviteMember", { organizationId, email: "riley@example.com", role: "member" });
  const riley = await signIn(handler, sent, "riley@example.com", "Riley");
  await riley.api("sync");

  statements = [];
  const listed = await riley.api("threads", { projectId });
  expect(listed.body.value.map((thread: { preview: { body: string } }) => thread.preview.body)).toEqual(Array.from({ length: 205 }, (_, i) => `Thread ${i}`));
  expect(statements.filter((sql) => sql.startsWith("SELECT * FROM threads WHERE project_id"))).toHaveLength(2);
  expect(statements.filter((sql) => sql.includes("FROM memberships_with_scope"))).toHaveLength(1);
  expect(statements.filter((sql) => sql.includes("FROM projects_with_access"))).toHaveLength(1);
  // The server pages by itself: a request can't start it from a cursor.
  expect((await riley.api("threads", { projectId, cursor: "1" })).status).toBe(400);

  const answer = async (who: ReturnType<typeof browser>) => {
    const { status, body } = await who.api("threads", { projectId });
    return [status, body.error?.code ?? body.value.length];
  };
  const sam = await signIn(handler, sent, "sam@example.com", "Sam");
  expect(await answer(sam)).toEqual([403, "forbidden"]);
  expect(await answer(browser(handler))).toEqual([401, "unauthenticated"]);
  const userId = (await dana.api("organization", { organizationId })).body.value.members.find((member: { name: string }) => member.name === "Riley").userId;
  expect((await dana.api("removeMember", { organizationId, userId })).status).toBe(200);
  expect(await answer(riley)).toEqual([403, "forbidden"]);
  expect(await answer(dana)).toEqual([200, 205]);
  await dana.api("deleteProject", { projectId });
  expect(await answer(dana)).toEqual([404, "not-found"]);
}, 30_000);

test("stores uploaded images and serves them after the same checks as the thread", async () => {
  const { handler, sent } = await server();
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const projectId = (await dana.api("createProject", { name: "Pilot" })).body.value;
  for (const [contentType, bytes] of [
    ["image/png", new Uint8Array([137, 80, 78, 71, 1, 2, 3])],
    [
      "image/webp",
      new Uint8Array([
        0x52, 0x49, 0x46, 0x46, 0x12, 0x00, 0x00, 0x00,
        0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c,
        0x05, 0x00, 0x00, 0x00, 0x2f, 0x00, 0x00, 0x00, 0x00, 0x00,
      ]),
    ],
  ] as const) {
    const uploaded = await dana.request(`/critiqs/upload?projectId=${projectId}`, {
      method: "POST",
      headers: { "X-Critiqs-Request": "1", "Content-Type": contentType, Origin: SITE },
      body: bytes,
    });
    expect(uploaded.status).toBe(200);
    const { fileId } = await uploaded.json();
    const threadId = (await dana.api("createThread", { projectId, anchor, body: "Look", tags: [], capture: { status: "captured", fileId } })).body.value;
    const image = await dana.request(`/critiqs/capture?threadId=${threadId}`);
    expect(image.status).toBe(200);
    expect(image.headers.get("Content-Type")).toBe(contentType);
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(bytes);
    expect((await browser(handler).request(`/critiqs/capture?threadId=${threadId}`)).status).toBe(401);
  }
});

test("a thread page, its image, and replies from it reach the people in the thread, and give anyone else the answer for a page that doesn't exist", async () => {
  const { handler, sent } = await server();
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const projectId = (await dana.api("createProject", { name: "Pilot", reviewUrl: "https://proto.example/app", reviewAccess: "anyone" })).body.value;
  const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
  const uploaded = await dana.request(`/critiqs/upload?projectId=${projectId}`, {
    method: "POST",
    headers: { "X-Critiqs-Request": "1", "Content-Type": "image/png", Origin: SITE },
    body: png,
  });
  const { fileId } = await uploaded.json();
  const threadId = (await dana.api("createThread", { projectId, anchor, body: "Look", tags: [], capture: { status: "captured", fileId } })).body.value;
  const lee = await signIn(handler, sent, "lee@example.com", "Lee");
  await lee.api("reply", { threadId, body: "Agreed", revision: null });
  const key = (await dana.api("threadPageKey", { threadId })).body.value;
  expect(key).toMatch(/^[A-Za-z0-9_-]{22}$/);

  const shown = await lee.api("threadPage", { key });
  expect(shown.status).toBe(200);
  expect(shown.body.value).toMatchObject({
    _id: threadId,
    project: { name: "Pilot", reviewUrl: "https://proto.example/app" },
    prototype: { pageUrl: anchor.evidence.url, screen: anchor.screen },
  });
  expect(shown.body.value.messages.map((message: { body: string }) => message.body)).toEqual(["Look", "Agreed"]);
  expect(new Uint8Array(await (await lee.request(`/critiqs/capture?threadPage=${key}`)).arrayBuffer())).toEqual(png);
  // The key can come in a header instead, keeping it out of the address that access logs record.
  expect(new Uint8Array(await (await lee.request("/critiqs/capture", { headers: { "X-Critiqs-Thread-Page": key } })).arrayBuffer())).toEqual(png);
  expect((await lee.api("reply", { threadId, body: "From the page", revision: null, threadPage: true })).status).toBe(200);

  const sam = await signIn(handler, sent, "sam@example.com", "Sam");
  await sam.api("sync");
  const signedOut = browser(handler);
  const nothing = { code: "not-found", message: "This thread doesn't exist, or you can't open it." };
  for (const [who, pageKey] of [[sam, key], [signedOut, key], [sam, "AAAAAAAAAAAAAAAAAAAAAA"], [dana, threadId]] as const) {
    const response = await who.api("threadPage", { key: pageKey });
    expect([response.status, response.body.error]).toEqual([404, nothing]);
    const image = await who.request(`/critiqs/capture?threadPage=${encodeURIComponent(pageKey)}`);
    expect([image.status, await image.text()]).toEqual([404, nothing.message]);
  }
  const refusedReply = await sam.api("reply", { threadId, body: "From Sam", revision: null, threadPage: true });
  expect([refusedReply.status, refusedReply.body.error]).toEqual([404, nothing]);
  expect((await dana.api("thread", { threadId })).body.value.messages.map((message: { body: string }) => message.body)).toEqual(["Look", "Agreed", "From the page"]);
});

test("new projects default to organization-only, serving feedback, captures, and uploads only to members; explicit anyone and owner toggles work", async () => {
  const { handler, sent } = await server();
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  expect((await dana.api("createProject", { name: "Bad", reviewAccess: "everyone" })).status).toBe(400);
  const projectId = (await dana.api("createProject", { name: "Pilot" })).body.value;
  const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
  const upload = (who: ReturnType<typeof browser>) =>
    who.request(`/critiqs/upload?projectId=${projectId}`, { method: "POST", headers: { "X-Critiqs-Request": "1", "Content-Type": "image/png", Origin: SITE }, body: png });
  const { fileId } = await (await upload(dana)).json();
  const threadId = (await dana.api("createThread", { projectId, anchor, body: "Look", tags: [], capture: { status: "captured", fileId } })).body.value;
  const lee = await signIn(handler, sent, "lee@example.com", "Lee");
  expect((await dana.api("project", { projectId })).body.value.reviewAccess).toBe("organization");
  expect((await dana.api("setReviewAccess", { projectId, reviewAccess: "everyone" })).status).toBe(400);

  const refused = { code: "forbidden", message: "This project is limited to members of its organization. Ask one of its admins to invite you." };
  for (const [name, args] of [
    ["project", { projectId }],
    ["threads", { projectId }],
    ["thread", { threadId }],
    ["participants", { projectId, query: "" }],
    ["exportPage", { projectId, threadIds: [threadId], threadIndex: 0, paginationOpts: { numItems: 40, cursor: null } }],
    ["reply", { threadId, body: "Hi", revision: null }],
    ["remove", { threadId }],
  ] as const) {
    const response = await lee.api(name, args);
    expect([name, response.status, response.body.error]).toEqual([name, 403, refused]);
  }
  expect((await lee.request(`/critiqs/capture?threadId=${threadId}`)).status).toBe(403);
  expect((await upload(lee)).status).toBe(403);

  // Owners can opt in to "anyone", and non-owners still can't change reviewAccess.
  expect((await dana.api("setReviewAccess", { projectId, reviewAccess: "anyone" })).status).toBe(200);
  expect((await lee.api("project", { projectId })).body.value.reviewAccess).toBe("anyone");
  expect((await lee.api("setReviewAccess", { projectId, reviewAccess: "organization" })).body.error).toEqual({
    code: "forbidden",
    message: "Only the project's owners can change who can review it.",
  });
  expect((await dana.api("setReviewAccess", { projectId, reviewAccess: "organization" })).status).toBe(200);

  // Explicit opt-in to "anyone" at creation also works.
  const openId = (await dana.api("createProject", { name: "Open", reviewAccess: "anyone" })).body.value;
  expect((await lee.api("project", { projectId: openId })).body.value.reviewAccess).toBe("anyone");

  // Riley, invited to Dana's organization, joins when she signs in, and gets in.
  const [organization] = (await dana.api("myOrganizations")).body.value;
  await dana.api("inviteMember", { organizationId: organization.id, email: "riley@example.com", role: "member" });
  const riley = await signIn(handler, sent, "riley@example.com", "Riley");
  await riley.api("sync");
  expect((await riley.api("thread", { threadId })).status).toBe(200);
  expect(new Uint8Array(await (await riley.request(`/critiqs/capture?threadId=${threadId}`)).arrayBuffer())).toEqual(png);
  expect((await upload(riley)).status).toBe(200);
});

test("an upload that started before its project was limited to the organization isn't saved", async () => {
  const database = new Database(":memory:");
  const { handler, sent } = await server({ database });
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const lee = await signIn(handler, sent, "lee@example.com", "Lee");
  const projectId = (await dana.api("createProject", { name: "Pilot", reviewAccess: "anyone" })).body.value;
  const files = () => (database.query("SELECT COUNT(*) AS count FROM files").get() as { count: number }).count;
  // Lee's image arrives slowly; Dana limits the project to her organization while it does.
  let limited = false;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!limited) {
        controller.enqueue(new Uint8Array([137, 80, 78, 71]));
        expect((await dana.api("setReviewAccess", { projectId, reviewAccess: "organization" })).status).toBe(200);
        limited = true;
      } else {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.close();
      }
    },
  });
  const response = await lee.request(`/critiqs/upload?projectId=${projectId}`, {
    method: "POST",
    headers: { "X-Critiqs-Request": "1", "Content-Type": "image/png", Origin: SITE },
    body,
    duplex: "half",
  } as RequestInit);
  expect(response.status).toBe(403);
  expect((await response.json()).error.message).toBe("This project is limited to members of its organization. Ask one of its admins to invite you.");
  expect(files()).toBe(0);
});

test("with the host app's sign-in, whoever the app signed in is the reviewer", async () => {
  const { handler } = await server({
    identify: (request) => (request.headers.get("Authorization") === "Bearer app-session" ? { id: "42", name: "Pat", email: "pat@acme.test" } : null),
  });
  const config = await (await handler.fetch(new Request(`${SITE}/critiqs/critiqs/config`))).json();
  expect(config.signIn).toBe("host");
  const call = (auth: string | null) =>
    handler.fetch(
      new Request(`${SITE}/critiqs/api/createProject`, {
        method: "POST",
        headers: { "X-Critiqs-Request": "1", "Content-Type": "application/json", ...(auth ? { Authorization: auth } : {}) },
        body: JSON.stringify({ name: "Pilot" }),
      }),
    );
  expect((await call(null)).status).toBe(401);
  expect((await call("Bearer app-session")).status).toBe(200);
  const me = await (await handler.fetch(new Request(`${SITE}/critiqs/me`, { headers: { Authorization: "Bearer app-session" } }))).json();
  expect(me.reviewer).toMatchObject({ name: "Pat", email: "pat@acme.test" });
  expect((await (await handler.fetch(new Request(`${SITE}/critiqs/auth/start?state=s`))).text())).toContain("This app signs reviewers in");
});

test("emails people mentioned, with working mute links", async () => {
  const { handler, sent } = await server();
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const lee = await signIn(handler, sent, "lee@example.com", "Lee");
  const projectId = (await dana.api("createProject", { name: "Pilot", reviewUrl: `${SITE}/app`, reviewAccess: "anyone" })).body.value;
  const threadId = (await lee.api("createThread", { projectId, anchor, body: "Hi", tags: [], capture: { status: "failed", failureReason: "x" } })).body.value;
  const leeId = (await (await lee.request("/critiqs/me")).json()).reviewer.id;
  await dana.api("reply", { threadId, body: "@Lee look", revision: null, mentions: [{ userId: leeId, label: "Lee" }] });
  // Mentions gather for a minute before sending.
  await handler.store.transaction(async (store) => {
    for (const delivery of await store.deliveries.due(Date.now() + 120_000, 10)) await store.deliveries.patch(delivery._id, { dueAt: 0 });
  });
  const before = sent.length;
  await handler.deliverMentionEmails();
  const email = sent[before]!;
  expect(email.to).toBe("lee@example.com");
  const link = /http:\/\/localhost:3000\/critiqs\/notifications\/preferences\?token=[^\s"<]+/.exec(email.text)![0];
  const confirm = await handler.fetch(new Request(link.replace("&amp;", "&")));
  expect(await confirm.text()).toContain("Mute emails from this project?");
  const token = new URL(link).searchParams.get("token")!;
  await handler.fetch(new Request(`${SITE}/critiqs/notifications/preferences`, { method: "POST", body: new URLSearchParams({ token }) }));
  expect((await lee.api("notificationSettings", { projectId })).body.value).toEqual({ mentionEmails: true, replyEmails: true, projectMuted: true });
});

test("a self-hosted server keeps emails and Share on the prototype's links, even with a website for setup emails", async () => {
  // Its API answers only its own site, so a page on Critiqs's website couldn't reach it.
  const { handler, sent } = await server({ webUrl: "https://critiqs.example", publicUrl: "https://app.example.com" });
  const config = await (await handler.fetch(new Request(`${SITE}/critiqs/critiqs/config`))).json();
  expect(config.threadPages).toBe(true);
  expect(config.website).toBeUndefined();
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const lee = await signIn(handler, sent, "lee@example.com", "Lee");
  const projectId = (await dana.api("createProject", { name: "Pilot", reviewUrl: `${SITE}/app`, reviewAccess: "anyone" })).body.value;
  const threadId = (await lee.api("createThread", { projectId, anchor, body: "Hi", tags: [], capture: { status: "failed", failureReason: "x" } })).body.value;
  const leeId = (await (await lee.request("/critiqs/me")).json()).reviewer.id;
  await dana.api("reply", { threadId, body: "@Lee look", revision: null, mentions: [{ userId: leeId, label: "Lee" }] });
  await handler.store.transaction(async (store) => {
    for (const delivery of await store.deliveries.due(Date.now() + 120_000, 10)) await store.deliveries.patch(delivery._id, { dueAt: 0 });
  });
  const before = sent.length;
  await handler.deliverMentionEmails();
  const email = sent[before]!;
  expect(email.text).toContain(`Open the comment: ${SITE}/app?critiqs=${threadId}.`);
  expect(email.text).not.toContain("critiqs.example/t/");
});

/** Dana's captured thread mentioning Lee, with a later reply that doesn't, ready to send. */
async function capturedMention(
  beforeSending: (database: Database) => void = () => {},
  image: { contentType: string; bytes: Uint8Array<ArrayBuffer> } = {
    contentType: "image/png",
    bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]),
  },
) {
  const database = new Database(":memory:");
  const { handler, sent } = await server({ database });
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const lee = await signIn(handler, sent, "lee@example.com", "Lee");
  const projectId = (await dana.api("createProject", { name: "Pilot", reviewUrl: `${SITE}/app`, reviewAccess: "anyone" })).body.value;
  await lee.api("createThread", { projectId, anchor, body: "Hi", tags: [], capture: { status: "failed", failureReason: "x" } });
  const leeId = (await (await lee.request("/critiqs/me")).json()).reviewer.id;
  const png = image.bytes;
  const uploaded = await dana.request(`/critiqs/upload?projectId=${projectId}`, {
    method: "POST",
    headers: { "X-Critiqs-Request": "1", "Content-Type": image.contentType, Origin: SITE },
    body: png,
  });
  const { fileId } = await uploaded.json();
  const threadId = (
    await dana.api("createThread", {
      projectId,
      anchor,
      body: "@Lee the spacing here",
      tags: ["Bug"],
      capture: { status: "captured", fileId },
      mentions: [{ userId: leeId, label: "Lee" }],
    })
  ).body.value;
  await dana.api("reply", { threadId, body: "Also the header", revision: null, mentions: [] });
  await handler.store.transaction(async (store) => {
    for (const delivery of await store.deliveries.due(Date.now() + 120_000, 10)) await store.deliveries.patch(delivery._id, { dueAt: 0 });
  });
  beforeSending(database);
  const before = sent.length;
  await handler.deliverMentionEmails();
  return { handler, threadId, fileId, png, emails: sent.slice(before) };
}

test("a mention email embeds the thread's capture and shows its whole discussion, without linking the capture", async () => {
  const { handler, threadId, png, emails } = await capturedMention();
  expect(emails).toHaveLength(1);
  const [email] = emails;
  expect(email!.subject).toBe("Dana mentioned you: “@Lee the spacing here” · Pilot");
  expect(email!.attachments).toEqual([{ filename: "capture.png", contentType: "image/png", content: png, contentId: "critiqs-capture" }]);
  expect(email!.html).toContain(`<img src="cid:critiqs-capture"`);
  expect(email!.text).toContain("Also the header");
  expect(email!.text).toContain("Open · Bug · 2 comments");
  // The capture itself still needs a signed-in reviewer; the email carries no address for it.
  expect(email!.html).not.toContain("/critiqs/capture");
  expect((await browser(handler).request(`/critiqs/capture?threadId=${threadId}`)).status).toBe(401);

  const webp = new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x12, 0x00, 0x00, 0x00,
    0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c,
    0x05, 0x00, 0x00, 0x00, 0x2f, 0x00, 0x00, 0x00, 0x00, 0x00,
  ]);
  const webpMention = await capturedMention(undefined, { contentType: "image/webp", bytes: webp });
  expect(webpMention.emails).toHaveLength(1);
  expect(webpMention.emails[0]!.attachments).toEqual([
    { filename: "capture.webp", contentType: "image/webp", content: webp, contentId: "critiqs-capture" },
  ]);
});

test("a mention email whose capture can't be read says so instead of showing a broken image", async () => {
  // The stored image is damaged after the comment was saved.
  const { emails } = await capturedMention((database) => database.run("UPDATE files SET data = x'00'"));
  const [email] = emails;
  expect(email!.attachments).toBeUndefined();
  expect(email!.html).not.toContain("cid:");
  expect(email!.html).toContain("The capture couldn't be included in this email. Open the comment to see it.");
  expect(email!.text).toContain("Also the header");
});

test("reports health for critiqs doctor, as Convex backends do", async () => {
  const { handler, sent } = await server();
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const projectId = (await dana.api("createProject", { name: "Pilot", reviewAccess: "anyone" })).body.value;
  const health = await (await handler.fetch(new Request(`${SITE}/critiqs/critiqs/health?projectId=${projectId}`))).json();
  expect(health).toEqual({
    protocol: 5,
    signIn: "email",
    email: true,
    plans: false,
    ai: { managed: false, defaultProvider: null, keysStorable: false },
    mentionEmails: { overdue: false, waitingSince: null, last: null },
    project: "found",
    reviewAddress: false,
    reviewAddressLocal: false,
    startupVisibility: "remember",
  });
  expect((await (await handler.fetch(new Request(`${SITE}/critiqs/critiqs/health?projectId=p_0`))).json()).project).toBe("missing");
  const tailnet = (await dana.api("createProject", { name: "Tailnet", reviewUrl: "https://devbox.tail1234.ts.net/app/", reviewAccess: "anyone" })).body.value;
  const read = await (await handler.fetch(new Request(`${SITE}/critiqs/critiqs/health?projectId=${tailnet}`))).text();
  expect(JSON.parse(read)).toMatchObject({ reviewAddress: true, reviewAddressLocal: true });
  expect(read).not.toContain("ts.net");
});

test("health describes a project limited to its organization only to its members", async () => {
  const { handler, sent } = await server();
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const lee = await signIn(handler, sent, "lee@example.com", "Lee");
  const projectId = (await dana.api("createProject", { name: "Pilot", reviewUrl: "https://proto.example/admin" })).body.value;
  await dana.api("setStartupVisibility", { projectId, startupVisibility: "hidden" });
  const project = (health: Record<string, unknown>) => ({ project: health.project, reviewAddress: health.reviewAddress, reviewAddressLocal: health.reviewAddressLocal, startupVisibility: health.startupVisibility });
  const nothing = { project: undefined, reviewAddress: undefined, reviewAddressLocal: undefined, startupVisibility: undefined };
  const path = `/critiqs/critiqs/health?projectId=${projectId}`;
  const anonymous = await (await handler.fetch(new Request(`${SITE}${path}`))).json();
  expect(project(anonymous)).toEqual(nothing);
  expect(anonymous.mentionEmails).toEqual({ overdue: false, waitingSince: null, last: null });
  expect(project(await (await lee.request(path)).json())).toEqual(nothing);
  expect(project(await (await dana.request(path)).json())).toEqual({ project: "found", reviewAddress: true, reviewAddressLocal: false, startupVisibility: "hidden" });
  const config = await (await handler.fetch(new Request(`${SITE}/critiqs/critiqs/config`))).json();
  expect(config.startupVisibility).toBe(true);
});

// Regressions from review

async function startedAttempt(handler: CritiqsHandler) {
  const b = browser(handler);
  const key = /name="key" value="([^"]+)"/.exec(await (await b.request("/critiqs/auth/start?state=s")).text())![1]!;
  return { b, key };
}

test("a verified address can't be swapped for another before choosing a name", async () => {
  const { handler, sent } = await server();
  await signIn(handler, sent, "victim@example.com", "Victim");
  const { b, key } = await startedAttempt(handler);
  await b.form("/critiqs/auth/email", { key, email: "attacker@example.com" });
  const code = /(\d{6})/.exec(sent.at(-1)!.subject)![1]!;
  expect(await (await b.form("/critiqs/auth/code", { key, code })).text()).toContain('name="name"');
  await b.form("/critiqs/auth/email", { key, email: "victim@example.com" });
  const named = await (await b.form("/critiqs/auth/name", { key, name: "Mallory" })).text();
  expect(named).toContain("This sign-in window has expired");
  expect(b.jar.has("critiqs_session")).toBe(false);
});

test("simultaneous wrong codes can't exceed the guess limit, and new codes don't reset it", async () => {
  const { handler, sent } = await server();
  const { b, key } = await startedAttempt(handler);
  await b.form("/critiqs/auth/email", { key, email: "lee@example.com" });
  const code = /(\d{6})/.exec(sent.at(-1)!.subject)![1]!;
  const wrong = code === "000000" ? "111111" : "000000";
  const pages = await Promise.all(Array.from({ length: 30 }, () => b.form("/critiqs/auth/code", { key, code: wrong }).then((r) => r.text())));
  expect(pages.filter((page) => page.includes("isn&#39;t right"))).toHaveLength(5);
  await b.form("/critiqs/auth/email", { key, email: "lee@example.com" });
  const fresh = /(\d{6})/.exec(sent.at(-1)!.subject)![1]!;
  expect(await (await b.form("/critiqs/auth/code", { key, code: fresh })).text()).toContain("Too many wrong codes");
});

test("refuses images that could run scripts, and serves captures sandboxed", async () => {
  const { handler, sent } = await server();
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const projectId = (await dana.api("createProject", { name: "Pilot" })).body.value;
  const send = (type: string, body: BodyInit) =>
    dana.request(`/critiqs/upload?projectId=${projectId}`, { method: "POST", headers: { "X-Critiqs-Request": "1", "Content-Type": type, Origin: SITE }, body });
  const svg = await send("image/svg+xml", '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  expect(svg.status).toBe(400);
  const { fileId } = await (await send("image/png", new Uint8Array([137, 80, 78, 71]))).json();
  const threadId = (await dana.api("createThread", { projectId, anchor, body: "Look", tags: [], capture: { status: "captured", fileId } })).body.value;
  const image = await dana.request(`/critiqs/capture?threadId=${threadId}`);
  expect(image.headers.get("Content-Security-Policy")).toBe("default-src 'none'; sandbox");
});

test("checks every call's arguments before running it", async () => {
  const { handler, sent } = await server();
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const projectId = (await dana.api("createProject", { name: "Pilot" })).body.value;
  const broken = await dana.api("createThread", {
    projectId,
    anchor: { ...anchor, viewState: null },
    body: "x",
    tags: [],
    capture: { status: "failed", failureReason: "x" },
  });
  expect(broken).toMatchObject({ status: 400, body: { error: { code: "invalid", message: "args.anchor.viewState must be an object." } } });
  const threadId = (await dana.api("createThread", { projectId, anchor, body: "x", tags: [], capture: { status: "failed", failureReason: "x" } })).body.value;
  expect((await dana.api("setStatus", { threadId, status: "deleted" })).status).toBe(400);
  expect((await dana.api("remove", { threadId, extra: 1 })).body.error?.message).toBe("args.extra is not expected.");
  expect((await dana.api("threads", { projectId })).body.value).toHaveLength(1);
});

test("tag lists and hashtags are checked at their limits through the API", async () => {
  const { handler, sent } = await server();
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const projectId = (await dana.api("createProject", { name: "Pilot" })).body.value;
  const hashtags = (count: number, from = 0) => Array.from({ length: count }, (_, i) => `#w${from + i}`).join(" ");
  const capture = { status: "failed", failureReason: "x" };
  const threadId = (await dana.api("createThread", { projectId, anchor, body: hashtags(30), tags: ["Bug"], capture })).body.value;
  await dana.api("reply", { threadId, body: hashtags(30, 30), revision: null });
  const thread = async () => (await dana.api("thread", { threadId })).body.value;
  // An older client sends back all 61 tags it was shown, plus the one it toggled on.
  const shown: string[] = (await thread()).tags;
  expect(shown).toHaveLength(61);
  expect(await dana.api("setTags", { threadId, tags: [...shown, "UX copy change"] })).toMatchObject({ status: 200 });
  expect((await thread()).tags.slice(0, 3)).toEqual(["Bug", "UX copy change", "w0"]);
  const huge = Array.from({ length: 251 }, (_, i) => `x${i}`);
  expect(await dana.api("setTags", { threadId, tags: huge })).toMatchObject({ status: 400, body: { error: { message: "args.tags must be a list of at most 250." } } });
  expect(await dana.api("createThread", { projectId, anchor, body: "x", tags: huge.slice(0, 51), capture })).toMatchObject({ status: 400 });
  // A reply writing 31 different hashtags is refused with the reason, and nothing is saved.
  const refused = await dana.api("reply", { threadId, body: hashtags(31, 100), revision: null });
  expect(refused).toMatchObject({ status: 400, body: { error: { code: "invalid", message: "A message can use up to 30 different hashtags; this one uses 31." } } });
  expect((await thread()).messages).toHaveLength(2);
});

test("refuses oversized bodies without reading them all", async () => {
  const { handler, sent } = await server();
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const projectId = (await dana.api("createProject", { name: "Pilot" })).body.value;
  let pulled = 0;
  const endless = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled++;
      controller.enqueue(new Uint8Array(1024 * 1024));
    },
  });
  const response = await dana.request(`/critiqs/upload?projectId=${projectId}`, {
    method: "POST",
    headers: { "X-Critiqs-Request": "1", "Content-Type": "image/png", Origin: SITE },
    body: endless,
    duplex: "half",
  } as RequestInit);
  expect(response.status).toBe(400);
  expect(pulled).toBeLessThan(15);
  const big = await dana.request("/critiqs/api/createProject", {
    method: "POST",
    headers: { "X-Critiqs-Request": "1", "Content-Type": "application/json", Origin: SITE },
    body: JSON.stringify({ name: "x".repeat(2 * 1024 * 1024) }),
  });
  expect(big.status).toBe(400);
});

test("development sign-in trusts the connection's address, not the Host header", async () => {
  const handler = await createCritiqsHandler({ database: bunDriver(new Database(":memory:")), developmentSignIn: true });
  handlers.push(handler);
  const config = async (remoteAddress?: string) =>
    (await (await handler.fetch(new Request("http://localhost/critiqs/critiqs/config"), { remoteAddress })).json()).signIn;
  expect(await config(undefined)).toBe("unavailable");
  expect(await config("203.0.113.9")).toBe("unavailable");
  expect(await config("127.0.0.1")).toBe("development");
  expect(await config("::ffff:127.0.0.1")).toBe("development");
});

test("the Node adapter answers malformed requests, streams bodies, and keeps serving", async () => {
  const { createServer } = await import("node:http");
  const { connect } = await import("node:net");
  const { toNodeListener } = await import("../src/http/node.ts");
  const { handler } = await server();
  const listener = createServer(toNodeListener(handler));
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const port = (listener.address() as { port: number }).port;
  const raw = (text: string) =>
    new Promise<string>((resolve) => {
      const socket = connect(port, "127.0.0.1", () => socket.end(text));
      let reply = "";
      socket.on("data", (chunk) => (reply += chunk));
      socket.on("close", () => resolve(reply));
    });
  expect(await raw("GET /critiqs/me HTTP/1.1\r\nHost: [\r\nConnection: close\r\n\r\n")).toContain("400");
  const config = await raw("GET /critiqs/critiqs/config HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n");
  expect(config).toContain('"transport":"http"');
  // Development sign-in is off here, and the connection address comes from the socket.
  expect(config).toContain('"signIn":"email"');
  await new Promise((resolve) => listener.close(resolve));
});

test("a host-app reviewer has the same ID from the first answer on", async () => {
  const { handler } = await server({ identify: () => ({ id: "42", name: "Pat", email: "pat@acme.test" }) });
  const me = async () => (await (await handler.fetch(new Request(`${SITE}/critiqs/me`))).json()).reviewer.id;
  const first = await me();
  expect(first).toMatch(/^u_/);
  await handler.fetch(
    new Request(`${SITE}/critiqs/api/sync`, { method: "POST", headers: { "X-Critiqs-Request": "1", "Content-Type": "application/json" }, body: "{}" }),
  );
  expect(await me()).toBe(first);
});

// AI, through the real AI SDK path to a local stand-in for an OpenAI-compatible endpoint.

function fakeEndpoint(answer: (system: string, prompt: string) => unknown) {
  const requests: { system: string; prompt: string; authorization: string | null }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as { messages: { role: string; content: string }[] };
      const system = body.messages.find((message) => message.role === "system")?.content ?? "";
      const prompt = body.messages.find((message) => message.role === "user")?.content ?? "";
      requests.push({ system, prompt, authorization: request.headers.get("Authorization") });
      return Response.json({
        id: "chat",
        object: "chat.completion",
        created: 1,
        model: "local-model",
        choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(answer(system, prompt)) }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    },
  });
  return { requests, base: `http://127.0.0.1:${server.port}/v1`, stop: () => server.stop(true) };
}

test("a server with AI searches with interpretation and cited insights, and groups new tags in the background", async () => {
  const endpoint = fakeEndpoint((system, prompt) => {
    if (system.includes("turn a question")) return { terms: ["label"], tags: [], groups: [], status: "unspecified", since: "", until: "", screen: "" };
    if (system.includes("summarize")) return { findings: [{ title: "Labels are unclear", detail: "Reviewers ask for clearer labels.", threads: ["T1", "T8"] }] };
    if (system.includes("organize the tags")) {
      const tags = [...prompt.matchAll(/"([^"]+)"/g)].map((match) => match[1]!);
      return { assignments: tags.map((tag) => ({ tag, groups: [], newGroups: tag === "layout" ? ["Visual design"] : [] })) };
    }
    return { status: "ok" };
  });
  try {
    const who = { current: { id: "1", name: "Dana", email: "dana@acme.test" } };
    const { handler } = await server({
      identify: () => who.current,
      ai: { provider: "compatible", model: "local-model", apiKey: "local-key", baseURL: endpoint.base, encryptionKey: "k".repeat(40), allowedEndpoints: ["https://llm.example.com/v1"] },
    });
    const config = await (await handler.fetch(new Request(`${SITE}/critiqs/critiqs/config`))).json();
    expect(config.ai).toEqual({ managed: false, defaultProvider: "compatible", keysStorable: true });
    const dana = browser(handler);
    const projectId = (await dana.api("createProject", { name: "Pilot", reviewAccess: "anyone" })).body.value;
    const threadId = (await dana.api("createThread", { projectId, anchor, body: "The department label is unclear #layout", tags: [], capture: { status: "failed", failureReason: "x" } })).body.value;

    const found = await dana.api("search", { projectId, question: "What do people say about labels?", scope: { status: "open", screen: null } });
    expect(found.status).toBe(200);
    expect(found.body.value).toMatchObject({ mode: "ai", notice: null, query: { terms: ["label"], status: "open" } });
    expect(found.body.value.results.map((result: { threadId: string }) => result.threadId)).toEqual([threadId]);
    expect(found.body.value.insights).toEqual([{ title: "Labels are unclear", detail: "Reviewers ask for clearer labels.", threadIds: [threadId] }]);
    // The operator's key went to the operator's endpoint, and nowhere into the answer.
    expect(endpoint.requests[0]!.authorization).toBe("Bearer local-key");
    expect(JSON.stringify(found.body)).not.toContain("local-key");

    await handler.groupTags();
    const { value: tags } = (await dana.api("tags", { projectId })).body;
    const visual = tags.groups.find((group: { name: string }) => group.name === "Visual design");
    expect(visual).toMatchObject({ origin: "ai" });
    expect(tags.tags.find((tag: { key: string }) => tag.key === "layout")).toMatchObject({ groupIds: [visual._id], grouping: "ai" });

    // Settings are the owner's: keys go in, only a hint comes out.
    const saved = await dana.api("saveAiSettings", { projectId, enabled: true, mode: "own", provider: "compatible", model: "m2", baseUrl: "https://llm.example.com/v1", apiKey: "owner-secret-9876" });
    expect(saved.body.value).toMatchObject({ provider: "compatible", keyHint: "9876", status: { ready: true } });
    expect(JSON.stringify(saved.body)).not.toContain("owner-secret");
    const evil = await dana.api("saveAiSettings", { projectId, enabled: true, mode: "own", provider: "compatible", model: "m2", baseUrl: "https://evil.example/v1", apiKey: "k" });
    expect(evil.status).toBe(400);
    who.current = { id: "2", name: "Lee", email: "lee@acme.test" };
    expect((await dana.api("aiSettings", { projectId })).status).toBe(403);
    expect((await dana.api("saveAiSettings", { projectId, enabled: false, mode: "own" })).status).toBe(403);
    expect((await dana.api("testAiConnection", { projectId })).status).toBe(403);
    // Anyone with access can still search; the project's own provider at llm.example.com is unreachable here, so search falls back.
    const basic = await dana.api("search", { projectId, question: "department", scope: { status: "all", screen: null } });
    expect(basic.body.value.mode).toBe("basic");
    expect(basic.body.value.notice).toStartWith("AI unavailable: basic search.");
    expect(basic.body.value.results).toHaveLength(1);
  } finally {
    endpoint.stop();
  }
});

test("without AI, search is basic and grouping leaves tags ungrouped; the operator's encryption key must be strong", async () => {
  const { handler } = await server({ identify: () => ({ id: "1", name: "Dana", email: "dana@acme.test" }) });
  const dana = browser(handler);
  const projectId = (await dana.api("createProject", { name: "Pilot" })).body.value;
  await dana.api("createThread", { projectId, anchor, body: "Spacing is off #spacing", tags: [], capture: { status: "failed", failureReason: "x" } });
  const found = (await dana.api("search", { projectId, question: "#spacing", scope: { status: "all", screen: null } })).body.value;
  expect(found).toMatchObject({ mode: "basic", query: { tags: ["spacing"] } });
  expect(found.results).toHaveLength(1);
  await handler.groupTags();
  const tags = (await dana.api("tags", { projectId })).body.value;
  expect(tags.tags.find((tag: { key: string }) => tag.key === "spacing").grouping).toBe("none");
  const keyless = await dana.api("saveAiSettings", { projectId, enabled: true, mode: "own", provider: "openai", model: "gpt", apiKey: "sk-1" });
  expect(keyless.body.error?.message).toContain("CRITIQS_AI_ENCRYPTION_KEY");
  await expect(server({ ai: { encryptionKey: "short" } })).rejects.toThrow("at least 32 characters");
});

test("a server lets each person save, test, and remove their own AI, which projects whose rule allows it use", async () => {
  const endpoint = fakeEndpoint((system) => {
    if (system.includes("turn a question")) return { terms: ["label"], tags: [], groups: [], status: "unspecified", since: "", until: "", screen: "" };
    if (system.includes("summarize")) return { findings: [] };
    return { status: "ok" };
  });
  try {
    const who = { current: { id: "1", name: "Dana", email: "dana@acme.test" } as HostUser | null };
    const { handler } = await server({
      identify: () => who.current,
      ai: { encryptionKey: "k".repeat(40), allowedEndpoints: [endpoint.base], allowLocalEndpoints: true },
    });
    const config = await (await handler.fetch(new Request(`${SITE}/critiqs/critiqs/config`))).json();
    expect(config.personalAi).toBe(true);
    const b = browser(handler);
    const projectId = (await b.api("createProject", { name: "Pilot", reviewAccess: "anyone" })).body.value;
    await b.api("createThread", { projectId, anchor, body: "The department label is unclear", tags: [], capture: { status: "failed", failureReason: "x" } });
    // Each person pays; the project has no connection of its own.
    expect((await b.api("saveAiSettings", { projectId, enabled: true, mode: "own", rule: "personal" })).body.value).toMatchObject({ rule: "personal" });

    expect((await b.api("personalAiSettings")).body.value).toMatchObject({ saved: false, keyHint: null });
    const mine = { enabled: true, mode: "own", provider: "compatible", model: "mine", baseUrl: endpoint.base, apiKey: "personal-secret-4321" };
    expect((await b.api("savePersonalAiSettings", { ...mine, rule: "project" })).status).toBe(400);
    const saved = await b.api("savePersonalAiSettings", mine);
    expect(saved.body.value).toMatchObject({ saved: true, provider: "compatible", model: "mine", keyHint: "4321", status: { ready: true } });
    expect(JSON.stringify(saved.body)).not.toContain("personal-secret");
    expect((await b.api("testPersonalAiConnection")).body.value).toMatchObject({ ok: true });
    expect((await b.api("personalAiSettings")).body.value.lastTest).toMatchObject({ ok: true });
    const danas = (await b.api("search", { projectId, question: "labels", scope: { status: "all", screen: null } })).body.value;
    expect(danas).toMatchObject({ mode: "ai", notice: null });
    expect(endpoint.requests.every((request) => request.authorization === "Bearer personal-secret-4321")).toBe(true);

    // Lee has no AI of his own and doesn't see Dana's.
    who.current = { id: "2", name: "Lee", email: "lee@acme.test" };
    expect((await b.api("personalAiSettings")).body.value).toMatchObject({ saved: false, keyHint: null });
    const lees = (await b.api("search", { projectId, question: "labels", scope: { status: "all", screen: null } })).body.value;
    expect(lees).toMatchObject({ mode: "basic", noticeCode: "setup-ai", notice: "AI unavailable: basic search. Set up your AI to use this." });

    who.current = { id: "1", name: "Dana", email: "dana@acme.test" };
    expect((await b.api("removePersonalAiSettings")).body.value).toMatchObject({ saved: false });
    expect((await b.api("search", { projectId, question: "labels", scope: { status: "all", screen: null } })).body.value).toMatchObject({ noticeCode: "setup-ai" });
    // A self-hosted server has no plans, so there is no Critiqs AI usage to show.
    expect((await b.api("personalAiUsage", { day: "2026-11-23" })).body).toEqual({ value: null });
    expect((await b.api("personalAiUsage", { day: 20261123 })).status).toBe(400);
    who.current = null;
    expect((await b.api("personalAiSettings")).status).toBe(401);
    expect((await b.api("personalAiUsage")).status).toBe(401);
  } finally {
    endpoint.stop();
  }
});

test("a server lists providers' models for a project's owner and for each person, and tells people which models they may choose", async () => {
  const requests: string[] = [];
  const aiFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(`${String(input)} ${new Headers(init?.headers).get("authorization")}`);
    return Response.json({ data: [{ id: "gpt-test" }, { id: "gpt-big" }] });
  }) as typeof fetch;
  const who = { current: { id: "1", name: "Dana", email: "dana@acme.test" } as HostUser | null };
  const { handler } = await server({ identify: () => who.current, ai: { encryptionKey: "k".repeat(40) }, aiFetch });
  const b = browser(handler);
  const projectId = (await b.api("createProject", { name: "Pilot", reviewAccess: "anyone" })).body.value;
  const saved = await b.api("saveAiSettings", { projectId, enabled: true, mode: "own", provider: "openai", model: "gpt-test", models: ["gpt-test", "gpt-big"], apiKey: "sk-project-1111" });
  expect(saved.body.value.deployment.providers).toContain("openrouter");

  expect((await b.api("listAiModels", { projectId })).body.value).toEqual({ ok: true, models: [{ id: "gpt-big", label: null }, { id: "gpt-test", label: null }], truncated: false });
  expect(requests).toEqual(["https://api.openai.com/v1/models Bearer sk-project-1111"]);
  expect((await b.api("listAiModels", { projectId, draft: { provider: "openrouter", apiKey: "sk-or-2222" } })).body.value).toMatchObject({ ok: true });
  expect(requests.at(-1)).toBe("https://openrouter.ai/api/v1/models Bearer sk-or-2222");
  expect((await b.api("listAiModels", { projectId, draft: { provider: "elsewhere" } })).status).toBe(400);
  expect((await b.api("listPersonalAiModels", { draft: { provider: "openai", apiKey: "sk-mine-3333" } })).body.value).toMatchObject({ ok: true });
  expect(requests.at(-1)).toBe("https://api.openai.com/v1/models Bearer sk-mine-3333");
  // Typed keys are used for their request only.
  expect(JSON.stringify((await b.api("personalAiSettings")).body)).not.toContain("sk-mine");
  expect(JSON.stringify((await b.api("aiSettings", { projectId })).body)).not.toContain("sk-or");

  // Lee may not list the project's models, but sees which of them he may choose, without its key.
  who.current = { id: "2", name: "Lee", email: "lee@acme.test" };
  expect((await b.api("listAiModels", { projectId })).status).toBe(403);
  const choice = (await b.api("aiChoice", { projectId })).body.value;
  expect(choice).toEqual({ source: "project", models: [{ id: "gpt-test", label: "gpt-test" }, { id: "gpt-big", label: "gpt-big" }], defaultModel: "gpt-test", localAiAllowed: true });
  expect(JSON.stringify(choice)).not.toContain("sk-");
});

test("serves Local AI search endpoints with strict validation, auth, policy, and visibility rechecks", async () => {
  const who = { current: { id: "1", name: "Dana", email: "dana@acme.test" } as HostUser | null };
  const { handler } = await server({ identify: () => who.current, ai: { encryptionKey: "k".repeat(40) } });
  const b = browser(handler);
  const projectId = (await b.api("createProject", { name: "Pilot", reviewAccess: "anyone" })).body.value;
  await b.api("saveAiSettings", { projectId, enabled: true, mode: "own", provider: "openai", model: "gpt-test", apiKey: "sk-proj-secret-1111" });
  const threadId = (
    await b.api("createThread", { projectId, anchor, body: "Header spacing feels tight #spacing", tags: [], capture: { status: "failed", failureReason: "x" } })
  ).body.value;
  const deletedId = (
    await b.api("createThread", { projectId, anchor, body: "Header deleted", tags: [], capture: { status: "failed", failureReason: "x" } })
  ).body.value;
  await b.api("remove", { threadId: deletedId });
  const otherProjectId = (await b.api("createProject", { name: "Other" })).body.value;
  const otherThreadId = (
    await b.api("createThread", { projectId: otherProjectId, anchor, body: "Header elsewhere", tags: [], capture: { status: "failed", failureReason: "x" } })
  ).body.value;

  const planRes = await b.api("prepareLocalSearch", { projectId, question: "header", scope: { status: "all", screen: null } });
  expect(planRes.status).toBe(200);
  const plan = planRes.body.value;
  expect(plan).toMatchObject({ projectId, question: "header", allowed: true, disabledReason: null, today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
  expect(JSON.stringify(plan)).not.toMatch(/sk-proj|connection|apiKey|secret/);

  const query = { terms: ["header"], tags: [], groupIds: [], status: "all", screen: null, since: null, until: null };
  const retrieveRes = await b.api("retrieveLocalSearch", { projectId, query, groups: plan.groups });
  expect(retrieveRes.status).toBe(200);
  expect(retrieveRes.body.value.results.map((entry: { threadId: string }) => entry.threadId)).toEqual([threadId]);

  const surviving = retrieveRes.body.value.results[0];
  const finalizeRes = await b.api("finalizeLocalSearch", {
    projectId,
    response: {
      mode: "ai",
      notice: null,
      query,
      results: [surviving, { ...surviving, threadId: deletedId }, { ...surviving, threadId: otherThreadId }],
      truncated: false,
      insights: [
        { title: "Spacing", detail: "Tight header.", threadIds: [threadId, deletedId, otherThreadId] },
        { title: "Ghost", detail: "Drop me.", threadIds: [deletedId] },
      ],
      insightNotice: null,
    },
  });
  expect(finalizeRes.status).toBe(200);
  expect(finalizeRes.body.value.results.map((entry: { threadId: string }) => entry.threadId)).toEqual([threadId]);
  expect(finalizeRes.body.value.insights).toEqual([{ title: "Spacing", detail: "Tight header.", threadIds: [threadId] }]);

  // Project policy blocks Local AI cleanly without leaking keys, and strips retrieval candidates.
  await b.api("saveAiSettings", { projectId, enabled: false, mode: "own" });
  expect((await b.api("prepareLocalSearch", { projectId, question: "header", scope: { status: "all", screen: null } })).body.value).toMatchObject({
    allowed: false,
    disabledReason: "AI is turned off for this project.",
  });
  expect((await b.api("retrieveLocalSearch", { projectId, query, groups: [] })).body.value.candidates).toEqual([]);
  await b.api("saveAiSettings", { projectId, enabled: true, mode: "own", rule: "project" });
  expect((await b.api("prepareLocalSearch", { projectId, question: "header", scope: { status: "all", screen: null } })).body.value).toMatchObject({
    allowed: false,
    disabledReason: "This project uses only its own AI connection.",
  });
  expect((await b.api("retrieveLocalSearch", { projectId, query, groups: [] })).body.value.candidates).toEqual([]);

  // Malformed shapes return 400.
  expect((await b.api("prepareLocalSearch", { projectId, question: "header", scope: { status: "all", screen: null }, extra: true })).status).toBe(400);
  expect((await b.api("retrieveLocalSearch", { projectId, query: { ...query, status: "bad" }, groups: [] })).status).toBe(400);
  expect((await b.api("retrieveLocalSearch", { projectId, query, groups: [{ id: "", tagKeys: [] }] })).status).toBe(400);
  expect((await b.api("finalizeLocalSearch", { projectId, response: { mode: "ai" } })).status).toBe(400);
  expect((await b.api("finalizeLocalSearch", { projectId, response: { mode: "ai", notice: null, query, results: [{ ...surviving, extra: 1 }], truncated: false, insights: [], insightNotice: null } })).status).toBe(400);

  // Unauthenticated callers get 401; non-members of org-only projects get 403.
  who.current = null;
  expect((await b.api("prepareLocalSearch", { projectId, question: "header", scope: { status: "all", screen: null } })).status).toBe(401);
  expect((await b.api("retrieveLocalSearch", { projectId, query, groups: [] })).status).toBe(401);
  expect((await b.api("finalizeLocalSearch", { projectId, response: finalizeRes.body.value })).status).toBe(401);

  who.current = { id: "1", name: "Dana", email: "dana@acme.test" };
  await b.api("setReviewAccess", { projectId, reviewAccess: "organization" });
  who.current = { id: "2", name: "Lee", email: "lee@acme.test" };
  expect((await b.api("prepareLocalSearch", { projectId, question: "header", scope: { status: "all", screen: null } })).status).toBe(403);
  expect((await b.api("retrieveLocalSearch", { projectId, query, groups: [] })).status).toBe(403);
  expect((await b.api("finalizeLocalSearch", { projectId, response: finalizeRes.body.value })).status).toBe(403);
});

test("checks a prototype's address for signed-in people, never connecting to private addresses, within hourly limits", async () => {
  const connected: string[] = [];
  const addressCheck: AddressCheckDeps = {
    resolve: async (hostname) => [{ address: hostname === "inside.example.com" ? "10.0.0.8" : "93.184.215.14", family: 4 }],
    fetchPinned: async ({ url }) => {
      connected.push(url.href);
      const html = '<html><script id="__NEXT_DATA__" type="application/json">{}</script></html>';
      return { status: 200, headers: {}, body: (async function* () { yield new TextEncoder().encode(html); })() };
    },
  };
  const who = { current: null as HostUser | null };
  const { handler } = await server({ identify: () => who.current, addressCheck });
  const b = browser(handler);
  expect((await b.api("checkPrototypeAddress", { address: "https://proto.example.com" })).status).toBe(401);
  expect(connected).toEqual([]);

  who.current = { id: "1", name: "Dana", email: "dana@acme.test" };
  expect((await b.api("checkPrototypeAddress", { address: "https://proto.example.com" })).body.value).toEqual({ kind: "public", stack: "next" });
  expect((await b.api("checkPrototypeAddress", { address: "https://inside.example.com" })).body.value).toEqual({ kind: "unreachable" });
  expect((await b.api("checkPrototypeAddress", { address: "http://localhost:3000" })).body.value).toEqual({ kind: "local" });
  expect(connected).toEqual(["https://proto.example.com/"]);

  // Invalid input is an error to show, and isn't counted.
  expect((await b.api("checkPrototypeAddress", { address: "https://dana:pw@proto.example.com" })).body.error).toEqual({
    code: "invalid",
    message: "Leave the username and password out of the address.",
  });
  expect((await b.api("checkPrototypeAddress", { address: 5 })).status).toBe(400);
  expect((await b.api("checkPrototypeAddress", { address: "https://proto.example.com", extra: 1 })).status).toBe(400);

  for (let used = 3; used < ADDRESS_CHECKS_PER_PERSON_PER_HOUR; used++) {
    expect((await b.api("checkPrototypeAddress", { address: "http://localhost:3000" })).status).toBe(200);
  }
  const limited = await b.api("checkPrototypeAddress", { address: "https://proto.example.com" });
  expect(limited).toMatchObject({ status: 429, body: { error: { code: "limit", message: "You've checked 20 addresses this hour. Try again later, or skip this step." } } });
  expect(connected).toHaveLength(1);
  // Someone else still can.
  who.current = { id: "2", name: "Lee", email: "lee@acme.test" };
  expect((await b.api("checkPrototypeAddress", { address: "http://localhost:3000" })).body.value).toEqual({ kind: "local" });
});

test("address checks stop for everyone past the deployment's hourly limit, and start again the next hour", async () => {
  const { handler } = await server();
  const person = (n: number) => ({ tokenIdentifier: `host|${n}`, name: `P${n}`, email: `p${n}@acme.test`, emailVerified: true, pictureUrl: null, profileVersion: null });
  const hour = Date.UTC(2026, 10, 25, 9);
  const people = ADDRESS_CHECKS_PER_HOUR / ADDRESS_CHECKS_PER_PERSON_PER_HOUR;
  for (let n = 0; n < people; n++) {
    for (let i = 0; i < ADDRESS_CHECKS_PER_PERSON_PER_HOUR; i++) await handler.store.transaction((s) => claimAddressCheck(s, person(n), hour + n * 1000));
  }
  const refused = await handler.store.transaction((s) => claimAddressCheck(s, person(people), hour + 3_599_000)).catch((error: unknown) => error);
  expect(refused).toMatchObject({ code: "limit", message: "Critiqs is checking a lot of addresses right now. Try again in a few minutes, or skip this step." });
  // The next hour, a full hour's worth of checks again.
  for (let i = 0; i < ADDRESS_CHECKS_PER_PERSON_PER_HOUR; i++) await handler.store.transaction((s) => claimAddressCheck(s, person(people), hour + 3_600_000));
});

test("a server can turn the address check off, and says so in its configuration", async () => {
  const { handler } = await server({ identify: () => ({ id: "1", name: "Dana", email: "dana@acme.test" }), addressCheck: false });
  expect((await (await handler.fetch(new Request(`${SITE}/critiqs/critiqs/config`))).json()).addressCheck).toBe(false);
  const b = browser(handler);
  for (const address of ["https://proto.example.com", "http://localhost:3000"]) {
    expect(await b.api("checkPrototypeAddress", { address })).toEqual({
      status: 410,
      body: { error: { code: "unavailable", message: "This Critiqs server doesn't check prototype addresses." } },
    });
  }
  // Nothing was counted: the hourly limit is untouched.
  const person = { tokenIdentifier: "host|1", name: "Dana", email: "dana@acme.test", emailVerified: true, pictureUrl: null, profileVersion: null };
  for (let i = 0; i < ADDRESS_CHECKS_PER_PERSON_PER_HOUR; i++) await handler.store.transaction((s) => claimAddressCheck(s, person, Date.now()));
});

test("onboarding saves the person's answers and creates a project with its answers, stack, and starting tags", async () => {
  const { handler } = await server({ identify: () => ({ id: "1", name: "Dana", email: "dana@acme.test" }) });
  const b = browser(handler);
  expect(await b.api("saveAboutYou", { role: "designer", teamSize: "bogus" })).toEqual({ status: 200, body: { value: null } });
  expect(await handler.store.transaction((s) => s.users.byToken("host|1"))).toMatchObject({ role: "designer" });
  const created = await b.api("createProject", {
    name: "acme-proto.vercel.app",
    onboarding: { codeAccess: "teammate", feedbackFrom: ["clients"], purpose: "design-review" },
    stack: "nuxt",
  });
  expect(created.status).toBe(200);
  expect((await b.api("project", { projectId: created.body.value })).body.value.tags).toEqual(["Design change request", "UX copy change", "Bug", "User feedback"]);
  expect((await handler.store.transaction((s) => s.projects.get(created.body.value)))!.onboarding).toEqual({
    codeAccess: "teammate",
    feedbackFrom: ["clients"],
    purpose: "design-review",
    stack: "nuxt",
  });
  // Shapes are checked before anything runs, as Convex's validators check them.
  for (const [name, args] of [
    ["saveAboutYou", { role: 1 }],
    ["saveAboutYou", { admin: true }],
    ["createProject", { name: "X", onboarding: { purpose: 2 } }],
    ["createProject", { name: "X", onboarding: { feedbackFrom: Array(11).fill("team") } }],
    ["createProject", { name: "X", stack: ["next"] }],
  ] as const) {
    expect((await b.api(name, args)).status).toBe(400);
  }
});

/** People the host app signs in, chosen per request by a test header. */
const people: Record<string, HostUser> = {
  dana: { id: "1", name: "Dana", email: "dana@acme.test" },
  sam: { id: "2", name: "Sam", email: "sam@acme.test" },
  lee: { id: "3", name: "Lee", email: "lee@acme.test" },
};
const asPerson = (request: Request) => people[request.headers.get("X-Test-Person") ?? ""] ?? null;

function personBrowser(handler: CritiqsHandler, who: string) {
  const api = async (name: string, args: Record<string, unknown> = {}) => {
    const response = await handler.fetch(
      new Request(`${SITE}/critiqs/api/${name}`, {
        method: "POST",
        headers: { "X-Critiqs-Request": "1", "Content-Type": "application/json", Origin: SITE, "X-Test-Person": who },
        body: JSON.stringify(args),
      }),
    );
    return { status: response.status, body: (await response.json()) as { value?: any; error?: { code: string; message: string } } };
  };
  return { api };
}

test("a project's owner emails its setup steps; the developer opens the setup link; a report stops further emails", async () => {
  const { handler, sent } = await server({ identify: asPerson, webUrl: "https://critiqs.example/", publicUrl: "https://app.example.com/" });
  // A request from inside the network first: report links still use the configured public address.
  await handler.fetch(new Request("http://backend.internal.test/critiqs/critiqs/health"));
  expect((await (await handler.fetch(new Request(`${SITE}/critiqs/critiqs/config`))).json()).developerEmails).toBe(true);
  const dana = personBrowser(handler, "dana");
  const projectId = (await dana.api("createProject", { name: "Acme", reviewUrl: "https://acme.example", onboarding: { codeAccess: "nobody" }, stack: "react" })).body.value;
  const result = await dana.api("sendDeveloperSetup", { projectId, emails: ["Sam@acme.test", "nope"] });
  expect(result.body.value).toEqual([
    { email: "sam@acme.test", status: "sent", sendId: expect.stringMatching(/^E_/), invite: "created" },
    { email: "nope", status: "invalid", message: "Enter a valid email address." },
  ]);
  const sendId = result.body.value[0].sendId;
  // Only the setup email goes out: the organization invite sends none of its own.
  expect(sent.map((email) => [email.to, email.fromName, email.replyTo, email.idempotencyKey])).toEqual([
    ["sam@acme.test", "Dana via Critiqs", "dana@acme.test", `critiqs-developer:${sendId}:0`],
  ]);
  expect(sent[0]!.text).toContain(`Setup steps: https://critiqs.example/setup/${sendId}`);
  expect((await dana.api("developerSends", { projectId })).body.value).toEqual([
    { sendId, email: "sam@acme.test", status: "sent", lastSentAt: expect.any(Number), resendAt: expect.any(Number) },
  ]);
  // The developer, signed in with that address, sees the steps; someone else sees nothing, as for a send that doesn't exist.
  const shown = await personBrowser(handler, "sam").api("developerSetup", { sendId });
  expect(shown.body.value).toMatchObject({ projectId, projectName: "Acme", stack: { id: "react" }, installCommands: ["npm install critiqs-react", `npx critiqs init ${projectId}`], inviterName: "Dana" });
  const lee = personBrowser(handler, "lee");
  expect((await lee.api("developerSetup", { sendId })).status).toBe(404);
  // A copied message links to the project instead: outsiders get 404, while managers see the project and its saved stack.
  expect((await lee.api("projectSetup", { projectId })).status).toBe(404);
  expect((await dana.api("projectSetup", { projectId })).body.value).toMatchObject({ stack: { id: "react", label: "React (Vite)", installable: true } });
  expect((await personBrowser(handler, "nobody").api("projectSetup", { projectId })).body.error?.code).toBe("unauthenticated");
  expect((await lee.api("developerSetup", { sendId: "e_00000000000000000000000000000000" })).body).toEqual((await lee.api("developerSetup", { sendId })).body);
  expect((await lee.api("developerSends", { projectId })).status).toBe(403);
  expect((await lee.api("sendDeveloperSetup", { projectId, emails: ["x@acme.test"] })).status).toBe(403);
  // The report link asks first, since mail scanners open links; confirming stops emails to that inbox.
  const reportUrl = /Report it: (\S+)/.exec(sent[0]!.text)![1]!;
  expect(reportUrl.startsWith("https://app.example.com/critiqs/developer-emails/report?token=")).toBe(true);
  const ask = await handler.fetch(new Request(reportUrl));
  expect(await ask.text()).toContain("Stop emails from Critiqs to this address?");
  const token = new URL(reportUrl).searchParams.get("token")!;
  const post = (value: string) =>
    handler.fetch(new Request(`${SITE}/critiqs/developer-emails/report`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: value }).toString() }));
  expect(await (await post(`${token}x`)).text()).toContain("Link not recognized");
  const leesProject = (await lee.api("createProject", { name: "Lee's" })).body.value;
  expect((await lee.api("sendDeveloperSetup", { projectId: leesProject, emails: ["sam+x@acme.test"] })).body.value[0].status).toBe("sent");
  expect(await (await post(token)).text()).toContain("Critiqs won&#39;t email this address again.");
  const other = (await lee.api("createProject", { name: "Another" })).body.value;
  expect((await lee.api("sendDeveloperSetup", { projectId: other, emails: ["sam@acme.test"] })).body.value).toEqual([{ email: "sam@acme.test", status: "suppressed" }]);
});

test("a setup email the mail service refuses is recorded as failed, and can be sent again at once", async () => {
  let refuse = true;
  const sent: MailMessage[] = [];
  const mailer: Mailer = {
    send: async (message) => {
      if (refuse) throw new MailError("The email service refused the message (422).", { confirmed: true });
      sent.push(message);
    },
  };
  const { handler } = await server({ identify: asPerson, webUrl: "https://critiqs.example", publicUrl: "https://app.example.com", mailer });
  const dana = personBrowser(handler, "dana");
  const projectId = (await dana.api("createProject", { name: "Acme" })).body.value;
  expect((await dana.api("sendDeveloperSetup", { projectId, emails: ["sam@acme.test"] })).body.value[0].status).toBe("sent");
  expect((await dana.api("developerSends", { projectId })).body.value[0].status).toBe("failed");
  refuse = false;
  expect((await dana.api("sendDeveloperSetup", { projectId, emails: ["sam@acme.test"] })).body.value[0].status).toBe("sent");
  expect((await dana.api("developerSends", { projectId })).body.value[0].status).toBe("sent");
  expect(sent.map((email) => email.idempotencyKey.endsWith(":1"))).toEqual([true]);
});

test("without webUrl or publicUrl a server sends no setup emails and reserves nothing; an invalid one stops it from starting", async () => {
  for (const missing of [{ publicUrl: "https://app.example.com" }, { webUrl: "https://critiqs.example" }]) {
    const { handler, sent } = await server({ identify: asPerson, ...missing });
    expect((await (await handler.fetch(new Request(`${SITE}/critiqs/critiqs/config`))).json()).developerEmails).toBe(false);
    const dana = personBrowser(handler, "dana");
    const projectId = (await dana.api("createProject", { name: "Acme" })).body.value;
    expect(await dana.api("sendDeveloperSetup", { projectId, emails: ["sam@acme.test"] })).toEqual({
      status: 410,
      body: { error: { code: "unavailable", message: "This Critiqs server can't send setup emails. Copy the message instead." } },
    });
    expect((await dana.api("developerSends", { projectId })).body.value).toEqual([]);
    expect(sent).toEqual([]);
  }
  const { handler } = await server({ identify: asPerson });
  const dana = personBrowser(handler, "dana");
  const projectId = (await dana.api("createProject", { name: "Acme" })).body.value;
  await expect(server({ webUrl: "http://critiqs.example" })).rejects.toThrow("webUrl must be an https:// address");
  await expect(server({ publicUrl: "http://app.example.com" })).rejects.toThrow("publicUrl must be an https:// address");
  await expect(server({ publicUrl: "https://app.example.com/?x=1" })).rejects.toThrow("publicUrl must be an https:// address");
  expect((await dana.api("sendDeveloperSetup", { projectId, emails: Array(4).fill("a@acme.test") })).status).toBe(400);
});

test("the report page's form posts back to its own address, so a proxy prefix in publicUrl survives", async () => {
  const { handler, sent } = await server({ identify: asPerson, webUrl: "https://critiqs.example", publicUrl: "https://example.test/outside" });
  // A proxy serves the app under /outside and strips it before the request reaches Critiqs.
  const outside = (url: URL, init?: RequestInit) =>
    url.origin === "https://example.test" && url.pathname.startsWith("/outside/")
      ? handler.fetch(new Request(`${SITE}${url.pathname.slice("/outside".length)}${url.search}`, init))
      : Promise.resolve(new Response("Not found", { status: 404 }));
  const dana = personBrowser(handler, "dana");
  const projectId = (await dana.api("createProject", { name: "Acme" })).body.value;
  await dana.api("sendDeveloperSetup", { projectId, emails: ["sam@acme.test"] });
  const reportUrl = new URL(/Report it: (\S+)/.exec(sent[0]!.text)![1]!);
  expect(reportUrl.pathname).toBe("/outside/critiqs/developer-emails/report");
  const page = await outside(reportUrl);
  const form = /<form method="post"(?: action="([^"]*)")?>/.exec(await page.text())!;
  // The browser resolves the form's action against the page's own address.
  const action = new URL(form[1] ?? "", reportUrl);
  const posted = await outside(action, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: reportUrl.searchParams.get("token")! }).toString() });
  expect([action.pathname, posted.status]).toEqual(["/outside/critiqs/developer-emails/report", 200]);
  expect(await posted.text()).toContain("Critiqs won&#39;t email this address again.");
});

test("the component's report reads a small body only, so a huge one is never held in memory", async () => {
  const { handler } = await server();
  let pulled = 0;
  // 32 MB, sent as it is read: a server that reads it whole pulls all of it.
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled >= 32 * 1024 * 1024) return controller.close();
      pulled += 65_536;
      controller.enqueue(new Uint8Array(65_536).fill(120));
    },
  });
  const response = await handler.fetch(new Request(`${SITE}/critiqs/critiqs/connected`, { method: "POST", body, duplex: "half" } as RequestInit));
  expect([response.status, response.headers.get("Access-Control-Allow-Origin")]).toEqual([204, "*"]);
  expect(pulled).toBeLessThan(1_000_000);
}, 10_000);

test("several presses of Send at once send one email, even through a mailer that ignores idempotency keys", async () => {
  const delivered: MailMessage[] = [];
  // A host's own mailer, such as plain SMTP: no idempotency, and slow enough that the presses overlap.
  const mailer: Mailer = { send: async (message) => void (await Bun.sleep(50), delivered.push(message)) };
  const { handler } = await server({ identify: asPerson, webUrl: "https://critiqs.example/", publicUrl: "https://app.example.com/", mailer });
  const dana = personBrowser(handler, "dana");
  const projectId = (await dana.api("createProject", { name: "Acme", reviewUrl: "https://acme.example" })).body.value;
  // The first press's email has no answer yet when two more arrive.
  const presses = await Promise.all([0, 1, 2].map(() => dana.api("sendDeveloperSetup", { projectId, emails: ["sam@acme.test"] })));
  expect(presses.map((press) => press.body.value?.[0]?.status ?? press.body.error)).toEqual(["sent", "sent", "sent"]);
  const signups = delivered.filter((message) => message.to === "sam@acme.test" && message.idempotencyKey.startsWith("critiqs-developer:"));
  expect(signups).toHaveLength(1);
});

test("servers sharing one database see each other's changes when they poll, and the version survives a restart", async () => {
  const database = new Database(":memory:");
  const identify = () => ({ id: "1", name: "Pat", email: "pat@acme.test" });
  const { handler: first } = await server({ identify, database });
  const { handler: second } = await server({ identify, database });
  const version = async (handler: CritiqsHandler) => (await (await handler.fetch(new Request(`${SITE}/critiqs/changes`))).json()).version as number;
  const before = await version(second);
  expect(await version(first)).toBe(before);
  expect((await browser(first).api("createProject", { name: "Pilot" })).status).toBe(200);
  expect(await version(second)).toBeGreaterThan(before);
  const after = await version(first);
  first.close();
  const { handler: restarted } = await server({ identify, database });
  expect(await version(restarted)).toBe(after);
});

test("HTTP server soft-deletes and restores projects, hides them from health, and emails admins once", async () => {
  const delivered: MailMessage[] = [];
  const mailer: Mailer = { send: async (message) => void delivered.push(message) };
  const { handler } = await server({ identify: asPerson, webUrl: "https://critiqs.example", publicUrl: "https://app.example.com", mailer });
  const dana = personBrowser(handler, "dana");
  const lee = personBrowser(handler, "lee");
  const projectId = (await dana.api("createProject", { name: "Pilot App", reviewUrl: "https://pilot.example", reviewAccess: "anyone" })).body.value as string;
  const orgId = (await dana.api("myOrganizations")).body.value[0].id as string;
  await dana.api("inviteMember", { organizationId: orgId, email: "lee@acme.test", role: "member" });
  await lee.api("sync");
  delivered.length = 0;

  expect((await (await handler.fetch(new Request(`${SITE}/critiqs/critiqs/health?projectId=${projectId}`))).json()).project).toBe("found");
  // Regular member cannot delete.
  expect((await lee.api("deleteProject", { projectId })).status).toBe(403);

  // Owner deletes: health reports missing, project appears in deletedProjects, admin gets one email.
  const first = await dana.api("deleteProject", { projectId });
  expect(first.status).toBe(200);
  expect(first.body.value.purgeAfter - first.body.value.deletedAt).toBe(30 * 24 * 60 * 60 * 1000);
  expect((await (await handler.fetch(new Request(`${SITE}/critiqs/critiqs/health?projectId=${projectId}`))).json()).project).toBe("missing");
  expect((await dana.api("deletedProjects")).body.value.projects.map((p: { _id: string }) => p._id)).toEqual([projectId]);
  expect((await lee.api("deletedProjects")).body.value.projects).toEqual([]);
  expect(delivered.map((m) => m.to)).toEqual(["dana@acme.test"]);
  expect(delivered[0]!.subject).toContain("Pilot App was deleted from ");
  expect(delivered[0]!.text).toContain("dana@acme.test");
  expect(delivered[0]!.text).toContain("deleted for good.");

  // Idempotent second delete sends no duplicate email.
  const second = await dana.api("deleteProject", { projectId });
  expect(second.status).toBe(200);
  expect(second.body.value).toEqual(first.body.value);
  expect(delivered).toHaveLength(1);

  // Restore brings the project back to health and active reads.
  expect((await lee.api("restoreProject", { projectId })).status).toBe(403);
  expect((await dana.api("restoreProject", { projectId })).status).toBe(200);
  expect((await (await handler.fetch(new Request(`${SITE}/critiqs/critiqs/health?projectId=${projectId}`))).json()).project).toBe("found");
  expect((await dana.api("deletedProjects")).body.value.projects).toEqual([]);
});

test("HTTP server periodic purge erases expired soft-deleted projects and their stored files", async () => {
  const { handler } = await server({ identify: asPerson });
  const dana = personBrowser(handler, "dana");
  const projectId = (await dana.api("createProject", { name: "Expiring App" })).body.value as string;
  const uploadRes = await handler.fetch(
    new Request(`${SITE}/critiqs/upload?projectId=${projectId}`, {
      method: "POST",
      headers: { "X-Critiqs-Request": "1", "Content-Type": "image/png", Origin: SITE, "X-Test-Person": "dana" },
      body: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]),
    }),
  );
  expect(uploadRes.status).toBe(200);
  const { fileId } = (await uploadRes.json()) as { fileId: string };
  const threadRes = await dana.api("createThread", {
    projectId,
    anchor,
    body: "Needs cleanup",
    tags: [],
    capture: { status: "captured", fileId },
  });
  expect(threadRes.status).toBe(200);

  expect((await dana.api("deleteProject", { projectId })).status).toBe(200);
  // Before expiry: purge does nothing.
  await handler.purgeExpiredProjects();
  expect(await handler.store.transaction((s) => s.projects.get(projectId))).not.toBeNull();
  expect(await handler.store.readFile(fileId)).not.toBeNull();

  // Backdate purgeAfter past now and trigger the server's purge pass.
  await handler.store.transaction((s) =>
    s.projects.patch(projectId, { deletion: { deletedAt: Date.now() - 31 * 24 * 60 * 60_000, deletedBy: "u_actor", purgeAfter: Date.now() - 1000 } }),
  );
  const beforeVersion = await handler.store.readVersion();
  await handler.purgeExpiredProjects();
  expect(await handler.store.transaction((s) => s.projects.get(projectId))).toBeNull();
  expect(await handler.store.readFile(fileId)).toBeNull();
  expect(await handler.store.readVersion()).toBeGreaterThan(beforeVersion);
});

const BOOTSTRAP_ID = "p_0123456789abcdef0123456789abcdef";

test("auto-bootstrap creates the first project with organization-only access and lets the first email reviewer comment right away", async () => {
  const database = new Database(":memory:");
  const sent: MailMessage[] = [];
  const handler = await createCritiqsHandler({
    database: bunDriver(database),
    project: { id: BOOTSTRAP_ID, name: "Pilot App" },
    mailer: { send: async (message) => void sent.push(message) },
  });
  handlers.push(handler);

  // Before anyone signs in, health must not report "missing" (so requireProjectId still renders the toolbar).
  const beforeHealth = await (await handler.fetch(new Request(`${SITE}/critiqs/critiqs/health?projectId=${BOOTSTRAP_ID}`))).json();
  expect(beforeHealth.project).toBeUndefined();

  // First reviewer signs in via email code and can immediately read the project and post a comment without a second init.
  const alice = await signIn(handler, sent, "alice@example.com", "Alice");
  const projectRes = await alice.api("project", { projectId: BOOTSTRAP_ID });
  expect(projectRes.status).toBe(200);
  expect(projectRes.body.value).toMatchObject({
    _id: BOOTSTRAP_ID,
    name: "Pilot App",
    isOwner: true,
    reviewAccess: "organization",
    organization: { name: "Alice's organization", role: "admin" },
  });
  const threadRes = await alice.api("createThread", {
    projectId: BOOTSTRAP_ID,
    anchor,
    body: "First comment right after single-pass init",
    tags: [],
    capture: { status: "failed", failureReason: "test" },
  });
  expect(threadRes.status).toBe(200);
  const threadId = threadRes.body.value as string;
  expect((await alice.api("threads", { projectId: BOOTSTRAP_ID })).body.value).toHaveLength(1);

  // A second uninvited reviewer is blocked by the safe organization-only default until invited by Alice.
  const bob = await signIn(handler, sent, "bob@example.com", "Bob");
  expect((await bob.api("project", { projectId: BOOTSTRAP_ID })).status).toBe(403);
  expect((await bob.api("createThread", { projectId: BOOTSTRAP_ID, anchor, body: "Blocked", tags: [], capture: { status: "failed", failureReason: "test" } })).status).toBe(403);

  // Once Alice invites Bob, Bob joins on sync and can reply.
  const orgId = projectRes.body.value.organization.id as string;
  expect((await alice.api("inviteMember", { organizationId: orgId, email: "bob@example.com", role: "member", projectId: BOOTSTRAP_ID })).status).toBe(200);
  await bob.api("sync");
  expect((await bob.api("reply", { threadId, body: "Looks good", revision: null })).status).toBe(200);
});

test("auto-bootstrap works with host-app identify sign-in and is idempotent across restarts, edits, and deletion", async () => {
  const database = new Database(":memory:");
  const first = await createCritiqsHandler({
    database: bunDriver(database),
    identify: asPerson,
    project: { id: BOOTSTRAP_ID, name: "Initial Name" },
  });
  handlers.push(first);

  const dana = personBrowser(first, "dana");
  const lee = personBrowser(first, "lee");
  // Even without calling /me first, Dana's very first API call claims ownership and comments immediately.
  const created = await dana.api("createThread", {
    projectId: BOOTSTRAP_ID,
    anchor,
    body: "Host-auth first comment",
    tags: [],
    capture: { status: "failed", failureReason: "test" },
  });
  expect(created.status).toBe(200);
  expect((await lee.api("project", { projectId: BOOTSTRAP_ID })).status).toBe(403);

  // Dana updates project settings (reviewUrl and reviewAccess).
  expect((await dana.api("setReviewUrl", { projectId: BOOTSTRAP_ID, reviewUrl: "https://staging.acme.test" })).status).toBe(200);
  expect((await dana.api("setReviewAccess", { projectId: BOOTSTRAP_ID, reviewAccess: "anyone" })).status).toBe(200);
  first.close();

  // Restart with different bootstrap config: never duplicates, never overwrites Dana's name/settings/access/owner.
  const restarted = await createCritiqsHandler({
    database: bunDriver(database),
    identify: asPerson,
    project: { id: BOOTSTRAP_ID, name: "Should Not Overwrite", reviewAccess: "organization", reviewUrl: "https://other.example" },
  });
  handlers.push(restarted);
  const projectCount = database.query<{ n: number }, []>("SELECT count(*) AS n FROM projects_with_access").get()!.n;
  expect(projectCount).toBe(1);
  const danaAfter = personBrowser(restarted, "dana");
  expect((await danaAfter.api("project", { projectId: BOOTSTRAP_ID })).body.value).toMatchObject({
    _id: BOOTSTRAP_ID,
    name: "Initial Name",
    reviewUrl: "https://staging.acme.test/",
    reviewAccess: "anyone",
    isOwner: true,
  });
  expect((await danaAfter.api("threads", { projectId: BOOTSTRAP_ID })).body.value).toHaveLength(1);

  // Soft-deleting and hard-purging the project prevents future restarts from resurrecting it.
  expect((await danaAfter.api("deleteProject", { projectId: BOOTSTRAP_ID })).status).toBe(200);
  await restarted.store.transaction((s) =>
    s.projects.patch(BOOTSTRAP_ID, { deletion: { deletedAt: Date.now() - 31 * 24 * 60 * 60_000, deletedBy: "u_actor", purgeAfter: Date.now() - 1000 } }),
  );
  await restarted.purgeExpiredProjects();
  expect(database.query<{ n: number }, []>("SELECT count(*) AS n FROM projects_with_access").get()!.n).toBe(0);
  restarted.close();
  const afterPurge = await createCritiqsHandler({
    database: bunDriver(database),
    identify: asPerson,
    project: { id: BOOTSTRAP_ID, name: "Should Not Resurrect" },
  });
  handlers.push(afterPurge);
  expect((await personBrowser(afterPurge, "lee").api("project", { projectId: BOOTSTRAP_ID })).status).toBe(404);
  expect(database.query<{ n: number }, []>("SELECT count(*) AS n FROM projects_with_access").get()!.n).toBe(0);
});

test("auto-bootstrap never resurrects a pre-existing project after it is deleted and hard-purged", async () => {
  const database = new Database(":memory:");
  // 1. Dana creates a project manually before `project:` bootstrap was ever configured.
  const manual = await createCritiqsHandler({ database: bunDriver(database), identify: asPerson });
  handlers.push(manual);
  const danaManual = personBrowser(manual, "dana");
  const manualId = (await danaManual.api("createProject", { name: "Pre-existing App" })).body.value as string;
  manual.close();

  // 2. Operator adopts `project: { id: manualId }`, then Dana deletes and purges the project.
  const adopted = await createCritiqsHandler({
    database: bunDriver(database),
    identify: asPerson,
    project: { id: manualId, name: "Pre-existing App" },
  });
  handlers.push(adopted);
  expect((await personBrowser(adopted, "dana").api("deleteProject", { projectId: manualId })).status).toBe(200);
  await adopted.store.transaction((s) =>
    s.projects.patch(manualId, { deletion: { deletedAt: Date.now() - 31 * 24 * 60 * 60_000, deletedBy: "u_actor", purgeAfter: Date.now() - 1000 } }),
  );
  await adopted.purgeExpiredProjects();
  expect(database.query<{ n: number }, []>("SELECT count(*) AS n FROM projects_with_access").get()!.n).toBe(0);
  adopted.close();

  // 3. Restarting with `project: { id: manualId }` must NOT recreate it or let a stranger claim it.
  const afterPurge = await createCritiqsHandler({
    database: bunDriver(database),
    identify: asPerson,
    project: { id: manualId, name: "Pre-existing App" },
  });
  handlers.push(afterPurge);
  expect((await personBrowser(afterPurge, "lee").api("project", { projectId: manualId })).status).toBe(404);
  expect(database.query<{ n: number }, []>("SELECT count(*) AS n FROM projects_with_access").get()!.n).toBe(0);
});

test("auto-bootstrap handles concurrent first-user claim and repeated restarts safely on SQLite", async () => {
  const dir = mkdtempSync(join(tmpdir(), "critiqs-bootstrap-"));
  const dbPath = join(dir, "critiqs.sqlite");
  try {
    // One SQLite handler serves concurrent startup requests safely; repeated restarts converge to one project.
    const handler = await createCritiqsHandler({ database: dbPath, identify: asPerson, project: { id: BOOTSTRAP_ID, name: "Concurrent App" } });
    handlers.push(handler);

    // Concurrent first-user requests race to claim: exactly one user wins ownership and the other gets 403.
    const [danaRes, leeRes, danaHealth] = await Promise.all([
      personBrowser(handler, "dana").api("project", { projectId: BOOTSTRAP_ID }),
      personBrowser(handler, "lee").api("project", { projectId: BOOTSTRAP_ID }),
      handler.fetch(new Request(`${SITE}/critiqs/critiqs/health?projectId=${BOOTSTRAP_ID}`, { headers: { "X-Test-Person": "dana" } })),
    ]);
    expect(danaHealth.status).toBe(200);
    expect([danaRes.status, leeRes.status].sort()).toEqual([200, 403]);
    const winner = danaRes.status === 200 ? danaRes : leeRes;
    expect(winner.body.value.isOwner).toBe(true);
    handler.close();

    // Restarting on the same SQLite file keeps exactly one project row and preserves the winner.
    const restarted = await createCritiqsHandler({ database: dbPath, identify: asPerson, project: { id: BOOTSTRAP_ID, name: "Concurrent App" } });
    handlers.push(restarted);
    const db = new Database(dbPath, { readonly: true });
    try {
      expect(db.query<{ n: number }, []>("SELECT count(*) AS n FROM projects_with_access").get()!.n).toBe(1);
    } finally {
      db.close();
    }
    restarted.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("auto-bootstrap validates project options before opening the store", async () => {
  await expect(createCritiqsHandler({ database: bunDriver(new Database(":memory:")), project: { id: "not-valid", name: "App" } })).rejects.toThrow("p_");
  await expect(createCritiqsHandler({ database: bunDriver(new Database(":memory:")), project: { id: BOOTSTRAP_ID, name: "   " } })).rejects.toThrow("non-empty");
  await expect(createCritiqsHandler({ database: bunDriver(new Database(":memory:")), project: { id: BOOTSTRAP_ID, name: "x".repeat(201) } })).rejects.toThrow("200");
  await expect(
    createCritiqsHandler({ database: bunDriver(new Database(":memory:")), project: { id: BOOTSTRAP_ID, name: "App", reviewAccess: "public" as never } }),
  ).rejects.toThrow("organization");
  await expect(
    createCritiqsHandler({ database: bunDriver(new Database(":memory:")), project: { id: BOOTSTRAP_ID, name: "App", reviewUrl: "ftp://bad" } }),
  ).rejects.toThrow("https://");
});

test("createThread validates and preserves optional anchor.trigger while staying compatible with anchors without it", async () => {
  const { handler, sent } = await server();
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const projectId = (await dana.api("createProject", { name: "Trigger app", reviewUrl: null })).body.value as string;
  const trigger = {
    target: {
      purposeId: null,
      recordKey: null,
      clues: { tagName: "button", role: null, label: "Quick filters", path: "main:1/button:1" },
    },
    surface: "popover" as const,
    safeAutoOpen: true,
  };
  const created = await dana.api("createThread", {
    projectId,
    anchor: { ...anchor, trigger },
    body: "Inside popover",
    tags: [],
    capture: { status: "failed", failureReason: "Blocked" },
  });
  expect(created.status).toBe(200);
  const threadId = created.body.value as string;
  const detail = (await dana.api("thread", { threadId })).body.value;
  expect(detail.anchor.trigger).toEqual(trigger);

  // Rejects invalid surface or missing safeAutoOpen.
  const badSurface = await dana.api("createThread", {
    projectId,
    anchor: { ...anchor, trigger: { ...trigger, surface: "toast" } },
    body: "Invalid",
    tags: [],
    capture: { status: "failed", failureReason: "Blocked" },
  });
  expect(badSurface.status).toBe(400);
  expect(badSurface.body.error?.code).toBe("invalid");

  const badFlag = await dana.api("createThread", {
    projectId,
    anchor: { ...anchor, trigger: { target: trigger.target } },
    body: "Invalid",
    tags: [],
    capture: { status: "failed", failureReason: "Blocked" },
  });
  expect(badFlag.status).toBe(400);
  expect(badFlag.body.error?.code).toBe("invalid");
});

test("publicUrl is always used for pre-request email links and webhook capture URLs, preserves proxy prefix, and resists forged Host headers", async () => {
  const database = new Database(":memory:");
  const sent: MailMessage[] = [];
  const handler = await createCritiqsHandler({
    database: bunDriver(database),
    publicUrl: "https://example.test/outside",
    basePath: "/critiqs",
    mailer: { send: async (message) => void sent.push(message) },
  });
  handlers.push(handler);

  // Seed users, project, capture, thread, and due mention delivery directly via store (BEFORE any HTTP request arrives).
  const dana = { tokenIdentifier: "https://auth.example|dana", name: "Dana", email: "dana@example.com", emailVerified: true, pictureUrl: null, profileVersion: null };
  const lee = { tokenIdentifier: "https://auth.example|lee", name: "Lee", email: "lee@example.com", emailVerified: true, pictureUrl: null, profileVersion: null };
  const { createProject, createThread, reply, requireUser } = await import("../src/operations.ts");
  const { pngFile } = await import("./images.ts");
  const png = pngFile();

  const projectId = await handler.store.transaction((s) => createProject(s, dana, { name: "Proxy App", reviewUrl: "https://example.test/outside/app", reviewAccess: "anyone" }));
  const leeUser = await handler.store.transaction((s) => requireUser(s, lee));
  const captureFileId = await handler.store.saveFile(png, "image/png");
  const threadId = await handler.store.transaction((s) =>
    createThread(s, lee, { projectId, anchor, body: "First comment", tags: [], capture: { status: "captured", fileId: captureFileId } }),
  );
  await handler.store.transaction((s) =>
    reply(s, dana, { threadId, body: "@Lee check this", revision: null, mentions: [{ userId: leeUser._id, label: "Lee" }] }),
  );
  await handler.store.transaction(async (s) => {
    for (const delivery of await s.deliveries.due(Date.now() + 120_000, 10)) await s.deliveries.patch(delivery._id, { dueAt: 0 });
  });

  // Deliver BEFORE any HTTP request has ever touched this handler.
  await handler.deliverMentionEmails();
  expect(sent).toHaveLength(1);
  // Preserves /outside proxy prefix and appends /critiqs exactly once.
  expect(sent[0]!.text).toContain("https://example.test/outside/critiqs/notifications/preferences?token=");
  expect(sent[0]!.text).not.toContain("/critiqs/critiqs");

  // Send a hostile first HTTP request with an attacker Host header, then send another mention email and verify it still uses publicUrl.
  await handler.fetch(new Request("https://attacker.evil/critiqs/critiqs/config"));
  await handler.store.transaction((s) =>
    reply(s, dana, { threadId, body: "@Lee second check after hostile host", revision: null, mentions: [{ userId: leeUser._id, label: "Lee" }] }),
  );
  await handler.store.transaction(async (s) => {
    for (const delivery of await s.deliveries.due(Date.now() + 120_000, 10)) await s.deliveries.patch(delivery._id, { dueAt: 0 });
  });
  await handler.deliverMentionEmails();
  expect(sent).toHaveLength(2);
  expect(sent[1]!.text).toContain("https://example.test/outside/critiqs/notifications/preferences?token=");
  expect(sent[1]!.text).not.toContain("attacker.evil");

  // Use identify-backed handler to test webhook capture URL through API cleanly with forged Host.
  const hookSent: string[] = [];
  const handlerWithHost = await createCritiqsHandler({
    database: bunDriver(new Database(":memory:")),
    publicUrl: "https://example.test/outside",
    basePath: "/critiqs",
    identify: () => ({ id: "dana", name: "Dana", email: "dana@example.com" }),
    webhookFetch: (async (_url: string, init?: RequestInit) => {
      hookSent.push(String(init?.body ?? ""));
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch,
  });
  handlers.push(handlerWithHost);
  const p2 = (
    await (
      await handlerWithHost.fetch(
        new Request("https://attacker.evil/critiqs/api/createProject", {
          method: "POST",
          headers: { "X-Critiqs-Request": "1", "Content-Type": "application/json", Origin: "https://attacker.evil" },
          body: JSON.stringify({ name: "Hook App" }),
        }),
      )
    ).json()
  ).value as string;
  const hookRes = await handlerWithHost.fetch(
    new Request("https://attacker.evil/critiqs/api/createWebhook", {
      method: "POST",
      headers: { "X-Critiqs-Request": "1", "Content-Type": "application/json", Origin: "https://attacker.evil" },
      body: JSON.stringify({
        projectId: p2,
        name: "Hook",
        url: "https://agent.example.test/hook",
        triggers: { commentCreated: true, replyCreated: false, mode: "all", tags: [], anyAgent: false, agentHandles: [] },
      }),
    }),
  );
  expect(hookRes.status).toBe(200);
  const file2 = await handlerWithHost.store.saveFile(png, "image/png");
  await handlerWithHost.fetch(
    new Request("https://attacker.evil/critiqs/api/createThread", {
      method: "POST",
      headers: { "X-Critiqs-Request": "1", "Content-Type": "application/json", Origin: "https://attacker.evil" },
      body: JSON.stringify({ projectId: p2, anchor, body: "With capture", tags: [], capture: { status: "captured", fileId: file2 } }),
    }),
  );
  await handlerWithHost.deliverWebhooks();
  expect(hookSent).toHaveLength(1);
  const payload = JSON.parse(hookSent[0]!);
  expect(payload.thread.screenshotUrl).toStartWith("https://example.test/outside/critiqs/capture?threadId=");
  expect(payload.thread.screenshotUrl).not.toContain("attacker.evil");
  expect(payload.thread.screenshotUrl).not.toContain("/critiqs/critiqs");
});

test("email without publicUrl logs a startup warning, and due emails wait instead of being skipped before the first request", async () => {
  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(" "));
  const sent: MailMessage[] = [];
  let handler!: CritiqsHandler;
  try {
    handler = await createCritiqsHandler({
      database: bunDriver(new Database(":memory:")),
      email: { resendApiKey: "re_test", from: "Critiqs <sign-in@example.com>" },
      mailer: { send: async (message) => void sent.push(message) },
    });
    handlers.push(handler);
  } finally {
    console.warn = origWarn;
  }
  expect(warnings.some((line) => line.includes("publicUrl"))).toBe(true);

  const dana = { tokenIdentifier: "https://auth.example|dana", name: "Dana", email: "dana@example.com", emailVerified: true, pictureUrl: null, profileVersion: null };
  const lee = { tokenIdentifier: "https://auth.example|lee", name: "Lee", email: "lee@example.com", emailVerified: true, pictureUrl: null, profileVersion: null };
  const { createProject, createThread, reply, requireUser } = await import("../src/operations.ts");
  const projectId = await handler.store.transaction((s) => createProject(s, dana, { name: "Fallback App", reviewAccess: "anyone" }));
  const leeUser = await handler.store.transaction((s) => requireUser(s, lee));
  const threadId = await handler.store.transaction((s) =>
    createThread(s, lee, { projectId, anchor, body: "Hi", tags: [], capture: { status: "failed", failureReason: "x" } }),
  );
  await handler.store.transaction((s) =>
    reply(s, dana, { threadId, body: "@Lee wait for origin", revision: null, mentions: [{ userId: leeUser._id, label: "Lee" }] }),
  );
  await handler.store.transaction(async (s) => {
    for (const delivery of await s.deliveries.due(Date.now() + 120_000, 10)) await s.deliveries.patch(delivery._id, { dueAt: 0 });
  });

  // Before any HTTP request arrives: returns before claiming, so delivery stays pending (NOT skipped).
  await handler.deliverMentionEmails();
  expect(sent).toHaveLength(0);
  const stillPending = await handler.store.transaction((s) => s.deliveries.due(Date.now(), 10));
  expect(stillPending).toHaveLength(1);
  expect(stillPending[0]!.status).toBe("pending");

  // Once a request arrives, fallback origin is learned and the next delivery succeeds with that origin.
  await handler.fetch(new Request(`${SITE}/critiqs/critiqs/config`));
  await handler.deliverMentionEmails();
  expect(sent).toHaveLength(1);
  expect(sent[0]!.text).toContain(`${SITE}/critiqs/notifications/preferences?token=`);
});

test("unparseable Origin headers return 403 without 500 or error logs", async () => {
  const { handler } = await server();
  const errors: unknown[] = [];
  const origError = console.error;
  console.error = (...args: unknown[]) => errors.push(args);
  try {
    for (const badOrigin of ["null", "", "not a url", "http://[invalid"]) {
      const res = await handler.fetch(
        new Request(`${SITE}/critiqs/api/myProjects`, {
          method: "POST",
          headers: { "X-Critiqs-Request": "1", "Content-Type": "application/json", Origin: badOrigin },
          body: "{}",
        }),
      );
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: { code: "forbidden", message: "Not allowed." } });
    }
  } finally {
    console.error = origError;
  }
  expect(errors).toEqual([]);
});

test("no-op sync, markRead, and markUnread skip bumping version while real changes still bump it", async () => {
  const { handler, sent } = await server();
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const lee = await signIn(handler, sent, "lee@example.com", "Lee");
  const version = async () => (await (await handler.fetch(new Request(`${SITE}/critiqs/changes`))).json()).version as number;

  // Initial sync for an already-synced user with no pending invites: no-op -> no bump.
  await dana.api("sync", {});
  const vAfterFirstSync = await version();
  await dana.api("sync", {});
  expect(await version()).toBe(vAfterFirstSync);

  // Real invite acceptance on sync DOES bump version.
  const projectId = (await dana.api("createProject", { name: "Hygiene App", reviewAccess: "anyone" })).body.value as string;
  const project = (await dana.api("project", { projectId })).body.value as { organization: { id: string } };
  await dana.api("inviteMember", { organizationId: project.organization.id, email: "lee@example.com", role: "member", projectId });
  const vBeforeInviteSync = await version();
  await lee.api("sync", {});
  expect(await version()).toBe(vBeforeInviteSync + 1);
  // Repeating lee's sync now has no pending invites -> no bump.
  const vAfterInviteSync = await version();
  await lee.api("sync", {});
  expect(await version()).toBe(vAfterInviteSync);

  // Thread read/unread transitions.
  const threadId = (await dana.api("createThread", { projectId, anchor, body: "First", tags: [], capture: { status: "failed", failureReason: "x" } })).body.value as string;
  const thread = (await lee.api("thread", { threadId })).body.value as { lastMessageAt: number };

  // Lee has never opened the thread: markUnread is a no-op -> no bump.
  const vBeforeUnreadNoop = await version();
  await lee.api("markUnread", { threadId });
  expect(await version()).toBe(vBeforeUnreadNoop);

  // Lee marks thread read -> real change -> bumps version.
  const vBeforeMarkRead = await version();
  await lee.api("markRead", { threadId, seenThrough: thread.lastMessageAt });
  expect(await version()).toBe(vBeforeMarkRead + 1);

  // Repeating markRead with same or older seenThrough -> no-op -> no bump.
  const vAfterMarkRead = await version();
  await lee.api("markRead", { threadId, seenThrough: thread.lastMessageAt });
  await lee.api("markRead", { threadId, seenThrough: thread.lastMessageAt - 100 });
  expect(await version()).toBe(vAfterMarkRead);

  // Lee marks thread unread -> real change -> bumps version.
  await lee.api("markUnread", { threadId });
  expect(await version()).toBe(vAfterMarkRead + 1);

  // Repeating markUnread when already manually unread -> no-op -> no bump.
  const vAfterMarkUnread = await version();
  await lee.api("markUnread", { threadId });
  expect(await version()).toBe(vAfterMarkUnread);

  // Marking read again clears manualUnread -> real change -> bumps version.
  await lee.api("markRead", { threadId, seenThrough: thread.lastMessageAt });
  expect(await version()).toBe(vAfterMarkUnread + 1);
});

test("only the answer to a change names the version it left, and a change whose version can't be read is still answered", async () => {
  const { handler, sent } = await server({ ai: { encryptionKey: "k".repeat(32) } });
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const version = async () => String((await (await handler.fetch(new Request(`${SITE}/critiqs/changes`))).json()).version);
  const call = async (name: string, args: Record<string, unknown>) => {
    const response = await dana.request(`/critiqs/api/${name}`, {
      method: "POST",
      headers: { "X-Critiqs-Request": "1", "Content-Type": "application/json", Origin: SITE },
      body: JSON.stringify(args),
    });
    return { status: response.status, named: response.headers.get("X-Critiqs-Version"), value: ((await response.json()) as { value?: any }).value };
  };
  /** Runs a change and returns its value, having checked that its answer names the version clients poll now. */
  const change = async (name: string, args: Record<string, unknown>) => {
    const answer = await call(name, args);
    expect([name, answer.status, answer.named]).toEqual([name, 200, await version()]);
    return answer.value;
  };
  const projectId = await change("createProject", { name: "Pilot", reviewUrl: "https://proto.example" });
  const { organization } = (await call("project", { projectId })).value;
  const threadId = await change("createThread", { projectId, anchor, body: "Look", tags: [], capture: { status: "failed", failureReason: "x" } });
  const messageId = await change("reply", { threadId, body: "Agreed", revision: null });
  await change("toggleReaction", { messageId, emoji: "👍" });
  await change("setStatus", { threadId, status: "resolved" });
  await change("markUnread", { threadId });
  await change("markRead", { threadId, seenThrough: Date.now() });
  await change("setNotificationSettings", { projectId, replyEmails: false });
  await change("inviteMember", { organizationId: organization.id, email: "lee@example.com", role: "member" });
  await change("inviteToProject", { projectId, email: "riley@example.com" });
  await change("savePersonalAiSettings", { enabled: false, mode: "own", provider: "openai", model: "gpt-test" });

  const before = await version();
  for (const [name, args] of Object.entries<Record<string, unknown>>({
    project: { projectId },
    threads: { projectId },
    thread: { threadId },
    tags: { projectId },
    sync: {},
    threadPageKey: { threadId },
    recordProjectOpened: { projectId },
    search: { projectId, question: "Look", scope: { status: "all", screen: null } },
    testAiConnection: { projectId },
    testPersonalAiConnection: {},
    listAiModels: { projectId },
    listPersonalAiModels: {},
    checkPrototypeAddress: { address: "http://127.0.0.1/" },
    // Refused, so it changed nothing.
    reply: { threadId: "t_00000000000000000000000000000000", body: "Nowhere", revision: null },
  })) {
    const answer = await call(name, args);
    // Answered, not refused before it ran: only the last one is refused.
    expect([name, answer.status, answer.named]).toEqual([name, name === "reply" ? 404 : 200, null]);
  }
  expect(await version()).toBe(before);
  expect((await dana.request("/critiqs/me")).headers.get("X-Critiqs-Version")).toBeNull();

  const reading = spyOn(handler.store, "readVersion").mockRejectedValueOnce(new Error("The connection was lost."));
  const unnamed = await call("reply", { threadId, body: "Saved all the same", revision: null });
  reading.mockRestore();
  expect([unnamed.status, unnamed.named]).toEqual([200, null]);
  expect((await call("thread", { threadId })).value.messages.map((message: { body: string }) => message.body)).toEqual(["Look", "Agreed", "Saved all the same"]);
});

test("copying a thread page's link moves the version only when it makes the thread's key", async () => {
  const database = new Database(":memory:");
  const { handler, sent } = await server({ database });
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const version = async () => (await (await handler.fetch(new Request(`${SITE}/critiqs/changes`))).json()).version as number;
  const projectId = (await dana.api("createProject", { name: "Pilot" })).body.value;
  const threadId = (await dana.api("createThread", { projectId, anchor, body: "Look", tags: [], capture: { status: "failed", failureReason: "x" } })).body.value;
  const before = await version();
  const key = (await dana.api("threadPageKey", { threadId })).body.value;
  expect((await dana.api("threadPageKey", { threadId })).body.value).toBe(key);
  expect(await version()).toBe(before);
  // A thread from before thread pages gets its key the first time.
  database.query("UPDATE threads SET page_key = NULL WHERE id = ?").run(threadId);
  const made = (await dana.api("threadPageKey", { threadId })).body.value;
  expect(made).not.toBe(key);
  expect(await version()).toBe(before + 1);
  expect((await dana.api("threadPageKey", { threadId })).body.value).toBe(made);
  expect(await version()).toBe(before + 1);
});

test("wholeThread aggregates reactions linearly across messages, preserving first-seen emoji order, counts, and mine flags", async () => {
  const { handler, sent } = await server();
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const lee = await signIn(handler, sent, "lee@example.com", "Lee");
  const projectId = (await dana.api("createProject", { name: "Reactions", reviewAccess: "anyone" })).body.value as string;
  const threadId = (await dana.api("createThread", { projectId, anchor, body: "M1", tags: [], capture: { status: "failed", failureReason: "x" } })).body.value as string;
  await lee.api("reply", { threadId, body: "M2", revision: null, mentions: [] });
  const initial = (await dana.api("thread", { threadId })).body.value as { messages: { _id: string }[] };
  const [m1, m2] = initial.messages.map((m) => m._id) as [string, string];

  await dana.api("toggleReaction", { messageId: m1, emoji: "❤️" });
  await lee.api("toggleReaction", { messageId: m1, emoji: "👍" });
  await lee.api("toggleReaction", { messageId: m1, emoji: "❤️" });
  await lee.api("toggleReaction", { messageId: m2, emoji: "🎉" });

  const asDana = (await dana.api("thread", { threadId })).body.value as { messages: { _id: string; reactions: { emoji: string; count: number; mine: boolean }[] }[] };
  expect(asDana.messages[0]!.reactions).toEqual([
    { emoji: "❤️", count: 2, mine: true },
    { emoji: "👍", count: 1, mine: false },
  ]);
  expect(asDana.messages[1]!.reactions).toEqual([{ emoji: "🎉", count: 1, mine: false }]);

  const asLee = (await lee.api("thread", { threadId })).body.value as { messages: { _id: string; reactions: { emoji: string; count: number; mine: boolean }[] }[] };
  expect(asLee.messages[0]!.reactions).toEqual([
    { emoji: "❤️", count: 2, mine: true },
    { emoji: "👍", count: 1, mine: true },
  ]);
  expect(asLee.messages[1]!.reactions).toEqual([{ emoji: "🎉", count: 1, mine: true }]);
});

test("deliverMentionEmails persists each delivery outcome promptly as it finishes rather than waiting for the whole batch", async () => {
  const database = new Database(":memory:");
  let sentCount = 0;
  let statusOfFirstDuringSecond: string | null = null;
  let firstDeliveryId = "";
  const mailer: Mailer = {
    send: async () => {
      sentCount++;
      if (sentCount === 2) {
        statusOfFirstDuringSecond = database.query<{ status: string }, [string]>("SELECT status FROM deliveries WHERE id = ?").get(firstDeliveryId)?.status ?? null;
        throw new Error("unexpected crash on second delivery");
      }
    },
  };
  const { handler } = await server({ database, publicUrl: "https://app.example.com", mailer });
  const dana = { tokenIdentifier: "https://auth.example|dana", name: "Dana", email: "dana@example.com", emailVerified: true, pictureUrl: null, profileVersion: null };
  const lee = { tokenIdentifier: "https://auth.example|lee", name: "Lee", email: "lee@example.com", emailVerified: true, pictureUrl: null, profileVersion: null };
  const sam = { tokenIdentifier: "https://auth.example|sam", name: "Sam", email: "sam@example.com", emailVerified: true, pictureUrl: null, profileVersion: null };
  const { createProject, createThread, reply, requireUser } = await import("../src/operations.ts");
  const projectId = await handler.store.transaction((s) => createProject(s, dana, { name: "Prompt Persist", reviewAccess: "anyone" }));
  const leeUser = await handler.store.transaction((s) => requireUser(s, lee));
  const samUser = await handler.store.transaction((s) => requireUser(s, sam));
  const threadId = await handler.store.transaction((s) =>
    createThread(s, lee, { projectId, anchor, body: "Lee starts", tags: [], capture: { status: "failed", failureReason: "x" } }),
  );
  await handler.store.transaction((s) =>
    createThread(s, sam, { projectId, anchor, body: "Sam comments", tags: [], capture: { status: "failed", failureReason: "x" } }),
  );
  await handler.store.transaction((s) =>
    reply(s, dana, {
      threadId,
      body: "@Lee @Sam please review",
      revision: null,
      mentions: [
        { userId: leeUser._id, label: "Lee" },
        { userId: samUser._id, label: "Sam" },
      ],
    }),
  );
  await handler.store.transaction(async (s) => {
    const due = await s.deliveries.due(Date.now() + 120_000, 10);
    firstDeliveryId = due[0]!._id;
    for (const delivery of due) await s.deliveries.patch(delivery._id, { dueAt: 0 });
  });

  const origError = console.error;
  console.error = () => {};
  try {
    await handler.deliverMentionEmails();
  } finally {
    console.error = origError;
  }
  expect(sentCount).toBe(2);
  // First delivery was already persisted as `sent` BEFORE the second delivery even finished/crashed.
  expect(statusOfFirstDuringSecond as string | null).toBe("sent");
});

test("HTTP server periodic tick prunes expired sign_in_counters and sweeps >24h orphan files", async () => {
  const database = new Database(":memory:");
  const { handler } = await server({ database, publicUrl: "https://app.example.com" });
  const { pngFile } = await import("./images.ts");
  const orphanId = await handler.store.saveFile(pngFile(), "image/png");
  const staleAt = Date.now() - 25 * 60 * 60_000;
  database.query("UPDATE files SET created_at = ? WHERE id = ?").run(staleAt, orphanId);
  await handler.store.withServer(async (records) => {
    await records.counters.put("email:expired@example.com", { count: 1, expiresAt: Date.now() - 1000 });
    await records.counters.put("email:live@example.com", { count: 1, expiresAt: Date.now() + 60_000 });
  });

  // Trigger tick() via deliverMentionEmails() and allow the queued maintenance step to finish.
  await handler.deliverMentionEmails();
  await handler.store.transaction(async () => undefined);

  expect(await handler.store.readFile(orphanId)).toBeNull();
  expect(await handler.store.withServer((records) => records.counters.get("email:expired@example.com"))).toBeNull();
  expect(await handler.store.withServer((records) => records.counters.get("email:live@example.com"))).not.toBeNull();
});

test("loadExport against the HTTP exportPage route still enforces the 200-thread limit", async () => {
  const { handler, sent } = await server();
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const projectId = (await dana.api("createProject", { name: "Pilot", reviewUrl: SITE })).body.value;
  const threadIds = Array.from({ length: 201 }, (_, i) => `thread-${i}`);
  let calls = 0;

  await expect(
    loadExport(
      async (args) => {
        calls++;
        const response = await dana.api("exportPage", args);
        if (response.body.error) throw new Error(response.body.error.message);
        return response.body.value;
      },
      projectId,
      threadIds,
      () => false,
    ),
  ).rejects.toThrow("Export up to 200 threads at a time.");
  expect(calls).toBeLessThanOrEqual(4);
});

test("self-hosted HTTP API exposes project-level access, member scope switching, and project-scoped invitations with email delivery", async () => {
  const { handler, sent } = await server();
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const lee = await signIn(handler, sent, "lee@example.com", "Lee");
  const leeId = (await (await lee.request("/critiqs/me")).json()).reviewer.id as string;

  const projectA = (await dana.api("createProject", { name: "Alpha", reviewUrl: "https://alpha.example", reviewAccess: "invited" })).body.value as string;
  const orgId = (await dana.api("project", { projectId: projectA })).body.value.organization.id as string;
  const projectB = (await dana.api("createProject", { name: "Beta", organizationId: orgId, reviewAccess: "organization" })).body.value as string;

  // Extended inviteMember with projectScope: "specific" and projectIds.
  const orgInvite = await dana.api("inviteMember", {
    organizationId: orgId,
    email: "lee@example.com",
    role: "member",
    projectScope: "specific",
    projectIds: [projectA],
  });
  expect(orgInvite.status).toBe(200);
  expect(orgInvite.body.value).toEqual({ status: "invited", email: "sent" });

  // Lee syncs -> joins org as specific member with explicit access to Alpha only.
  expect((await lee.api("sync", {})).status).toBe(200);
  expect((await lee.api("project", { projectId: projectA })).status).toBe(200);
  expect((await lee.api("project", { projectId: projectB })).status).toBe(403);

  // Admin inspects memberProjects & projectAccess.
  const memberView = await dana.api("memberProjects", { organizationId: orgId, userId: leeId });
  expect(memberView.status).toBe(200);
  expect(memberView.body.value).toMatchObject({
    userId: leeId,
    role: "member",
    projectScope: "specific",
    projects: [
      { projectId: projectA, hasAccess: true, explicit: true, reason: "invited" },
      { projectId: projectB, hasAccess: false, explicit: false, reason: "none" },
    ],
  });

  // Admin invites external email directly to Alpha -> sends project-specific invite email.
  const sentBefore = sent.length;
  const projInvite = await dana.api("inviteToProject", { projectId: projectA, email: "riley@example.com" });
  expect(projInvite.status).toBe(200);
  expect(projInvite.body.value).toEqual({ status: "invited", email: "sent" });
  const inviteMail = sent.slice(sentBefore).find((m) => m.to === "riley@example.com");
  expect(inviteMail?.subject).toContain("Alpha");
  expect(inviteMail?.text).not.toContain("Beta");

  // Pending project invite shows in projectAccess and can be withdrawn.
  const accessBefore = (await dana.api("projectAccess", { projectId: projectA })).body.value;
  expect(accessBefore.pendingInvites).toHaveLength(1);
  expect((await dana.api("withdrawProjectInvite", { inviteId: accessBefore.pendingInvites[0]._id })).status).toBe(200);
  expect((await dana.api("resendProjectInvite", { inviteId: accessBefore.pendingInvites[0]._id })).status).toBe(404);
  expect((await dana.api("projectAccess", { projectId: projectA })).body.value.pendingInvites).toEqual([]);

  // Admin adds/removes Lee on Beta and switches member project scope.
  expect((await dana.api("addProjectMember", { projectId: projectB, userId: leeId })).body.value).toEqual({ status: "added" });
  expect((await lee.api("project", { projectId: projectB })).status).toBe(200);
  expect((await dana.api("removeProjectMember", { projectId: projectB, userId: leeId })).body.value).toEqual({ status: "removed" });
  expect((await lee.api("project", { projectId: projectB })).status).toBe(403);

  expect((await dana.api("setMemberProjectScope", { organizationId: orgId, userId: leeId, projectScope: "all" })).status).toBe(200);
  expect((await lee.api("project", { projectId: projectB })).status).toBe(200);
});

test("HTTP organization email links an invite-only project only for a recipient with access", async () => {
  const { handler, sent } = await server();
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const reviewUrl = "https://private.example/review";
  const projectId = (await dana.api("createProject", { name: "Vault", reviewUrl, reviewAccess: "invited" })).body.value;
  const organizationId = (await dana.api("project", { projectId })).body.value.organization.id;
  for (const allowed of [true, false]) {
    const response = await dana.api("inviteMember", {
      organizationId, email: allowed ? "lee@example.com" : "riley@example.com", role: "member", projectId,
      ...(allowed ? { projectScope: "specific", projectIds: [projectId] } : { projectScope: "all" }),
    });
    expect(response.body.value).toEqual({ status: "invited", email: "sent" });
    const { text, html } = sent.at(-1)!;
    expect([text.includes(reviewUrl), html!.includes(reviewUrl)]).toEqual([allowed, allowed]);
  }
});

test("HTTP applies the invitation limit to distinct project IDs", async () => {
  const { handler, sent } = await server();
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const projectId = (await dana.api("createProject", { name: "Vault", reviewAccess: "invited" })).body.value;
  const organizationId = (await dana.api("project", { projectId })).body.value.organization.id;
  const invite = (projectIds: unknown[]) => dana.api("inviteMember", {
    organizationId, email: "lee@example.com", role: "member", projectScope: "specific", projectIds,
  });
  expect((await invite([1])).status).toBe(400);
  expect((await invite(Array(101).fill(projectId))).status).toBe(200);
  expect((await invite(Array.from({ length: 101 }, (_, i) => String(i)))).body.error?.message).toContain("at most 100 projects");
  expect((await dana.api("projectAccess", { projectId })).body.value.pendingInvites).toHaveLength(1);
});

test("HTTP resend renews only unused project invitations and sends within the inbox limit", async () => {
  const database = new Database(":memory:");
  const { handler, sent } = await server({ database });
  const dana = await signIn(handler, sent, "dana@example.com", "Dana");
  const lee = await signIn(handler, sent, "lee@example.com", "Lee");
  const projectId = (await dana.api("createProject", { name: "Vault", reviewAccess: "invited" })).body.value;
  const pending = async () => (await dana.api("projectAccess", { projectId })).body.value.pendingInvites;
  const email = "lee@example.com";
  sent.length = 0;
  await dana.api("inviteToProject", { projectId, email });
  const [invite] = await pending();
  expect(invite.expiresAt - invite.createdAt).toBe(604800000);
  database.run("UPDATE project_invites_with_expiry SET expires_at = ? WHERE id = ?", [Date.now(), invite._id]);
  await lee.api("sync", {});
  expect((await lee.api("project", { projectId })).status).toBe(403);
  const args = { inviteId: invite._id };
  expect((await lee.api("resendProjectInvite", args)).status).toBe(404);
  expect((await dana.api("resendProjectInvite", { inviteId: 1 })).status).toBe(400);
  expect(sent).toHaveLength(1);
  const before = Date.now();
  for (let i = 0; i < 5; i++) {
    const response = await dana.api("resendProjectInvite", args);
    expect(response.body.value).toEqual({ status: "invited", email: i === 4 ? "not-sent" : "sent" });
  }
  expect(sent).toHaveLength(5);
  expect(new Set(sent.map((m) => m.idempotencyKey)).size).toBe(5);
  expect(sent.at(-1)).toMatchObject({ to: email, subject: expect.stringContaining("Vault") });
  const [renewed] = await pending();
  expect(renewed.createdAt).toBe(invite.createdAt);
  expect(renewed.expiresAt).toBeGreaterThanOrEqual(before + 604800000);
  await lee.api("sync", {});
  expect((await lee.api("project", { projectId })).status).toBe(200);
  expect((await dana.api("resendProjectInvite", args)).status).toBe(404);
  expect(await pending()).toEqual([]);
});

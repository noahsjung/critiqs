import { expect, test } from "bun:test";
import type { OrganizationSummary, ProjectSite } from "@critiqs/core";
import type { ReviewLinkSummary } from "../src/backend.ts";
import {
  matchingProjects,
  openableSites,
  ownPage,
  requestKeys,
  type PasteContext,
  type PasteProject,
  type PasteState,
  PASTE_IDLE,
  parseReviewTarget,
  pasteReducer,
  type ReviewLinkAccess,
  reviewPageSites,
  reviewUrlFor,
  rowReview,
  siteReviewUrl,
} from "../src/workspace.ts";

// The workspace page's domain without the page: what a pasted link is, which
// projects it belongs to, which review link opens it, and the paste flow.

const kindOf = (text: string) => parseReviewTarget(text)?.kind ?? null;

test("a pasted link is live, local, or insecure, and a bare host gets https://", () => {
  expect(parseReviewTarget("acme.vercel.app/pricing")?.url.href).toBe("https://acme.vercel.app/pricing");
  expect(kindOf("acme.vercel.app/pricing")).toBe("live");
  expect(kindOf("https://acme.com/")).toBe("live");
  expect(kindOf("https://acme.com:443/")).toBe("live");
  expect(kindOf("localhost:3000")).toBe("local");
  expect(kindOf("http://localhost:5173/app")).toBe("local");
  expect(kindOf("192.168.1.20:8080")).toBe("local");
  expect(kindOf("https://my-mac.tail1234.ts.net/")).toBe("local");
  expect(kindOf("intranet/page")).toBe("local");
  expect(kindOf("http://acme.com/")).toBe("insecure");
  expect(kindOf("https://acme.com:8443/")).toBe("insecure");
  for (const junk of ["", "   ", "not a link", "ftp://acme.com/", "https://user:pw@acme.com/", "javascript:alert(1)"]) expect(parseReviewTarget(junk)).toBeNull();
});

const project = (id: string, reviewUrl: string | null, isOwner = true): PasteProject => ({ _id: id, name: id, reviewUrl, isOwner });

test("matching projects: same origin, then the backend's lookup, each once, in the workspace's order", () => {
  const url = new URL("https://acme.com/pricing");
  const projects = [project("a", "https://other.com/"), project("b", "https://acme.com/home"), project("c", null), project("d", "https://acme.com/")];
  expect(matchingProjects(url, projects, { status: "none" }).map((p) => p._id)).toEqual(["b", "d"]);
  // The lookup finds c by its address list, and e, which the workspace doesn't list.
  expect(matchingProjects(url, projects, { status: "choose", projects: [{ ...project("e", null), tags: [], createdAt: 0 }, { ...project("c", null), tags: [], createdAt: 0 }, { ...project("d", null), tags: [], createdAt: 0 }] }).map((p) => p._id)).toEqual([
    "b",
    "c",
    "d",
    "e",
  ]);
  expect(matchingProjects(url, projects, { status: "found", project: { ...project("a", null), tags: [], createdAt: 0 } }).map((p) => p._id)).toEqual(["a", "b", "d"]);
  // Another scheme or port is another origin.
  expect(matchingProjects(new URL("http://acme.com/"), projects, { status: "none" })).toEqual([]);
});

function link(overrides: Partial<ReviewLinkSummary>): ReviewLinkSummary {
  return {
    linkId: "l1",
    kind: "site",
    origin: "https://acme.com",
    startPath: "/",
    assetOrigins: [],
    status: "active",
    paused: false,
    createdAt: 1,
    createdByName: "Sam",
    usageToday: { requests: 0, bytes: 0 },
    build: null,
    ...overrides,
  } as ReviewLinkSummary;
}

function links(list: ReviewLinkSummary[]) {
  const calls: string[] = [];
  const access: ReviewLinkAccess = {
    listReviewLinks: async (projectId) => {
      calls.push(`list ${projectId}`);
      return list;
    },
    copyReviewLink: async (linkId) => {
      calls.push(`copy ${linkId}`);
      return `https://critiqs.app/r/key-of-${linkId}`;
    },
    createReviewLink: async (projectId, address, requestKey) => {
      calls.push(`create ${projectId} ${address} ${requestKey}`);
      return { linkId: "new" as never, key: "newkey", url: "https://critiqs.app/r/newkey", status: "checking" as const };
    },
  };
  return { calls, access };
}

test("an active link for the origin is reused, opening at the pasted path", async () => {
  const { calls, access } = links([link({ linkId: "old", createdAt: 1 }), link({ linkId: "newest", createdAt: 5, startPath: "/home" }), link({ linkId: "x", origin: "https://other.com", createdAt: 9 })]);
  expect(await reviewUrlFor(access, "p1", new URL("https://acme.com/pricing"), "rk")).toBe("https://critiqs.app/r/key-of-newest#/pricing");
  expect(calls).toEqual(["list p1", "copy newest"]);
});

test("a reused link that starts at the pasted path opens without one", async () => {
  const { access } = links([link({ linkId: "l1", startPath: "/pricing?plan=pro", status: "checking" })]);
  expect(await reviewUrlFor(access, "p1", new URL("https://acme.com/pricing?plan=pro"), "rk")).toBe("https://critiqs.app/r/key-of-l1");
});

test("a reused link opens a different query through a new link for the exact address, never by dropping the query", async () => {
  const { calls, access } = links([link({ linkId: "l1", startPath: "/report?view=summary" })]);
  expect(await reviewUrlFor(access, "p1", new URL("https://acme.com/report?view=detail"), "rk")).toBe("https://critiqs.app/r/newkey");
  expect(calls).toEqual(["list p1", "create p1 https://acme.com/report?view=detail rk"]);
});

test("a preview of the website still knows review links from the website the backend names", () => {
  const key = "a".repeat(26);
  expect(ownPage(new URL(`https://critiqs.app/r/${key}`), ["https://preview-123.vercel.app", "https://critiqs.app"])).toEqual({ kind: "review", href: `https://critiqs.app/r/${key}` });
});

test("an older link that starts at exactly the pasted address wins over a newer one, so no link is made", async () => {
  const { calls, access } = links([link({ linkId: "exact", startPath: "/report?view=detail", createdAt: 1 }), link({ linkId: "newer", startPath: "/", createdAt: 9 })]);
  expect(await reviewUrlFor(access, "p1", new URL("https://acme.com/report?view=detail"), "rk")).toBe("https://critiqs.app/r/key-of-exact");
  expect(calls).toEqual(["list p1", "copy exact"]);
});

test("a link paused at its daily limit is never reused, even when it starts at exactly the pasted address", async () => {
  const { calls, access } = links([link({ linkId: "paused", startPath: "/report", paused: true, createdAt: 1 }), link({ linkId: "usable", startPath: "/", createdAt: 9 })]);
  expect(await reviewUrlFor(access, "p1", new URL("https://acme.com/report"), "rk")).toBe("https://critiqs.app/r/key-of-usable#/report");
  expect(calls).toEqual(["list p1", "copy usable"]);
});

test("an address the backend says to ask about asks even with one match, offering a new project", () => {
  const local = { step: "finding", target: parseReviewTarget("localhost:3000")! } as const;
  const one = [project("p1", "http://localhost:3000/")];
  expect(pasteReducer(local, { type: "matched", matches: one, ask: true }, live)).toEqual({ step: "choose", target: local.target, matches: one });
});

test("a link on Critiqs's own website: a review page opens as it is; any other page is no prototype", () => {
  const site = "https://critiqs.app";
  expect(ownPage(new URL(`${site}/r/${"a".repeat(26)}#/pricing`), [site])).toEqual({ kind: "review", href: `${site}/r/${"a".repeat(26)}#/pricing` });
  expect(ownPage(new URL(`${site}/workspace`), [site])).toEqual({ kind: "website" });
  expect(ownPage(new URL(`${site}/r/not-a-key`), [site])).toEqual({ kind: "website" });
  expect(ownPage(new URL("https://acme.com/r/" + "a".repeat(26)), [site])).toBeNull();
});

test("with no usable link for the origin, a new one is made for the pasted address", async () => {
  for (const list of [[], [link({ status: "blocked" })], [link({ origin: "https://other.com" })], [link({ kind: "share" })]]) {
    const { calls, access } = links(list);
    expect(await reviewUrlFor(access, "p1", new URL("https://acme.com/pricing"), "rk")).toBe("https://critiqs.app/r/newkey");
    expect(calls).toEqual(["list p1", "create p1 https://acme.com/pricing rk"]);
  }
});

const org = (id: string, home = false): OrganizationSummary => ({ id, name: id.toUpperCase(), role: "admin", home }) as OrganizationSummary;
const live: PasteContext = { organizations: [org("o1", true)], liveLinks: true };
const target = parseReviewTarget("https://acme.com/")!;
const finding: PasteState = { step: "finding", target };

test("the paste flow: an invalid link says so; a valid one is looked up", () => {
  expect(pasteReducer(PASTE_IDLE, { type: "submit", target: null, error: "Bad" }, live)).toEqual({ step: "idle", error: "Bad" });
  expect(pasteReducer(PASTE_IDLE, { type: "submit", target, error: "Bad" }, live)).toEqual(finding);
  // One request at a time.
  expect(pasteReducer(finding, { type: "submit", target: null, error: "Bad" }, live)).toBe(finding);
});

test("no match creates in the only organization, or asks which of several, defaulting to home", () => {
  expect(pasteReducer(finding, { type: "matched", matches: [], ask: false }, live)).toEqual({ step: "creating", target, organizationId: "o1" });
  const two = { organizations: [org("o1"), org("o2", true)], liveLinks: true };
  const asked = pasteReducer(finding, { type: "matched", matches: [], ask: false }, two);
  expect(asked).toEqual({ step: "organization", target, organizationId: "o2" });
  const changed = pasteReducer(asked, { type: "organization", organizationId: "o1" }, two);
  expect(pasteReducer(changed, { type: "create" }, two)).toEqual({ step: "creating", target, organizationId: "o1" });
});

test("one match opens it for an owner; anyone else, or an address a link can't take, is sent elsewhere", () => {
  const owned = project("p1", "https://acme.com/");
  expect(pasteReducer(finding, { type: "matched", matches: [owned], ask: false }, live)).toEqual({ step: "opening", target, project: owned });
  const member = project("p2", "https://acme.com/", false);
  expect(pasteReducer(finding, { type: "matched", matches: [member], ask: false }, live)).toMatchObject({ step: "elsewhere", reason: "not-owner" });
  expect(pasteReducer(finding, { type: "matched", matches: [owned], ask: false }, { ...live, liveLinks: false })).toMatchObject({ step: "elsewhere", reason: "no-live" });
  const local = { step: "finding", target: parseReviewTarget("localhost:3000")! } as const;
  expect(pasteReducer(local, { type: "matched", matches: [owned], ask: false }, live)).toMatchObject({ step: "elsewhere", reason: "local", project: owned });
});

test("several matches ask which; New project goes on to create", () => {
  const matches = [project("p1", null), project("p2", null)];
  const choosing = pasteReducer(finding, { type: "matched", matches, ask: false }, live);
  expect(choosing).toEqual({ step: "choose", target, matches });
  expect(pasteReducer(choosing, { type: "pick", project: matches[1]! }, live)).toEqual({ step: "opening", target, project: matches[1]! });
  expect(pasteReducer(choosing, { type: "new" }, live)).toEqual({ step: "creating", target, organizationId: "o1" });
});

test("a created project opens; a failure goes back with its message", () => {
  const creating: PasteState = { step: "creating", target, organizationId: "o1" };
  const made = project("new", "https://acme.com/");
  expect(pasteReducer(creating, { type: "created", project: made }, live)).toEqual({ step: "opening", target, project: made });
  expect(pasteReducer(creating, { type: "failed", error: "Limit reached" }, live)).toEqual({ step: "idle", error: "Limit reached" });
});

test("request keys: a retry reuses its key; a success drops only its own key, never a newer one", async () => {
  let made = 0;
  const run = requestKeys(() => `k${++made}`);
  const fail = (key: string) => Promise.reject(new Error(`lost ${key}`));
  // A failure keeps the key for the retry.
  await expect(run("create", fail)).rejects.toThrow("lost k1");
  expect(await run("create", async (key) => key)).toBe("k1");
  // After a success the next request gets a new key.
  expect(await run("create", async (key) => key)).toBe("k2");
  // Two requests share k3; the first succeeds, so the next one gets k4; the older one finishing late leaves k4 alone.
  const late = Promise.withResolvers<string>();
  const older = run("create", () => late.promise);
  expect(await run("create", async (key) => key)).toBe("k3");
  await expect(run("create", fail)).rejects.toThrow("lost k4");
  late.resolve("done");
  await older;
  expect(await run("create", async (key) => key)).toBe("k4");
});

const site = (origin: string, overrides: Partial<ProjectSite> = {}): ProjectSite => ({ origin, name: null, primary: false, linked: false, ...overrides });
const SITES = [site("https://acme.com", { name: "Production", primary: true, linked: true }), site("https://qa.acme.com", { name: "QA" }), site("https://admin.acme.com", { linked: true })];
/** A row's Open review as people read it: what the button opens, then each site in the menu. */
const readRow = (review: ReturnType<typeof rowReview>) => [review.button?.href ?? null, ...review.menu.map((choice) => `${choice.name}${choice.primary ? " (default)" : ""} ${choice.url.href}`)];

test("sites a person can open: every site for owners, only those with a link served to them for anyone else", () => {
  expect(openableSites(SITES, { _id: "p1", isOwner: true }).map((choice) => choice.origin)).toEqual(["https://acme.com", "https://qa.acme.com", "https://admin.acme.com"]);
  expect(openableSites(SITES, { _id: "p1", isOwner: false }).map((choice) => choice.origin)).toEqual(["https://acme.com", "https://admin.acme.com"]);
  expect(openableSites(null, { _id: "p1", isOwner: true })).toEqual([]);
});

test("a row's Open review: the button opens the primary site, else the first left; the menu lists each site at its path, primary first", () => {
  const owner = project("p1", "https://acme.com/app?tab=1");
  expect(readRow(rowReview(owner, SITES))).toEqual([
    "https://acme.com/app?tab=1",
    "Production (default) https://acme.com/app?tab=1",
    "QA https://qa.acme.com/app",
    "admin.acme.com https://admin.acme.com/app",
  ]);
  // No sites known, or only the one the button opens: the button alone, as before sites.
  expect(readRow(rowReview(owner, null))).toEqual(["https://acme.com/app?tab=1"]);
  expect(readRow(rowReview(owner, [SITES[0]!]))).toEqual(["https://acme.com/app?tab=1"]);
  // Owners who hid the review address's site: the button opens the first site left, as Hide from Open review says.
  expect(readRow(rowReview(owner, [SITES[1]!, SITES[2]!]))).toEqual(["https://qa.acme.com/app", "QA https://qa.acme.com/app", "admin.acme.com https://admin.acme.com/app"]);
  expect(readRow(rowReview(owner, [SITES[1]!]))).toEqual(["https://qa.acme.com/app"]);
  // A project with no address yet, or a local one, still opens its sites: the primary first, each at the address's path.
  expect(readRow(rowReview(project("p2", null), SITES))).toEqual([
    "https://acme.com/",
    "Production (default) https://acme.com/",
    "QA https://qa.acme.com/",
    "admin.acme.com https://admin.acme.com/",
  ]);
  expect(readRow(rowReview(project("p3", "http://localhost:3000/app"), [SITES[1]!]))).toEqual(["https://qa.acme.com/app"]);
  // With no site to open, the button opens the review address, which says why it can't open here.
  expect(readRow(rowReview(project("p3", "http://localhost:3000/app"), []))).toEqual(["http://localhost:3000/app"]);
});

test("a member's row opens the first site a link is served to them on, with the others they can open in the menu", () => {
  const member = project("p1", "https://acme.com/", false);
  expect(readRow(rowReview(member, SITES))).toEqual(["https://acme.com/", "Production (default) https://acme.com/", "admin.acme.com https://admin.acme.com/"]);
  expect(readRow(rowReview(member, [SITES[1]!, SITES[2]!]))).toEqual(["https://admin.acme.com/"]);
  // No sites, or none served to them: no button, as before sites.
  expect(readRow(rowReview(member, null))).toEqual([null]);
  expect(readRow(rowReview(member, [SITES[1]!]))).toEqual([null]);
});

test("the review page offers the sites the person can open at the path shown, with the current one first when the list leaves it out", () => {
  const owner = { _id: "p1", isOwner: true };
  const names = (choices: ReturnType<typeof reviewPageSites>) => choices.map((choice) => `${choice.name} ${choice.url.href}`);
  expect(names(reviewPageSites(SITES, owner, "https://qa.acme.com", "/pricing"))).toEqual(["Production https://acme.com/pricing", "QA https://qa.acme.com/pricing", "admin.acme.com https://admin.acme.com/pricing"]);
  expect(names(reviewPageSites([SITES[1]!], owner, "https://acme.com", "/"))).toEqual(["acme.com https://acme.com/", "QA https://qa.acme.com/"]);
  // Nothing to switch to: one choice.
  expect(reviewPageSites(null, owner, "https://acme.com", "/")).toHaveLength(1);
  expect(reviewPageSites([SITES[1]!], { _id: "p1", isOwner: false }, "https://acme.com", "/")).toHaveLength(1);
});

test("opening a site: owners get its link or a new one; anyone else only the link served to them, never making one", async () => {
  const { calls, access } = links([link({ linkId: "qa", origin: "https://qa.acme.com", startPath: "/" })]);
  const served: string[] = [];
  const backend = { ...access, siteReviewLink: async (projectId: string, origin: string, path: string) => (served.push(`${projectId} ${origin} ${path}`), origin === "https://qa.acme.com" ? "https://critiqs.app/r/served#/pricing" : null) };
  expect(await siteReviewUrl(backend, { _id: "p1", isOwner: true }, new URL("https://qa.acme.com/pricing"), "rk")).toBe("https://critiqs.app/r/key-of-qa#/pricing");
  expect(await siteReviewUrl(backend, { _id: "p1", isOwner: true }, new URL("https://admin.acme.com/"), "rk")).toBe("https://critiqs.app/r/newkey");
  expect(calls).toEqual(["list p1", "copy qa", "list p1", "create p1 https://admin.acme.com/ rk"]);
  expect(served).toEqual([]);

  calls.length = 0;
  expect(await siteReviewUrl(backend, { _id: "p1", isOwner: false }, new URL("https://qa.acme.com/pricing"), "rk")).toBe("https://critiqs.app/r/served#/pricing");
  expect(await siteReviewUrl(backend, { _id: "p1", isOwner: false }, new URL("https://admin.acme.com/"), "rk")).toBeNull();
  expect(served).toEqual(["p1 https://qa.acme.com /pricing", "p1 https://admin.acme.com /"]);
  expect(calls).toEqual([]);
});

test("a site opens at the review address's path even when that path starts with //, never on another host", () => {
  const owner = project("p1", "http://localhost:3000//settings");
  expect(readRow(rowReview(owner, [site("https://qa.example.com", { name: "QA" })]))).toEqual(["https://qa.example.com//settings"]);
  expect(reviewPageSites([site("https://qa.example.com")], { _id: "p1", isOwner: true }, "https://acme.com", "//evil.example/x").map((choice) => choice.url.href)).toEqual([
    "https://acme.com//evil.example/x",
    "https://qa.example.com//evil.example/x",
  ]);
});

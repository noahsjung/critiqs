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
  rowSites,
  siteAddress,
  siteReviewUrl,
} from "../src/workspace.ts";

// The workspace page's domain without the page: what a pasted link is, which
// projects it belongs to, where a project's sites open live, the Add flow,
// and the review links the review page still opens.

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

test("a pasted link matches a review address by exact origin: whether another form is the same site is the server's to say", () => {
  const projects = [project("www", "https://www.acme.com/billing"), project("local", "http://localhost:3000/"), project("suffix", "https://github.io/")];
  expect(matchingProjects(new URL("https://acme.com/cart"), projects, { status: "none" })).toEqual([]);
  expect(matchingProjects(new URL("https://www.acme.com/cart"), projects, { status: "none" }).map((p) => p._id)).toEqual(["www"]);
  expect(matchingProjects(new URL("http://localhost:5173/"), projects, { status: "none" })).toEqual([]);
  expect(matchingProjects(new URL("https://www.github.io/"), projects, { status: "none" })).toEqual([]);
});

test("a host's final dot, case, and default port are the same origin when a paste is matched, on either side", () => {
  const forms = ["https://acme.com", "https://www.acme.com"];
  const projects = [project("dotted", "https://www.acme.com./billing"), project("upper", "https://ACME.com:443/")];
  expect(matchingProjects(new URL("https://acme.com/billing"), projects, { status: "none", forms }).map((p) => p._id)).toEqual(["dotted", "upper"]);
  expect(matchingProjects(new URL("https://acme.com./billing"), projects, { status: "none" }).map((p) => p._id)).toEqual(["upper"]);
  expect(matchingProjects(new URL("https://WWW.acme.com./"), projects, { status: "none" }).map((p) => p._id)).toEqual(["dotted"]);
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
const live: PasteContext = { organizations: [org("o1", true)] };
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
  const two = { organizations: [org("o1"), org("o2", true)] };
  const asked = pasteReducer(finding, { type: "matched", matches: [], ask: false }, two);
  expect(asked).toEqual({ step: "organization", target, organizationId: "o2" });
  const changed = pasteReducer(asked, { type: "organization", organizationId: "o1" }, two);
  expect(pasteReducer(changed, { type: "create" }, two)).toEqual({ step: "creating", target, organizationId: "o1" });
});

test("one match opens its setup page, for owners and members alike, whatever its address", () => {
  for (const match of [project("p1", "https://acme.com/"), project("p2", "https://acme.com/", false)]) {
    expect(pasteReducer(finding, { type: "matched", matches: [match], ask: false }, live)).toEqual({ step: "opening", target, project: match });
  }
  const local = { step: "finding", target: parseReviewTarget("localhost:3000")! } as const;
  expect(pasteReducer(local, { type: "matched", matches: [project("p1", null)], ask: false }, live)).toMatchObject({ step: "opening" });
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

/** A site as the server lists it where no public suffix is involved: its forms are its origin, then its other form, `www.` or not. */
const site = (origin: string, overrides: Partial<ProjectSite> = {}): ProjectSite => ({
  origin,
  forms: [origin, origin.includes("://www.") ? origin.replace("://www.", "://") : origin.replace("://", "://www.")],
  name: null,
  primary: false,
  linked: false,
  ...overrides,
});
const SITES = [site("https://acme.com", { name: "Production", primary: true, linked: true, installed: true }), site("https://qa.acme.com", { name: "QA" }), site("https://admin.acme.com", { linked: true })];
/** A row's Open site as people read it: what the button opens, then each site in the menu, with ✓ where Critiqs is installed. */
const readRow = (live: ReturnType<typeof rowSites>) => [
  live.button === null ? null : `${live.button.url.href}${live.button.installed ? " ✓" : ""}`,
  ...live.menu.map((choice) => `${choice.name}${choice.primary ? " (default)" : ""} ${choice.url.href}${choice.installed ? " ✓" : ""}`),
];

test("sites a person can open: every site for owners, only those with a link served to them for anyone else", () => {
  expect(openableSites(SITES, { _id: "p1", isOwner: true }).map((choice) => choice.origin)).toEqual(["https://acme.com", "https://qa.acme.com", "https://admin.acme.com"]);
  expect(openableSites(SITES, { _id: "p1", isOwner: false }).map((choice) => choice.origin)).toEqual(["https://acme.com", "https://admin.acme.com"]);
  expect(openableSites(null, { _id: "p1", isOwner: true })).toEqual([]);
});

test("a row's Open site: the button opens the primary site, else the first; the menu lists every site, the default at the review address, others at their root", () => {
  const owner = project("p1", "https://acme.com/app?tab=1");
  expect(readRow(rowSites(owner, SITES))).toEqual([
    "https://acme.com/app?tab=1 ✓",
    "Production (default) https://acme.com/app?tab=1 ✓",
    "QA https://qa.acme.com/",
    "admin.acme.com https://admin.acme.com/",
  ]);
  // No sites known: the review address itself, which no site says is installed.
  expect(readRow(rowSites(owner, null))).toEqual(["https://acme.com/app?tab=1"]);
  // One site: the button alone.
  expect(readRow(rowSites(owner, [SITES[0]!]))).toEqual(["https://acme.com/app?tab=1 ✓"]);
  // Owners who hid the review address's site: the button opens the first site left.
  expect(readRow(rowSites(owner, [SITES[1]!, SITES[2]!]))).toEqual(["https://qa.acme.com/", "QA https://qa.acme.com/", "admin.acme.com https://admin.acme.com/"]);
  // Every site hidden: nothing opens, never the hidden review address.
  expect(readRow(rowSites(owner, []))).toEqual([null]);
  // A project with no address yet, or a local one, still opens its sites at their root.
  expect(readRow(rowSites(project("p2", null), SITES))[0]).toBe("https://acme.com/ ✓");
  expect(readRow(rowSites(project("p3", "http://localhost:3000/app"), [SITES[1]!]))).toEqual(["https://qa.acme.com/"]);
  // With no site, a review address that can be no site opens live (a local or plain http one); with neither, nothing.
  expect(readRow(rowSites(project("p3", "http://localhost:3000/app"), []))).toEqual(["http://localhost:3000/app"]);
  expect(readRow(rowSites(project("p5", "http://acme.com/app"), []))).toEqual(["http://acme.com/app"]);
  expect(readRow(rowSites(project("p4", null), []))).toEqual([null]);
  // A backend that lists no sites hides none: the review address opens.
  expect(readRow(rowSites(owner, null))).toEqual(["https://acme.com/app?tab=1"]);
});

test("the review address's site in its other form, www. or not, opens at the review address's page, where the server says they are one site", () => {
  const owner = project("p1", "https://www.acme.com/app?tab=1#top");
  expect(readRow(rowSites(owner, [SITES[0]!, SITES[1]!]))).toEqual(["https://acme.com/app?tab=1#top ✓", "Production (default) https://acme.com/app?tab=1#top ✓", "QA https://qa.acme.com/"]);
  // A backend from before forms says nothing of it: the site opens at its root.
  const { forms: _, ...older } = SITES[0]!;
  expect(readRow(rowSites(owner, [older]))).toEqual(["https://acme.com/ ✓"]);
});

test("the review page lists the site it is on once, by the form its link is on, under the owners' name", () => {
  const sites = [site("https://www.acme.com", { name: "Production", primary: true, linked: true }), site("https://qa.acme.com", { linked: true })];
  for (const isOwner of [true, false]) {
    const choices = reviewPageSites(sites, { _id: "p1", isOwner }, "https://acme.com", "/cart");
    expect(choices.map((choice) => [choice.origin, choice.name, choice.primary, choice.url.href])).toEqual([
      ["https://acme.com", "Production", true, "https://acme.com/cart"],
      ["https://qa.acme.com", "qa.acme.com", false, "https://qa.acme.com/cart"],
    ]);
  }
  // A one-site project on the other form has nothing to switch to.
  expect(reviewPageSites(sites.slice(0, 1), { _id: "p1", isOwner: false }, "https://acme.com", "/").map((choice) => choice.name)).toEqual(["Production"]);
  // www. before a public suffix is another site, as the server's forms say, so it is listed as well.
  expect(reviewPageSites([site("https://github.io", { linked: true, forms: ["https://github.io"] })], { _id: "p1", isOwner: false }, "https://www.github.io", "/").map((choice) => choice.origin)).toEqual([
    "https://www.github.io",
    "https://github.io",
  ]);
});

test("the review page lists each site once, whatever the backend sends", () => {
  const owner = { _id: "p1", isOwner: true };
  // A backend from before forms lists both forms of a site: each is a site of its own, the link's selected once.
  const older = [
    { origin: "https://www.acme.com", name: null, primary: true, linked: true },
    { origin: "https://acme.com", name: null, primary: false, linked: true },
  ];
  const choices = reviewPageSites(older, owner, "https://acme.com", "/");
  expect(choices.map((choice) => choice.origin)).toEqual(["https://www.acme.com", "https://acme.com"]);
  expect(choices.filter((choice) => choice.origin === "https://acme.com")).toHaveLength(1);
  // The same origin twice, or two sites whose forms say they are one, is listed once.
  expect(reviewPageSites([older[1]!, older[1]!], owner, "https://acme.com", "/").map((choice) => choice.origin)).toEqual(["https://acme.com"]);
  expect(reviewPageSites([site("https://www.acme.com", { primary: true }), site("https://acme.com")], owner, "https://acme.com", "/").map((choice) => [choice.origin, choice.primary])).toEqual([
    ["https://acme.com", true],
  ]);
});

test("members open every site too: no review link decides which", () => {
  const member = project("p1", "https://acme.com/", false);
  expect(readRow(rowSites(member, SITES))).toEqual(readRow(rowSites(project("p1", "https://acme.com/"), SITES)));
  expect(readRow(rowSites(member, null))).toEqual(["https://acme.com/"]);
});

test("a site opens at the review address on its own origin, its page on the site's other form, else its root, never on another host", () => {
  expect(siteAddress(site("https://shop.acme.com"), "https://shop.acme.com/cart?x=1").href).toBe("https://shop.acme.com/cart?x=1");
  expect(siteAddress(site("https://www.shop.acme.com"), "https://shop.acme.com/cart?x=1").href).toBe("https://www.shop.acme.com/cart?x=1");
  // Without the server's forms, the other form is another site.
  expect(siteAddress({ origin: "https://www.shop.acme.com" }, "https://shop.acme.com/cart?x=1").href).toBe("https://www.shop.acme.com/");
  expect(siteAddress(site("https://qa.acme.com"), "https://shop.acme.com/cart?x=1").href).toBe("https://qa.acme.com/");
  expect(siteAddress(site("https://qa.acme.com"), "http://localhost:3000/cart").href).toBe("https://qa.acme.com/");
  expect(siteAddress(site("https://qa.acme.com"), null).href).toBe("https://qa.acme.com/");
  expect(siteAddress(site("https://qa.acme.com"), "not an address").href).toBe("https://qa.acme.com/");
  expect(siteAddress(site("https://qa.acme.com"), "https://shop.acme.com//evil.example/x").href).toBe("https://qa.acme.com/");
  expect(siteAddress(site("https://acme.com"), "https://www.acme.com//evil.example/x").href).toBe("https://acme.com//evil.example/x");
  // A review address written with its host's final dot is still on its own site, and its other form's.
  expect(siteAddress(site("https://www.acme.com"), "https://www.acme.com./billing?q=1#cart").href).toBe("https://www.acme.com./billing?q=1#cart");
  expect(siteAddress(site("https://acme.com"), "https://WWW.acme.com./billing?q=1#cart").href).toBe("https://acme.com/billing?q=1#cart");
  expect(reviewPageSites([site("https://qa.example.com")], { _id: "p1", isOwner: true }, "https://acme.com", "//evil.example/x").map((choice) => choice.url.href)).toEqual([
    "https://acme.com//evil.example/x",
    "https://qa.example.com//evil.example/x",
  ]);
});

test("a chooser from a failed lookup (unchecked) offers only the workspace's projects: New does nothing", () => {
  const target = parseReviewTarget("https://acme.com/")!;
  const finding: PasteState = { step: "finding", target };
  const matches = [project("p1", "https://acme.com/"), project("p2", "https://acme.com/x")];
  const choosing = pasteReducer(finding, { type: "matched", matches, ask: false, unchecked: true }, { organizations: [] });
  expect(choosing).toEqual({ step: "choose", target, matches, unchecked: true });
  expect(pasteReducer(choosing, { type: "new" }, { organizations: [] })).toBe(choosing);
  expect(pasteReducer(choosing, { type: "pick", project: matches[0]! }, { organizations: [] })).toEqual({ step: "opening", target, project: matches[0]! });
});

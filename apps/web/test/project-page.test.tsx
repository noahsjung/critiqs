import { afterEach, describe, expect, test } from "bun:test";
import type { MockupDetail, MockupSummary, ProjectInfo, ProjectSite, ThreadSummary } from "@critiqs/core";
import { act } from "react";
import { headerRules, readHostConfig, rewriteFor } from "../../../site-src/host-rules.ts";
import { ALL_SITES, commentSummary, mockupComments, shownComments, siteChoices, siteNames } from "../src/insights.ts";
import { routeOf } from "../src/route.ts";
import { MockupPage } from "../src/ui/MockupPage.tsx";
import { ProjectPage } from "../src/ui/ProjectPage.tsx";
import { projectSetupUrl } from "../src/ui/Ways.tsx";
import { MOCKUP_PATH, mockupHeadersFor, mockupPagePolicy, reviewHeadersFor } from "../vite.config.ts";
import { button, click, fakeAuth, fakeBackend, render, rerender, settle, text, type } from "./render.tsx";

// A project's insights page (/projects/<id>) and a mockup's page
// (/projects/<id>/mockups/<id>), as the people on its team see them.

const HOUR = 3_600_000;
const now = Date.now();

function thread(id: string, extra: { status?: "open" | "resolved"; url?: string; body?: string; author?: string; ago?: number; messages?: number; tags?: string[]; mockup?: boolean } = {}): ThreadSummary {
  const at = now - (extra.ago ?? HOUR);
  return {
    _id: id,
    status: extra.status ?? "open",
    anchor: {
      screen: "home",
      viewState: {},
      target: { purposeId: null, recordKey: null, clues: { tagName: "button", role: "button", label: "Buy", path: "main:1/button:1" } },
      scope: "shared",
      evidence: { url: extra.url ?? "https://acme.com/pricing", viewport: { width: 1440, height: 900 }, marker: { x: 1, y: 1, width: 1, height: 1 }, capturedAt: at, revision: null, persona: null, userAgent: null },
    },
    location: null,
    tags: extra.tags ?? [],
    createdAt: at,
    lastMessageAt: at,
    messageCount: extra.messages ?? 1,
    unread: false,
    preview: { body: extra.body ?? `Comment ${id}`, authorName: extra.author ?? "Dana Park", authorImageUrl: null },
    ...(extra.mockup ? { mockup: { mockupId: "m1", snapshotId: null, node: null } } : {}),
  } as ThreadSummary;
}

const SITES: ProjectSite[] = [
  { origin: "https://acme.com", forms: ["https://acme.com", "https://www.acme.com"], name: "Production", primary: true, linked: false, installed: true },
  { origin: "https://qa.acme.com", name: null, primary: false, linked: false, installed: false },
];

const PROJECT: ProjectInfo = { _id: "p1", name: "Checkout", tags: [], createdAt: 0, reviewUrl: "https://acme.com/", isOwner: true } as ProjectInfo;

const THREADS = [
  thread("t1", { ago: 3 * HOUR, body: "The total is wrong", messages: 3 }),
  thread("t2", { ago: HOUR, url: "https://www.acme.com/cart", body: "Cart button overlaps", author: "Lee Ortiz" }),
  thread("t3", { ago: 2 * HOUR, status: "resolved", url: "https://qa.acme.com/login", body: "Login typo" }),
  thread("t4", { ago: 30 * 60_000, body: "Mockup proposal", mockup: true }),
];

const MOCKUP: MockupSummary = {
  _id: "m1",
  projectId: "p1",
  title: "Bigger buy button",
  source: { url: "https://acme.com/pricing", screen: "pricing", viewState: {}, revision: null, persona: null },
  createdAt: now - 5 * HOUR,
  updatedAt: now - 4 * HOUR,
  listedAt: now - 4 * HOUR,
  createdByName: "Dana Park",
  versionCount: 2,
  threadCount: 1,
  linkedThreadCount: 1,
  snapshots: [{ _id: "s1", width: 1280 }],
  threads: [thread("t4", { mockup: true, body: "Make it bigger" })],
} as MockupSummary;

function detail(extra: Partial<MockupDetail> = {}): MockupDetail {
  return {
    ...MOCKUP,
    snapshots: [
      { _id: "s1", width: 1280, height: 2000, capturedAt: now, createdByName: "Dana Park" },
      { _id: "s2", width: 390, height: 1800, capturedAt: now, createdByName: "Dana Park" },
    ],
    linkedThreadIds: ["t1"],
    linkedThreads: [THREADS[0]!],
    versions: [{ number: 1, createdAt: now, authorName: "Dana Park", byAi: false, summary: "Bigger", threadId: null, messageId: null, restoredFrom: null, edits: { s1: [{ kind: "css", css: "button { font-size: 20px }" }] } }],
    ...extra,
  } as MockupDetail;
}

function teamBackend(overrides: Parameters<typeof fakeBackend>[0] = {}) {
  return fakeBackend({
    sites: true,
    mockups: true,
    reviewLinks: { version: 1, live: true, builds: false, allowCritiqs: false },
    project: PROJECT,
    projectSites: { p1: SITES },
    threads: { p1: { status: "ready", data: THREADS } },
    mockupList: { p1: { status: "ready", data: [MOCKUP] } },
    ...overrides,
  });
}

const assigned: string[] = [];
const nativeLocation = window.location;
function stubNavigation() {
  assigned.length = 0;
  Object.defineProperty(window, "location", { configurable: true, value: { ...nativeLocation, origin: nativeLocation.origin, assign: (address: string) => void assigned.push(address) } });
}
afterEach(() => Object.defineProperty(window, "location", { configurable: true, value: nativeLocation }));

const PNG = new Blob([new Uint8Array([137])], { type: "image/png" });

const captureReads = (backend: ReturnType<typeof fakeBackend>) => backend.calls.filter((call) => call.name === "loadThreadCapture").map((call) => call.args[0]);

const nativeObserver = globalThis.IntersectionObserver;
afterEach(() => Object.defineProperty(globalThis, "IntersectionObserver", { configurable: true, writable: true, value: nativeObserver }));

/** A screen with nothing near it until `reach` scrolls to some rows; happy-dom lays nothing out, so its own observer never reports. */
function fakeScreen() {
  const watching = new Map<Element, () => void>();
  class FakeObserver {
    private readonly targets = new Set<Element>();
    constructor(private readonly report: IntersectionObserverCallback) {}
    observe(target: Element) {
      this.targets.add(target);
      watching.set(target, () => this.report([{ target, isIntersecting: true } as unknown as IntersectionObserverEntry], this as unknown as IntersectionObserver));
    }
    disconnect() {
      for (const target of this.targets) watching.delete(target);
      this.targets.clear();
    }
  }
  Object.defineProperty(globalThis, "IntersectionObserver", { configurable: true, writable: true, value: FakeObserver });
  return {
    reach: async (...reached: Element[]) => {
      await act(async () => {
        for (const [target, report] of [...watching]) if (reached.some((row) => row.contains(target))) report();
      });
      await settle();
    },
  };
}

/** A row's parts: its title, its details, and its status when it has one. */
const parts = (row: Element) => [...row.querySelectorAll(".row-link, .note, .insight-status")].map((part) => text(part));

const rows = (scope: ParentNode, section: string) =>
  [...([...scope.querySelectorAll("section")].find((element) => element.querySelector("h2")?.textContent === section)?.querySelectorAll(".insight-row") ?? [])];

describe("which comments show", () => {
  const names = siteNames(SITES);
  test("open ones by default, newest created first, where a new reply moves none; mockup threads are the mockups'", () => {
    const replied = THREADS.map((one) => (one._id === "t1" ? { ...one, lastMessageAt: now } : one));
    const shown = shownComments(replied.filter((one) => one.mockup === undefined), { status: "open", site: ALL_SITES, search: "" }, names);
    expect(shown.map((one) => one._id)).toEqual(["t2", "t1"]);
  });
  test("a site's, with www. and the bare host as one, and a search through text, author, page, site and tags", () => {
    expect(shownComments(THREADS, { status: "all", site: "https://acme.com", search: "" }, names).map((one) => one._id)).toEqual(["t4", "t2", "t1"]);
    expect(shownComments(THREADS, { status: "all", site: ALL_SITES, search: "LEE" }, names).map((one) => one._id)).toEqual(["t2"]);
    expect(shownComments(THREADS, { status: "all", site: ALL_SITES, search: "/login" }, names).map((one) => one._id)).toEqual(["t3"]);
    expect(shownComments(THREADS, { status: "all", site: ALL_SITES, search: "production" }, names).map((one) => one._id)).toEqual(["t4", "t2", "t1"]);
    expect(shownComments([thread("x", { tags: ["urgent"] })], { status: "all", site: ALL_SITES, search: "urg" }, names)).toHaveLength(1);
  });
  test("the sites offered are those comments were left on, named by the owners or by host", () => {
    expect(siteChoices(THREADS, names)).toEqual([
      { key: "https://acme.com", label: "Production" },
      { key: "https://qa.acme.com", label: "qa.acme.com" },
    ]);
    expect(commentSummary(THREADS.slice(0, 3))).toEqual({ open: 2, resolved: 1, lastActivityAt: now - HOUR });
    expect(commentSummary([])).toEqual({ open: 0, resolved: 0, lastActivityAt: null });
  });
  test("a mockup lists its own threads, then the comments added to it that still exist, each once", () => {
    expect(mockupComments([THREADS[3]!], ["t1", "gone", "t4", "t1"], THREADS).map((one) => one._id)).toEqual(["t4", "t1"]);
  });
});

describe("the insights page", () => {
  test("signed out, it asks to sign in and names no project", async () => {
    const page = await render(<ProjectPage projectId="p1" />, { backend: teamBackend(), auth: fakeAuth(null) });
    expect(text(page)).toContain("Sign in to see this project's comments and mockups.");
    expect(text(page)).not.toContain("Checkout");
  });

  test("someone outside the project's team gets the same answer as for no project, without its name", async () => {
    for (const backend of [teamBackend({ projectSites: {} }), teamBackend({ projectState: { status: "error", code: "not-found", message: "No project" } })]) {
      const page = await render(<ProjectPage projectId="p1" />, { backend });
      expect(page.querySelector("h1")?.textContent).toBe("This project isn't available");
      expect(text(page)).not.toContain("Checkout");
      expect(page.querySelector(".insight-row")).toBeNull();
    }
  });

  test("on a backend without sites, only its owners and its organization's members see it, not anyone who may read the project", async () => {
    const older = (project: ProjectInfo) => fakeBackend({ sites: false, mockups: true, project, threads: { p1: { status: "ready", data: THREADS } } });
    const outsider = { ...PROJECT, isOwner: false, reviewAccess: "anyone" } as ProjectInfo;
    for (const node of [<ProjectPage projectId="p1" />, <MockupPage projectId="p1" mockupId="m1" />]) {
      const page = await render(node, { backend: older(outsider) });
      expect(page.querySelector("h1")?.textContent).toMatch(/isn't available/);
      expect(text(page)).not.toContain("Checkout");
    }
    const member = { ...outsider, organization: { id: "o1", name: "Acme", role: "member" } } as ProjectInfo;
    for (const project of [member, { ...outsider, isOwner: true }]) {
      const page = await render(<ProjectPage projectId="p1" />, { backend: older(project) });
      expect(page.querySelector("h1")?.textContent).toBe("Checkout");
    }
  });

  test("a project that fails to load says so with Try again, which reads it again", async () => {
    let calls = 0;
    const backend = teamBackend({ useProject: () => (++calls, { status: "error", code: "error", message: "Offline" }) });
    const page = await render(<ProjectPage projectId="p1" />, { backend });
    expect(text(page)).toContain("The project couldn't load: Offline");
    const before = calls;
    await click(button(page, "Try again"));
    expect(calls).toBeGreaterThan(before);
  });

  test("its header: back to Projects, the name, each site with the default and installed ones marked, Open site, and More for owners", async () => {
    const page = await render(<ProjectPage projectId="p1" />, { backend: teamBackend() });
    expect(page.querySelector<HTMLAnchorElement>("a.sites-back")?.getAttribute("href")).toBe("/projects");
    expect(page.querySelector("h1")?.textContent).toBe("Checkout");
    expect([...page.querySelectorAll(".project-site")].map((site) => [site.firstChild?.textContent, ...[...site.querySelectorAll(".site-default")].map((chip) => chip.textContent)])).toEqual([
      ["Production", "Default", "Installed"],
      ["qa.acme.com"],
    ]);
    const open = page.querySelector<HTMLAnchorElement>(".project-actions a.workspace-row-open")!;
    expect([open.textContent, open.className.includes("primary"), open.getAttribute("href"), open.target, open.rel]).toEqual(["Open site", true, "https://acme.com/", "_blank", "noopener noreferrer"]);
    await click(button(page, "More actions for Checkout"));
    expect([...document.querySelectorAll('[role="menu"] [role="menuitem"]')].map((item) => [item.textContent, item.getAttribute("href")])).toEqual([
      ["Manage sites", "/sites/p1"],
      ["Project setup", projectSetupUrl("p1")],
    ]);
    expect(document.title).toBe("Project · Critiqs");
  });

  test("a member who doesn't own it gets Open site and no More", async () => {
    const page = await render(<ProjectPage projectId="p1" />, { backend: teamBackend({ project: { ...PROJECT, isOwner: false } }) });
    expect(page.querySelector(".project-actions a.workspace-row-open")).not.toBeNull();
    expect(button(page, "More actions for Checkout")).toBeUndefined();
  });

  test("comments: a summary, open ones first by default, newest first, with their place, author, replies and status", async () => {
    const page = await render(<ProjectPage projectId="p1" />, { backend: teamBackend() });
    const section = [...page.querySelectorAll("section")].find((element) => element.querySelector("h2")?.textContent === "Comments")!;
    expect(text(section)).toContain("2 shown of 3 · last activity");
    expect(rows(page, "Comments").map(parts)).toEqual([
      ["Cart button overlaps", "Lee Ortiz · /cart · Production · 1h", "Open"],
      ["The total is wrong", "Dana Park · /pricing · Production · 2 replies · 3h", "Open"],
    ]);
    await click(button(section, "Resolved"));
    expect(rows(page, "Comments").map(parts)).toEqual([["Login typo", "Dana Park · /login · qa.acme.com · 2h", "Resolved"]]);
    await click(button(section, "All"));
    expect(rows(page, "Comments")).toHaveLength(3);
    await type(section.querySelector("input[type='search']"), "nothing like this");
    expect(text(section)).toContain("No comments match “nothing like this”.");
  });

  test("the site filter offers each site comments were left on, once there is more than one", async () => {
    const page = await render(<ProjectPage projectId="p1" />, { backend: teamBackend() });
    const section = [...page.querySelectorAll("section")].find((element) => element.querySelector("h2")?.textContent === "Comments")!;
    await click(section.querySelector(".ds-select"));
    expect([...document.querySelectorAll('[role="menu"] [role="menuitem"], [role="listbox"] [role="option"], .menu .menu-item')].map((item) => item.textContent?.replace("✓", "").trim())).toEqual(["All sites", "Production", "qa.acme.com"]);
    const one = await render(<ProjectPage projectId="p1" />, { backend: teamBackend({ threads: { p1: { status: "ready", data: [THREADS[0]!] } } }) });
    expect(one.querySelector("section .ds-select")).toBeNull();
  });

  test("the newest twenty comments are read at first, and Show more reads the next twenty; until all are read, the counts say how many are shown", async () => {
    const many = Array.from({ length: 45 }, (_, index) => thread(`n${index}`, { ago: (index + 1) * 60_000 }));
    const backend = teamBackend({ threads: { p1: { status: "ready", data: many } } });
    const page = await render(<ProjectPage projectId="p1" />, { backend });
    const asked = () => backend.calls.filter((call) => call.name === "useThreads").map((call) => call.args[1]);
    expect(rows(page, "Comments")).toHaveLength(20);
    expect(new Set(asked())).toEqual(new Set([20]));
    expect(text(page)).toContain("20 shown of 20 loaded · last activity 1m · newest first");
    await click(button(page, "Show more"));
    expect(rows(page, "Comments")).toHaveLength(40);
    expect(asked().at(-1)).toBe(40);
    await click(button(page, "Show more"));
    expect(rows(page, "Comments")).toHaveLength(45);
    expect(button(page, "Show more")).toBeUndefined();
    expect(text(page)).toContain("45 shown of 45");
    await click(button(page, "All"));
    expect(text(page)).toContain("45 open · 0 resolved");
  });

  test("a filter that matches none of the comments read so far says Show more looks further", async () => {
    const many = Array.from({ length: 25 }, (_, index) => thread(`n${index}`, { ago: (index + 1) * 60_000, status: index < 20 ? "resolved" : "open" }));
    const page = await render(<ProjectPage projectId="p1" />, { backend: teamBackend({ threads: { p1: { status: "ready", data: many } } }) });
    expect(text(page)).toContain("No open comments. Show more to look through older comments.");
    await click(button(page, "Show more"));
    expect(rows(page, "Comments")).toHaveLength(5);
  });

  test("comments that fail to load say so with Try again, never an empty list; Try again reads them again", async () => {
    let state: { status: "error"; code: string; message: string } | { status: "ready"; data: ThreadSummary[] } = { status: "error", code: "error", message: "Offline" };
    const backend = teamBackend();
    backend.useThreads = (projectId) => (projectId === null ? { status: "loading" } : state.status === "ready" ? { status: "ready", data: { items: state.data, complete: true, loadingMore: false, failed: null } } : state);
    const page = await render(<ProjectPage projectId="p1" />, { backend });
    const section = [...page.querySelectorAll("section")].find((element) => element.querySelector("h2")?.textContent === "Comments")!;
    expect(section.querySelector("[role='alert']")?.textContent).toContain("The comments couldn't load: Offline");
    expect(text(section)).not.toContain("No comments yet");
    state = { status: "ready", data: THREADS };
    await click(button(section, "Try again"));
    expect(rows(page, "Comments")).toHaveLength(2);
  });

  test("Try again after a later page fails keeps the chosen status, the search and the rows shown, and asks again for that page alone", async () => {
    const many = Array.from({ length: 45 }, (_, index) => thread(`n${index}`, { ago: (index + 1) * 60_000, status: index % 2 === 0 ? "open" : "resolved" }));
    let offline = true;
    const asked: unknown[][] = [];
    const backend = teamBackend();
    backend.useThreads = (projectId, count, attempt) => {
      if (projectId === null) return { status: "loading" };
      asked.push([count, attempt]);
      const read = Math.ceil(count / 20) * 20;
      if (count > 20 && offline) return { status: "ready", data: { items: many.slice(0, 20), complete: false, loadingMore: false, failed: "Offline" } };
      return { status: "ready", data: { items: many.slice(0, read), complete: many.length <= read, loadingMore: false, failed: null } };
    };
    const page = await render(<ProjectPage projectId="p1" />, { backend });
    const section = () => [...page.querySelectorAll("section")].find((element) => element.querySelector("h2")?.textContent === "Comments")!;
    await click(button(section(), "Resolved"));
    await type(section().querySelector("input[type=search]"), "comment");
    await click(button(section(), "Show more"));
    expect(section().querySelector("[role='alert']")?.textContent).toContain("Offline");
    expect(rows(page, "Comments")).toHaveLength(10);
    expect(button(section(), "Show more")).toBeUndefined();
    offline = false;
    await click(button(section(), "Try again"));
    expect(asked.at(-1)).toEqual([40, 1]);
    expect(section().querySelector("[aria-pressed='true']")?.textContent).toBe("Resolved");
    expect((section().querySelector("input[type=search]") as HTMLInputElement).value).toBe("comment");
    expect(rows(page, "Comments")).toHaveLength(20);
    expect(section().querySelector("[role='alert']")).toBeNull();
  });

  test("the summary counts only rows that show: with a status, site or search, how many show of those read; without, how many are read", async () => {
    const many = Array.from({ length: 45 }, (_, index) => thread(`n${index}`, { ago: (index + 1) * 60_000, status: index === 0 ? "resolved" : "open" }));
    const page = await render(<ProjectPage projectId="p1" />, { backend: teamBackend({ threads: { p1: { status: "ready", data: many } } }) });
    const summary = () => text(page.querySelector("section p.note")!);
    expect(summary()).toStartWith("19 shown of 20 loaded ·");
    await click(button(page, "Resolved"));
    expect(summary()).toStartWith("1 shown of 20 loaded ·");
    await click(button(page, "All"));
    expect(summary()).toStartWith("20 shown so far ·");
    await type(page.querySelector("input[type=search]"), "n1");
    expect(rows(page, "Comments")).toHaveLength(11);
    expect(summary()).toStartWith("11 shown of 20 loaded ·");
    await type(page.querySelector("input[type=search]"), "");
    await click(button(page, "Show more"));
    await click(button(page, "Show more"));
    expect(summary()).toStartWith("44 open · 1 resolved ·");
    await click(button(page, "Open"));
    expect(summary()).toStartWith("44 shown of 45 ·");
  });

  test("mockups that fail to load say so with Try again", async () => {
    const page = await render(<ProjectPage projectId="p1" />, { backend: teamBackend({ mockupList: { p1: { status: "error", code: "error", message: "Offline" } } }) });
    const section = [...page.querySelectorAll("section")].find((element) => element.querySelector("h2")?.textContent === "Mockups")!;
    expect(section.querySelector("[role='alert']")?.textContent).toContain("The mockups couldn't load: Offline");
    expect(button(section, "Try again")).not.toBeUndefined();
  });

  test("a chosen site that is no longer offered stops filtering, so no hidden filter stays in effect", async () => {
    const page = await render(<ProjectPage projectId="p1" />, { backend: teamBackend() });
    const section = () => [...page.querySelectorAll("section")].find((element) => element.querySelector("h2")?.textContent === "Comments")!;
    await click(button(section(), "All"));
    await click(section().querySelector(".ds-select"));
    await click([...document.querySelectorAll('[role="menu"] [role="menuitem"], [role="listbox"] [role="option"], .menu .menu-item')].find((item) => item.textContent?.includes("qa.acme.com")));
    expect(rows(page, "Comments").map((row) => row.querySelector(".row-link")?.textContent)).toEqual(["Login typo"]);
    // The only comment on qa.acme.com goes: one site is left, so there is no site picker, and every comment shows.
    await rerender(<ProjectPage projectId="p1" />, { backend: teamBackend({ threads: { p1: { status: "ready", data: THREADS.filter((one) => one._id !== "t3") } } }) });
    expect(section().querySelector(".ds-select")).toBeNull();
    expect(rows(page, "Comments").map((row) => row.querySelector(".row-link")?.textContent)).toEqual(["Cart button overlaps", "The total is wrong"]);
    // And when it comes back, the filter doesn't.
    await rerender(<ProjectPage projectId="p1" />, { backend: teamBackend() });
    expect(rows(page, "Comments")).toHaveLength(3);
  });

  test("with no comments it says how to leave one", async () => {
    const page = await render(<ProjectPage projectId="p1" />, { backend: teamBackend({ threads: { p1: { status: "ready", data: [] } } }) });
    expect(text(page)).toContain("No comments yet. Open the site and press C to comment.");
  });

  test("a comment opens its thread page, with the key the panel's Copy link makes; a failure says so", async () => {
    stubNavigation();
    const backend = teamBackend();
    const page = await render(<ProjectPage projectId="p1" />, { backend });
    await click(rows(page, "Comments")[0]!.querySelector("button.row-link"));
    await settle();
    expect(backend.calls.filter((call) => call.name === "threadPageKey").map((call) => call.args)).toEqual([["t2"]]);
    expect(assigned).toEqual(["/t#key-t2"]);
    const failing = teamBackend({ threadPageKey: async () => Promise.reject(new Error("offline")) });
    const again = await render(<ProjectPage projectId="p1" />, { backend: failing });
    await click(rows(again, "Comments")[0]!.querySelector("button.row-link"));
    await settle();
    expect(again.querySelector("[role='alert']")?.textContent).toBe("The comment couldn't be opened. Try again.");
  });

  test("each comment's screenshot is read with the person's sign-in; one without a screenshot shows a plain box", async () => {
    const screen = fakeScreen();
    const backend = teamBackend({ loadThreadCapture: async (threadId) => (threadId === "t2" ? new Blob([new Uint8Array([137])], { type: "image/png" }) : null) });
    const page = await render(<ProjectPage projectId="p1" />, { backend });
    await screen.reach(...rows(page, "Comments"));
    const [withImage, without] = rows(page, "Comments");
    expect(withImage!.querySelector("img.insight-thumb")?.getAttribute("alt")).toBe("");
    expect(without!.querySelector("img")).toBeNull();
    expect(without!.querySelector("span.insight-thumb")?.getAttribute("aria-hidden")).toBe("true");
  });

  test("only rows near the screen read their screenshots; scrolling to a row reads its own, once", async () => {
    const screen = fakeScreen();
    const many = Array.from({ length: 20 }, (_, index) => thread(`n${index}`, { ago: (index + 1) * HOUR }));
    const backend = teamBackend({ threads: { p1: { status: "ready", data: many } }, loadThreadCapture: async () => PNG });
    const page = await render(<ProjectPage projectId="p1" />, { backend });
    const listed = rows(page, "Comments");
    expect(listed).toHaveLength(20);
    expect(captureReads(backend)).toEqual([]);
    await screen.reach(...listed.slice(0, 6));
    expect(captureReads(backend)).toEqual(["n0", "n1", "n2", "n3", "n4", "n5"]);
    expect(page.querySelectorAll("img.insight-thumb")).toHaveLength(6);
    await screen.reach(listed[12]!);
    await screen.reach(listed[12]!);
    expect(captureReads(backend).slice(6)).toEqual(["n12"]);
    expect(listed[12]!.querySelector("img.insight-thumb")).not.toBeNull();
  });

  test("a row filtered away and back shows the screenshot already read; one that failed is read again once near", async () => {
    const screen = fakeScreen();
    let failing = true;
    const backend = teamBackend({
      loadThreadCapture: async (threadId) => {
        if (threadId === "t1" && failing) throw new Error("offline");
        return PNG;
      },
    });
    const page = await render(<ProjectPage projectId="p1" />, { backend });
    await screen.reach(...rows(page, "Comments"));
    expect(captureReads(backend)).toEqual(["t2", "t1"]);
    failing = false;
    await click(button(page, "Resolved"));
    await click(button(page, "Open"));
    await settle();
    const [read, failed] = rows(page, "Comments");
    expect(read!.querySelector("img.insight-thumb")).not.toBeNull();
    expect(captureReads(backend)).toEqual(["t2", "t1"]);
    await screen.reach(failed!);
    expect(captureReads(backend)).toEqual(["t2", "t1", "t1"]);
    expect(failed!.querySelector("img.insight-thumb")).not.toBeNull();
  });

  test("in a browser without IntersectionObserver every row reads its screenshot at once", async () => {
    Object.defineProperty(globalThis, "IntersectionObserver", { configurable: true, writable: true, value: undefined });
    const backend = teamBackend({ loadThreadCapture: async () => PNG });
    const page = await render(<ProjectPage projectId="p1" />, { backend });
    await settle();
    expect(captureReads(backend)).toEqual(["t2", "t1"]);
    expect(page.querySelectorAll("img.insight-thumb")).toHaveLength(2);
  });

  test("a mockup row on an older backend, which doesn't say what was added to it, counts only its own comments, and says so", async () => {
    const { linkedThreadCount: _ignored, ...older } = MOCKUP;
    const page = await render(<ProjectPage projectId="p1" />, { backend: teamBackend({ mockupList: { p1: { status: "ready", data: [older as MockupSummary] } } }) });
    expect(parts(rows(page, "Mockups")[0]!)[1]).toContain("1 mockup comment");
  });

  test("mockups: newest first, each opening its own page by a full page load; none says how to make one", async () => {
    const page = await render(<ProjectPage projectId="p1" />, { backend: teamBackend() });
    const section = [...page.querySelectorAll("section")].find((element) => element.querySelector("h2")?.textContent === "Mockups")!;
    expect(text(section.querySelector(":scope > p.note")!)).toBe("newest first");
    const [row] = rows(page, "Mockups");
    expect(row!.querySelector("a.row-link")?.getAttribute("href")).toBe("/projects/p1/mockups/m1");
    // Its own thread and the comment added to it: as many as its page lists.
    expect(parts(row!)).toEqual(["Bigger buy button", "Dana Park · /pricing · Production · 2 comments · 4h"]);
    const none = await render(<ProjectPage projectId="p1" />, { backend: teamBackend({ mockupList: { p1: { status: "ready", data: [] } } }) });
    expect(text(none)).toContain("No mockups yet. Open the site and press M to make one.");
    const older = await render(<ProjectPage projectId="p1" />, { backend: teamBackend({ mockups: false }) });
    expect([...older.querySelectorAll("h2")].map((heading) => heading.textContent)).toEqual(["Comments"]);
  });
});

describe("a mockup's page", () => {
  const backend = (extra: Parameters<typeof fakeBackend>[0] = {}) => teamBackend({ mockupDetail: { m1: { status: "ready", data: detail() } }, mockupCopies: { s1: "<p>Copy</p>", s2: "<p>Phone</p>" }, ...extra });

  test("the copy's frame is sandboxed without scripts from its first render, and the copy closest to the window's width loads", async () => {
    const originalWidth = window.innerWidth;
    try {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1280 });
      const desktop = backend();
      const page = await render(<MockupPage projectId="p1" mockupId="m1" />, { backend: desktop });
      const frame = page.querySelector("iframe")!;
      expect(frame.getAttribute("sandbox")).toBe("allow-same-origin");
      expect(frame.getAttribute("title")).toBe("Page copy: Bigger buy button");
      expect(desktop.calls.filter((call) => call.name === "loadMockupCopy").map((call) => call.args)).toEqual([["s1"]]);
      expect(page.querySelector("h1")?.textContent).toBe("Bigger buy button");
      expect(page.querySelector<HTMLAnchorElement>("a.sites-back")?.getAttribute("href")).toBe("/projects/p1");
      expect(document.title).toBe("Mockup · Critiqs");

      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 420 });
      const mobile = backend();
      await render(<MockupPage projectId="p1" mockupId="m1" />, { backend: mobile });
      expect(mobile.calls.filter((call) => call.name === "loadMockupCopy").map((call) => call.args)).toEqual([["s2"]]);
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: originalWidth });
    }
  });

  test("Original and Mockup switch the view; a width picker shows when there are several copies", async () => {
    const page = await render(<MockupPage projectId="p1" mockupId="m1" />, { backend: backend() });
    const views = page.querySelector("[role='group'][aria-label='View']")!;
    expect([...views.querySelectorAll("button")].map((choice) => [choice.textContent, choice.getAttribute("aria-pressed")])).toEqual([
      ["Original", "false"],
      ["Mockup", "true"],
    ]);
    await click(button(views, "Original"));
    expect(button(views, "Original")?.getAttribute("aria-pressed")).toBe("true");
    expect(page.querySelector(".workspace-tools .ds-select")).not.toBeNull();
    const single = await render(<MockupPage projectId="p1" mockupId="m1" />, { backend: backend({ mockupDetail: { m1: { status: "ready", data: detail({ snapshots: [detail().snapshots[0]!] }) } } }) });
    expect(single.querySelector(".workspace-tools .ds-select")).toBeNull();
  });

  test("its comments: its own thread, then the comments added to it; Open on the site opens its thread there", async () => {
    const page = await render(<MockupPage projectId="p1" mockupId="m1" />, { backend: backend() });
    expect(rows(page, "Comments").map((row) => row.querySelector(".row-link")?.textContent)).toEqual(["Make it bigger", "The total is wrong"]);
    const open = [...page.querySelectorAll<HTMLAnchorElement>(".project-actions a")].find((link) => link.textContent === "Open on acme.com")!;
    expect([open.getAttribute("href"), open.target, open.rel]).toEqual(["https://acme.com/pricing?critiqs=t4", "_blank", "noopener noreferrer"]);
  });

  test("its comments come with the mockup: the page reads no other comments of the project", async () => {
    const tester = backend();
    await render(<MockupPage projectId="p1" mockupId="m1" />, { backend: tester });
    expect(tester.calls.some((call) => call.name === "useThreads")).toBe(false);
  });

  test("on an older backend, the comments added to it are found among the project's; while they load or when they fail, it says so, never only its own as if complete", async () => {
    const { linkedThreads: _ignored, ...older } = detail();
    const of = (threads: Parameters<typeof fakeBackend>[0] extends infer O ? O extends { threads?: infer T } ? T : never : never) => backend({ mockupDetail: { m1: { status: "ready", data: older as MockupDetail } }, threads });
    const ready = await render(<MockupPage projectId="p1" mockupId="m1" />, { backend: of({ p1: { status: "ready", data: THREADS } }) });
    expect(rows(ready, "Comments").map((row) => row.querySelector(".row-link")?.textContent)).toEqual(["Make it bigger", "The total is wrong"]);
    const loading = await render(<MockupPage projectId="p1" mockupId="m1" />, { backend: of({}) });
    expect(rows(loading, "Comments")).toHaveLength(0);
    expect(text([...loading.querySelectorAll("section")].find((element) => element.querySelector("h2")?.textContent === "Comments")!)).toContain("Loading");
    const failed = await render(<MockupPage projectId="p1" mockupId="m1" />, { backend: of({ p1: { status: "error", code: "error", message: "Offline" } }) });
    const section = [...failed.querySelectorAll("section")].find((element) => element.querySelector("h2")?.textContent === "Comments")!;
    expect(rows(failed, "Comments")).toHaveLength(0);
    expect(section.querySelector("[role='alert']")?.textContent).toContain("The comments added to this mockup couldn't load: Offline");
    expect(button(section, "Try again")).not.toBeUndefined();
  });

  test("a mockup made on a shared build opens the build through its review link, never the project's site at the build's path; without one it says why", async () => {
    const onBuild = detail({ source: { ...MOCKUP.source, url: "https://baaaaaaaaaaaaaaaaaaaa.build.invalid/only-on-preview" } });
    const linked = backend({ mockupDetail: { m1: { status: "ready", data: onBuild } }, siteReviewLink: async () => "http://localhost/r/abcdefghijklmnopqrstuvwxyz#/only-on-preview" });
    const page = await render(<MockupPage projectId="p1" mockupId="m1" />, { backend: linked });
    await settle();
    expect(linked.calls.filter((call) => call.name === "siteReviewLink").map((call) => call.args)).toEqual([["p1", "https://baaaaaaaaaaaaaaaaaaaa.build.invalid", "/only-on-preview"]]);
    expect([...page.querySelectorAll<HTMLAnchorElement>(".project-actions a")].map((link) => [link.textContent, link.getAttribute("href"), link.target, link.rel])).toEqual([
      ["Open the shared build", "http://localhost/r/abcdefghijklmnopqrstuvwxyz#/only-on-preview", "_blank", "noopener noreferrer"],
    ]);
    const none = await render(<MockupPage projectId="p1" mockupId="m1" />, { backend: backend({ mockupDetail: { m1: { status: "ready", data: onBuild } } }) });
    await settle();
    expect(none.querySelectorAll(".project-actions a")).toHaveLength(0);
    expect(text(none)).toContain("This mockup was made on a shared build, which only its review link opens.");
    expect(none.innerHTML).not.toContain("acme.com/only-on-preview");
  });

  test("a shared build's link that can't be read says so with Try again, never that the build ended; only the backend's answer that there is no link does", async () => {
    const onBuild = detail({ source: { ...MOCKUP.source, url: "https://baaaaaaaaaaaaaaaaaaaa.build.invalid/only-on-preview" } });
    let answer: () => Promise<string | null> = async () => {
      throw new Error("Offline");
    };
    const tester = backend({ mockupDetail: { m1: { status: "ready", data: onBuild } }, siteReviewLink: () => answer() });
    const page = await render(<MockupPage projectId="p1" mockupId="m1" />, { backend: tester });
    await settle();
    expect(page.querySelector("[role='alert']")?.textContent).toContain("The shared build's link couldn't be read");
    expect(text(page)).not.toContain("no longer shared");
    answer = async () => "http://localhost/r/abcdefghijklmnopqrstuvwxyz#/only-on-preview";
    await click(button(page.querySelector("[role='alert']")!, "Try again"));
    await settle();
    expect([...page.querySelectorAll(".project-actions a")].map((link) => link.textContent)).toEqual(["Open the shared build"]);
    expect(page.querySelector("[role='alert']")).toBeNull();
    // The backend's answer that the person may not have one is an answer, as is no link.
    for (const refusal of [async () => null, async () => Promise.reject(Object.assign(new Error("Not found"), { data: { code: "not-found", message: "This project does not exist" } }))]) {
      const ended = await render(<MockupPage projectId="p1" mockupId="m1" />, { backend: backend({ mockupDetail: { m1: { status: "ready", data: onBuild } }, siteReviewLink: refusal }) });
      await settle();
      expect(text(ended)).toContain("The build is no longer shared");
      expect([...ended.querySelectorAll("[role='alert']")].map((alert) => alert.textContent)).toEqual([]);
    }
  });

  test("a mockup of another project, one that doesn't exist, and someone outside the team all get the same answer", async () => {
    for (const tester of [
      backend({ mockupDetail: { m1: { status: "ready", data: detail({ projectId: "p2" }) } } }),
      backend({ mockupDetail: { m1: { status: "error", code: "not-found", message: "" } } }),
      backend({ projectSites: {} }),
    ]) {
      const page = await render(<MockupPage projectId="p1" mockupId="m1" />, { backend: tester });
      expect(page.querySelector("h1")?.textContent).toBe("This mockup isn't available");
      expect(page.querySelector("iframe")).toBeNull();
      expect(tester.calls.some((call) => call.name === "loadMockupCopy")).toBe(false);
    }
  });
});

describe("the mockup page's headers", () => {
  const host = readHostConfig();
  const mockupPaths = ["/projects/p1/mockups/m1", "/projects/p1/mockups/m1/", "/projects/k57%2Fx/mockups/m%201"];

  test("every path the app shows a mockup at gets the policy from the dev server, the preview server and the website's host", () => {
    for (const path of mockupPaths) {
      expect(routeOf(path).page).toBe("mockup");
      expect(mockupHeadersFor(path)).toEqual({ "Content-Security-Policy": mockupPagePolicy() });
      expect(mockupHeadersFor(`${path}?x=1`)).toEqual({ "Content-Security-Policy": mockupPagePolicy() });
      expect(reviewHeadersFor(path, undefined)).toBeNull();
    }
    for (const path of ["/projects/p1/mockups/m1", "/projects/p1/mockups/m1/"].map((path) => path.replace(/\/$/, ""))) {
      expect(rewriteFor(host, path)).toBe("/app");
      const sent = headerRules(host, path);
      expect(sent.get("content-security-policy")?.value).toBe(mockupPagePolicy());
      expect(sent.get("content-security-policy")?.sources).toHaveLength(1);
    }
  });

  test("no other page gets it, the insights page included", () => {
    for (const path of ["/projects", "/projects/p1", "/projects/p1/mockups", "/projects/p1/mockups/m1/more", "/start", "/t/abc"]) {
      expect(routeOf(path).page).not.toBe("mockup");
      expect(MOCKUP_PATH.test(path)).toBe(false);
      expect(headerRules(host, path).has("content-security-policy")).toBe(false);
    }
    expect(rewriteFor(host, "/projects/p1")).toBe("/app");
  });

  test("scripts only from the website, no plugins, form posts or framing; the dev server alone also runs its inline refresh preamble", () => {
    const policy = Object.fromEntries(mockupPagePolicy().split("; ").map((directive) => [directive.split(" ")[0], directive.split(" ").slice(1)]));
    expect(policy["default-src"]).toEqual(["'self'"]);
    expect(policy["script-src"]).toEqual(["'self'"]);
    expect(policy["object-src"]).toEqual(["'none'"]);
    expect(policy["form-action"]).toEqual(["'none'"]);
    expect(policy["frame-ancestors"]).toEqual(["'none'"]);
    expect(policy["frame-src"]).toBeUndefined();
    expect(mockupPagePolicy(true)).toBe(mockupPagePolicy().replace("script-src 'self'", "script-src 'self' 'unsafe-inline'"));
  });
});

import { afterEach, beforeEach, expect, test } from "bun:test";
import type { OrganizationSummary, ProjectInfo, ProjectSite, WorkspaceProject } from "@critiqs/core";
import type { NewProject, ReviewLinkSummary } from "../src/backend.ts";
import { readHostConfig, rewriteFor } from "../../../site-src/host-rules.ts";
import { routeOf } from "../src/route.ts";
import { Workspace } from "../src/ui/Workspace.tsx";
import { act } from "react";
import { button, click, fakeAuth, fakeBackend, fakeClipboard, labelled, refusingClipboard, reload, render, rerender, settle, text, type } from "./render.tsx";

// The workspace at /workspace: paste a link to land on its review page, or
// pick up a project below, with its open and unread comments.

const EXTENSION = "https://chromewebstore.google.com/detail/critiqs";
const LIVE = { version: 1, live: true, builds: false, allowCritiqs: false };
const HOUR = 3_600_000;

let assigned: string[] = [];
const realLocation = window.location;
beforeEach(() => {
  assigned = [];
  localStorage.clear();
  Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, origin: "https://critiqs.app", assign: (url: string) => void assigned.push(url) } });
});
afterEach(() => {
  Object.defineProperty(window, "location", { configurable: true, value: realLocation });
});

const org = (id: string, name: string, home = false): OrganizationSummary => ({ id, name, role: "admin", home }) as OrganizationSummary;

function project(id: string, overrides: Partial<WorkspaceProject> = {}): WorkspaceProject {
  return { _id: id, name: id, tags: [], createdAt: 0, reviewUrl: null, isOwner: true, lastActivityAt: null, ...overrides };
}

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

/** A row as people read it: its name and details. */
const rowParts = (row: Element) => [row.querySelector(".workspace-row-name")?.textContent, text(row.querySelector(".note")!)];
/** A row's Open review, the button that opens its review on the default site; null when the row opens nothing. */
const opener = (row: Element) => row.querySelector<HTMLButtonElement>("button.workspace-row-open");
const moreButton = (row: Element) => button(row, /^More actions for /);
/** The chevron beside Open review, listing the sites to open; missing with one site or none. */
const sitesButton = (row: Element) => button(row, /^Choose a site for /);
/** The items of the menu open in `scope`, as people read them. */
const menuItems = (scope: ParentNode) => [...scope.querySelectorAll(".menu .menu-item")].map((item) => text(item));
/** What a menu offers, read with the menu open, which then closes; empty with no button. */
async function itemsOf(row: Element, toggle: HTMLButtonElement | undefined): Promise<string[]> {
  if (toggle === undefined) return [];
  await click(toggle);
  const items = menuItems(row);
  await click(toggle);
  return items;
}
/** What a row's More menu offers. */
const moreItems = (row: Element) => itemsOf(row, moreButton(row));
/** The sites Open review's chevron lists. */
const siteItems = (row: Element) => itemsOf(row, sitesButton(row));
const OUTSIDE = "Open site outside Critiqs";
/** Chooses `label` in a row's More menu. */
async function choose(row: Element, label: string) {
  await click(moreButton(row));
  await click([...row.querySelectorAll(".menu .menu-item")].find((item) => text(item) === label));
}
const names = (backend: ReturnType<typeof fakeBackend>) => backend.calls.map((call) => call.name).filter((name) => name !== "syncReviewer");
const creates = (backend: ReturnType<typeof fakeBackend>) => backend.calls.filter((call) => call.name === "createProject").map((call) => call.args[0] as NewProject);

/** Opens Add, unless its dialog is open, and asks for `value`'s review. */
async function openAdd(page: Element) {
  if (page.querySelector("[role='dialog']") === null) await click(button(page, "Add"));
}

async function paste(page: Element, value: string) {
  await openAdd(page);
  await type(labelled(page, "Prototype link"), value);
  await click(button(page, "Add and review"));
  await settle();
  await settle();
}

function workspaceBackend(overrides: Parameters<typeof fakeBackend>[0] = {}) {
  return fakeBackend({
    workspace: true,
    reviewLinks: LIVE,
    organizations: [org("o1", "Acme", true)],
    workspaceState: { status: "ready", data: { projects: [], complete: true } },
    createReviewLink: async () => ({ linkId: "new" as never, key: "k", url: "https://critiqs.app/r/newkey", status: "checking" as const }),
    ...overrides,
  });
}

test("/projects is the Projects page, /workspace still opens it, and every other page still resolves", () => {
  expect(routeOf("/projects")).toEqual({ page: "projects" });
  expect(routeOf("/projects/")).toEqual({ page: "projects" });
  expect(routeOf("/workspace")).toEqual({ page: "projects" });
  expect(routeOf("/workspace/")).toEqual({ page: "projects" });
  expect(routeOf("/projects/more")).toEqual({ page: "start" });
  expect(routeOf("/workspace/more")).toEqual({ page: "start" });
  expect(routeOf("/start")).toEqual({ page: "start" });
  expect(routeOf("/r/abcdefghijklmnopqrstuvwxyz")).toEqual({ page: "review", key: "abcdefghijklmnopqrstuvwxyz" });
  expect(routeOf("/review-links/p1")).toEqual({ page: "review-links", projectId: "p1" });
  expect(routeOf("/t", "", "#key")).toEqual({ page: "thread", key: "key" });
  expect(routeOf("/t/key")).toEqual({ page: "thread", key: "key" });
  expect(routeOf("/setup/s1")).toEqual({ page: "setup", id: "s1" });
  expect(routeOf("/allow-critiqs")).toEqual({ page: "allow-critiqs", projectId: null, origin: null });
});

test("the website's host serves /projects and /workspace from the app", () => {
  const host = readHostConfig();
  expect(rewriteFor(host, "/projects")).toBe("/app");
  expect(rewriteFor(host, "/workspace")).toBe("/app");
});

test("signed out, it asks to sign in and points newcomers to Get started", async () => {
  const backend = workspaceBackend();
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend, auth: fakeAuth(null) });
  expect(page.querySelector("h1")?.textContent).toBe("Projects");
  expect(text(page)).toContain("Sign in to see your projects and their comments.");
  expect(button(page, "Sign in with email")).toBeDefined();
  expect(page.querySelector("a[href='/start']")?.textContent).toBe("Get started");
  expect(document.title).toBe("Projects · Critiqs");
  expect(names(backend)).toEqual([]);
});

test("Add, the page's one primary action, opens a dialog asking for the prototype's link; Escape closes it", async () => {
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend: workspaceBackend() });
  const add = button(page, "Add")!;
  expect(add.className).toContain("primary");
  expect(page.querySelector("[role='dialog']")).toBeNull();
  await click(add);
  const dialog = page.querySelector("[role='dialog']")!;
  expect(dialog.querySelector("h3")?.textContent).toBe("Add a project");
  expect(document.activeElement).toBe(labelled(page, "Prototype link")!);
  // Inside the dialog, Add and review is the one primary button.
  expect([...dialog.querySelectorAll(".btn.primary")].map((primary) => primary.textContent)).toEqual(["Add and review"]);
  await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  expect(page.querySelector("[role='dialog']")).toBeNull();
  await click(button(page, "Add"));
  await click(button(page.querySelector("[role='dialog']")!, "Close"));
  expect(page.querySelector("[role='dialog']")).toBeNull();
});

test("while Add is open the page behind it is inert, so focus can't leave the dialog; closing it gives the page and focus back to Add", async () => {
  const backend = workspaceBackend({ workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/" })], complete: true } } });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  const add = button(page, "Add")!;
  add.focus();
  await click(add);
  const dialog = page.querySelector("[role='dialog']")!;
  const behind = [add, opener(page.querySelector(".workspace-list li")!)!, ...[...page.querySelectorAll("input")].filter((field) => !dialog.contains(field))];
  expect(behind.length).toBeGreaterThan(2);
  for (const element of behind) expect(element.closest("[inert]")).not.toBeNull();
  expect(dialog.closest("[inert]")).toBeNull();
  await click(button(dialog, "Close"));
  expect(document.querySelector("[inert]")).toBeNull();
  expect(document.activeElement).toBe(add);
});

test("closing Add while its review link is on the way opens nothing", async () => {
  const pending = Promise.withResolvers<string>();
  const backend = workspaceBackend({
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/" })], complete: true } },
    listReviewLinks: async () => [link({})],
    copyReviewLink: () => pending.promise,
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  await paste(page, "https://acme.com/");
  expect(button(page, "Opening…")?.disabled).toBe(true);
  await click(button(page.querySelector("[role='dialog']")!, "Close"));
  await act(async () => pending.resolve("https://critiqs.app/r/late"));
  await settle();
  expect(assigned).toEqual([]);
});

test("closing Add while a new project is being created, then adding the same link again, resends it under the same key", async () => {
  const pending = Promise.withResolvers<string>();
  const backend = workspaceBackend({ createKeys: true, createProject: () => pending.promise });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  await paste(page, "https://brand-new.example/");
  expect(button(page, "Creating…")).toBeDefined();
  await click(button(page.querySelector("[role='dialog']")!, "Close"));
  await paste(page, "https://brand-new.example/");
  const keys = creates(backend).map((sent) => sent.idempotencyKey);
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
});

test("an invalid link says so in words, and calls nothing", async () => {
  const backend = workspaceBackend();
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  await paste(page, "not a link");
  expect(page.querySelector("[role='alert']")?.textContent).toBe("Enter a web address, such as https://your-prototype.com.");
  expect(names(backend)).toEqual([]);
});

test("a new link, in the only organization: creates the project and opens its review page", async () => {
  const backend = workspaceBackend({ createKeys: true });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  await paste(page, "acme.vercel.app/pricing");
  expect(creates(backend)).toEqual([
    { name: "acme", reviewUrl: "https://acme.vercel.app/pricing", organizationId: "o1", answers: {}, stack: null, idempotencyKey: expect.stringMatching(/^[0-9a-f]{32}$/) as unknown as string },
  ]);
  expect(names(backend)).toEqual(["findProjectsForOrigin", "createProject", "listReviewLinks", "createReviewLink"]);
  expect(backend.calls.find((call) => call.name === "findProjectsForOrigin")?.args).toEqual(["https://acme.vercel.app"]);
  expect(backend.calls.find((call) => call.name === "createReviewLink")?.args.slice(0, 2)).toEqual(["k57abcdefghijklmnop", "https://acme.vercel.app/pricing"]);
  expect(assigned).toEqual(["https://critiqs.app/r/newkey"]);
});

test("in two organizations, it asks which one, home first, and creates in the one chosen", async () => {
  const backend = workspaceBackend({ organizations: [org("o1", "Acme"), org("o2", "Client work", true)] });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  await paste(page, "https://acme.com/");
  expect(creates(backend)).toEqual([]);
  const select = [...page.querySelectorAll(".workspace-paste .ds-select")][0];
  expect(select?.textContent).toBe("Client work");
  await click(select);
  await click([...document.querySelectorAll("[role='menuitemradio']")].find((item) => item.textContent?.includes("Acme")));
  await click(button(page, "Create and review"));
  await settle();
  await settle();
  expect(creates(backend).map((sent) => sent.organizationId)).toEqual(["o1"]);
  expect(assigned).toEqual(["https://critiqs.app/r/newkey"]);
});

test("a plan's limit shows in words", async () => {
  const limit = Object.assign(new Error("[CONVEX] Uncaught"), { data: { code: "limit", message: "Your plan includes 3 projects." } });
  const backend = workspaceBackend({ createProject: async () => Promise.reject(limit) });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  await paste(page, "https://acme.com/");
  expect(page.querySelector("[role='alert']")?.textContent).toContain("Your plan includes 3 projects.");
  expect(assigned).toEqual([]);
});

test("one matching project the person owns: opens its active link at the pasted path, creating nothing", async () => {
  const backend = workspaceBackend({
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/" })], complete: true } },
    listReviewLinks: async () => [link({ linkId: "l9", startPath: "/" })],
    copyReviewLink: async () => "https://critiqs.app/r/oldkey",
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  await paste(page, "https://acme.com/pricing");
  expect(names(backend)).toEqual(["findProjectsForOrigin", "listReviewLinks", "copyReviewLink"]);
  expect(assigned).toEqual(["https://critiqs.app/r/oldkey#/pricing"]);
});

test("a member's project: says only owners make its link, with the prototype, and asks for no links", async () => {
  const member = { ...project("p2", { reviewUrl: "https://acme.com/" }), isOwner: false } satisfies ProjectInfo;
  const backend = workspaceBackend({ findProjectsForOrigin: async () => ({ status: "found", project: member }) });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  await paste(page, "https://acme.com/");
  expect(text(page)).toContain("Only this project's owners can make its review link.");
  const prototype = [...page.querySelectorAll(".workspace-paste a")].find((anchor) => anchor.textContent === "Open prototype");
  expect(prototype?.getAttribute("href")).toBe("https://acme.com/");
  expect(prototype?.getAttribute("rel")).toBe("noreferrer noopener");
  expect(names(backend)).toEqual(["findProjectsForOrigin"]);
  expect(assigned).toEqual([]);
});

test("several matching projects ask which; picking one opens it", async () => {
  const backend = workspaceBackend({
    workspaceState: { status: "ready", data: { projects: [project("Marketing", { reviewUrl: "https://acme.com/" }), project("Checkout", { reviewUrl: "https://acme.com/cart" })], complete: true } },
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  await paste(page, "https://acme.com/");
  expect(text(page)).toContain("Which project?");
  expect(button(page, /^New project/)).toBeDefined();
  await click(button(page, /^Checkout/));
  await settle();
  await settle();
  expect(backend.calls.find((call) => call.name === "listReviewLinks")?.args).toEqual(["Checkout"]);
  expect(assigned).toEqual(["https://critiqs.app/r/newkey"]);
});

test("a local address creates the project, then offers the extension and the install steps instead of a link", async () => {
  const backend = workspaceBackend();
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  await paste(page, "localhost:3000");
  expect(text(page)).toContain("This address only opens on your computer, so it can't open here.");
  const hrefs = Object.fromEntries([...page.querySelectorAll(".workspace-paste a")].map((anchor) => [anchor.textContent, anchor.getAttribute("href")]));
  expect(hrefs).toEqual({ "Get the extension": EXTENSION, "Install Critiqs": "https://critiqs.app/setup/k57abcdefghijklmnop", "Open prototype": "http://localhost:3000/" });
  expect(names(backend)).toEqual(["findProjectsForOrigin", "createProject"]);
  expect(creates(backend)[0]?.reviewUrl).toBe("http://localhost:3000/");
});

test("on a deployment without live links, a public address is sent elsewhere too", async () => {
  const backend = workspaceBackend({ reviewLinks: null, workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/" })], complete: true } } });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  await paste(page, "https://acme.com/");
  expect(text(page)).toContain("Review links aren't set up on this deployment.");
  expect(names(backend)).toEqual(["findProjectsForOrigin"]);
});

test("each row shows its address, open and unread comments, and last activity; members get no owner actions", async () => {
  const now = Date.now();
  const backend = workspaceBackend({
    workspaceState: {
      status: "ready",
      data: {
        projects: [
          project("p1", { name: "Checkout", reviewUrl: "https://acme.com/cart", lastActivityAt: now - 3 * HOUR }),
          project("p2", { name: "Docs", reviewUrl: null, lastActivityAt: now - 5 * HOUR }),
          project("p3", { name: "Partner site", reviewUrl: "https://partner.com/", isOwner: false, lastActivityAt: now - 2 * HOUR }),
          project("p4", { name: "Fresh", reviewUrl: "https://fresh.dev/" }),
        ],
        complete: true,
      },
    },
    activity: { p1: { status: "ready", data: { open: 3, unread: 1, partial: false } }, p3: { status: "ready", data: { open: 0, unread: 0, partial: false } }, p4: { status: "ready", data: { open: 0, unread: 0, partial: false } } },
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  const rows = [...page.querySelectorAll(".workspace-row")];
  expect(rows.map(rowParts)).toEqual([
    ["Checkout", "acme.com · 3 open · 1 unread · 3h"],
    // Counts still loading: the row shows without them.
    ["Docs", "No address yet · 5h"],
    ["Partner site", "partner.com · No open comments · 2h"],
    // No comments yet says only that.
    ["Fresh", "fresh.dev · No comments yet"],
  ]);
  // A row with a review to open opens it; one without (no address, or a member's project on a backend without sites) opens nothing.
  expect(rows.map((row) => opener(row) !== null)).toEqual([true, false, false, true]);
  expect(moreButton(rows[0]!)?.getAttribute("aria-label")).toBe("More actions for Checkout");
  expect(await moreItems(rows[0]!)).toEqual(["Copy review link", "Manage review links", OUTSIDE]);
  expect(await moreItems(rows[1]!)).toEqual(["Manage review links"]);
  expect(await moreItems(rows[2]!)).toEqual([OUTSIDE]);
  expect(await moreItems(rows[3]!)).toEqual(["Copy review link", "Manage review links", OUTSIDE]);
});

test("More's links: Manage review links on this tab, Open site outside Critiqs in a new one with no referrer", async () => {
  const backend = workspaceBackend({ workspaceState: { status: "ready", data: { projects: [project("p 1", { reviewUrl: "https://acme.com/cart" })], complete: true } } });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  const more = moreButton(page.querySelector(".workspace-row")!);
  await click(more);
  const links = Object.fromEntries([...page.querySelectorAll<HTMLAnchorElement>(".menu a.menu-item")].map((anchor) => [anchor.textContent, [anchor.getAttribute("href"), anchor.target, anchor.rel]]));
  expect(links).toEqual({ "Manage review links": ["/review-links/p%201", "", ""], [OUTSIDE]: ["https://acme.com/cart", "_blank", "noreferrer noopener"] });
  // Following a link closes the menu.
  await click(page.querySelector(".menu a.menu-item[target]"));
  expect(more?.getAttribute("aria-expanded")).toBe("false");
});

test("counts past what was counted say so with +", async () => {
  const backend = workspaceBackend({
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/", lastActivityAt: Date.now() - HOUR })], complete: false } },
    activity: { p1: { status: "ready", data: { open: 100, unread: 40, partial: true } } },
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  expect(text(page)).toContain("100+ open · 40+ unread");
  expect(text(page)).toContain("Some projects aren't shown.");
});

test("search filters by name or address; nothing found says so", async () => {
  const backend = workspaceBackend({
    workspaceState: { status: "ready", data: { projects: [project("p1", { name: "Checkout", reviewUrl: "https://acme.com/" }), project("p2", { name: "Docs", reviewUrl: "https://docs.example.org/" })], complete: true } },
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  const search = page.querySelector("input[type='search']");
  await type(search, "EXAMPLE");
  expect([...page.querySelectorAll(".workspace-row-name")].map((name) => name.textContent)).toEqual(["Docs"]);
  await type(search, "check");
  expect([...page.querySelectorAll(".workspace-row-name")].map((name) => name.textContent)).toEqual(["Checkout"]);
  await type(search, "zzz");
  expect(text(page)).toContain("No projects match “zzz”.");
});

test("in several organizations, rows group under each one's name, and one organization can be chosen", async () => {
  const organizations = [org("o1", "Acme", true), org("o2", "Client work")];
  const inOrg = (id: string, name: string) => ({ organization: { id, name, role: "admin" as const } });
  const backend = workspaceBackend({
    organizations,
    workspaceState: {
      status: "ready",
      data: { projects: [project("p1", { name: "Client app", ...inOrg("o2", "Client work") }), project("p2", { name: "Checkout", ...inOrg("o1", "Acme") }), project("p3", { name: "Old one" })], complete: true },
    },
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  const groups = () => [...page.querySelectorAll(".workspace-group-label")].map((label) => label.textContent);
  expect(groups()).toEqual(["Acme", "Client work", "Other projects"]);
  const filter = page.querySelector(".workspace-tools .ds-select");
  expect(filter?.textContent).toBe("All organizations");
  await click(filter);
  await click([...document.querySelectorAll("[role='menuitemradio']")].find((item) => item.textContent?.includes("Client work")));
  expect(groups()).toEqual([]);
  expect([...page.querySelectorAll(".workspace-row-name")].map((name) => name.textContent)).toEqual(["Client app"]);
});

test("Copy link gets the project's link, or makes one, and copies it", async () => {
  const clipboard = fakeClipboard();
  const backend = workspaceBackend({ workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/" })], complete: true } } });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  await choose(page.querySelector(".workspace-row")!, "Copy review link");
  await settle();
  expect(names(backend)).toEqual(["listReviewLinks", "createReviewLink"]);
  expect(clipboard.text).toBe("https://critiqs.app/r/newkey");
  expect(page.querySelector(".workspace-row [role='status']")?.textContent).toBe("Review link copied");
});

test("Open review on a row with a local address says why, with the install steps", async () => {
  const backend = workspaceBackend({ workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "http://localhost:3000/" })], complete: true } } });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  const row = page.querySelector(".workspace-row")!;
  expect(await moreItems(row)).not.toContain("Copy review link");
  await click(opener(row));
  expect(text(page.querySelector(".workspace-row")!)).toContain("This address only opens on your computer, so it can't open here.");
  expect(page.querySelector(".workspace-row a[href$='/setup/p1']")?.textContent).toBe("Install Critiqs");
  expect(names(backend)).toEqual([]);
});

test("an older backend lists the person's own projects, without counts or activity", async () => {
  const mine = [{ _id: "p1", name: "Checkout", tags: [], createdAt: 0, reviewUrl: "https://acme.com/", isOwner: true } satisfies ProjectInfo];
  const backend = fakeBackend({ workspace: false, reviewLinks: LIVE, organizations: [org("o1", "Acme", true)], mine });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  const row = page.querySelector(".workspace-row")!;
  expect(rowParts(row)).toEqual(["Checkout", "acme.com"]);
  expect(opener(row)).not.toBeNull();
  expect(await moreItems(row)).toEqual(["Copy review link", "Manage review links", OUTSIDE]);
});

test("no projects yet: says so and offers Add", async () => {
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend: workspaceBackend() });
  const empty = page.querySelector(".workspace-empty")!;
  expect(text(empty)).toContain("No projects yet. Add a prototype's link to start reviewing it.");
  await click(button(empty, "Add"));
  expect(page.querySelector("[role='dialog']")?.getAttribute("aria-label")).toBe("Add a project");
});

// Found in review: each case below failed before its fix.

test("a pasted Critiqs review link opens as it is and never becomes a project's address", async () => {
  const backend = workspaceBackend();
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  const review = `https://critiqs.app/r/${"a".repeat(26)}#/pricing`;
  await paste(page, review);
  expect(assigned).toEqual([review]);
  expect(creates(backend)).toEqual([]);
  await paste(page, "https://critiqs.app/workspace");
  expect(text(page)).toContain("That's a Critiqs page. Paste your prototype's link.");
  expect(creates(backend)).toEqual([]);
});

test("an answer that arrives after signing out opens nothing, from the paste bar or a row", async () => {
  for (const source of ["paste", "row"] as const) {
    assigned = [];
    const pending = Promise.withResolvers<string>();
    const backend = workspaceBackend({
      workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/" })], complete: true } },
      listReviewLinks: async () => [link({})],
      copyReviewLink: () => pending.promise,
    });
    const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
    if (source === "paste") await paste(page, "https://acme.com/");
    else await click(opener(page.querySelector(".workspace-row")!));
    await settle();
    await rerender(<Workspace extensionUrl={EXTENSION} />, { backend, auth: fakeAuth(null) });
    await act(async () => pending.resolve("https://critiqs.app/r/late"));
    await settle();
    expect(assigned).toEqual([]);
  }
});

test("a retried project create after a lost answer sends the same key, so nothing is made twice", async () => {
  const projectKeys: (string | undefined)[] = [];
  const failing = workspaceBackend({
    createKeys: true,
    createProject: async (created: NewProject) => {
      projectKeys.push(created.idempotencyKey);
      throw new Error("Response lost");
    },
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend: failing });
  await paste(page, "https://acme.com/");
  await click(button(page, "Add and review"));
  await settle();
  await settle();
  expect(projectKeys).toHaveLength(2);
  expect(new Set(projectKeys).size).toBe(1);
});

test("a retried review link after a lost answer sends the same request key", async () => {
  const linkKeys: string[] = [];
  const linkless = workspaceBackend({
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/" })], complete: true } },
    listReviewLinks: async () => [],
    createReviewLink: async (_projectId: string, _address: string, requestKey: string) => {
      linkKeys.push(requestKey);
      throw new Error("Response lost");
    },
  });
  const again = await render(<Workspace extensionUrl={EXTENSION} />, { backend: linkless });
  await paste(again, "https://acme.com/");
  await click(button(again, "Add and review"));
  await settle();
  await settle();
  expect(linkKeys).toHaveLength(2);
  expect(new Set(linkKeys).size).toBe(1);
});

test("an address the backend says to ask about asks even for one project, with New project", async () => {
  const local = project("p1", { reviewUrl: "http://localhost:3000/" });
  const backend = workspaceBackend({
    workspaceState: { status: "ready", data: { projects: [local], complete: true } },
    findProjectsForOrigin: async () => ({ status: "choose" as const, projects: [local] }),
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  await paste(page, "http://localhost:3000/");
  expect(text(page)).toContain("Which project?");
  expect(button(page, /^New project/)).toBeDefined();
});

test("the organization choice takes focus when Review opens it", async () => {
  const backend = workspaceBackend({ organizations: [org("o1", "One", true), org("o2", "Two")] });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  await paste(page, "https://acme.com/");
  expect(document.activeElement?.classList.contains("ds-select")).toBe(true);
});

test("a row stuck opening starts over when the browser shows the page again from its cache", async () => {
  const backend = workspaceBackend({
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/" })], complete: true } },
    listReviewLinks: async () => [link({})],
    copyReviewLink: async () => "https://critiqs.app/r/key",
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  const row = page.querySelector(".workspace-row")!;
  await click(opener(row));
  await settle();
  expect(assigned).toHaveLength(1);
  expect(opener(row)?.disabled).toBe(true);
  const shown = new Event("pageshow");
  Object.defineProperty(shown, "persisted", { value: true });
  await act(async () => void window.dispatchEvent(shown));
  expect(opener(row)?.disabled).toBe(false);
});

test("a refused copy says so at once and offers the link selected, to copy by hand", async () => {
  refusingClipboard();
  const backend = workspaceBackend({
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/" })], complete: true } },
    listReviewLinks: async () => [link({})],
    copyReviewLink: async () => "https://critiqs.app/r/key",
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  await choose(page.querySelector(".workspace-row")!, "Copy review link");
  await settle();
  const notice = page.querySelector(".workspace-row [role='alert']");
  expect(notice?.textContent).toContain("Your browser didn't allow copying.");
  expect(page.querySelector<HTMLInputElement>(".workspace-row .copy-fallback input")?.value).toBe("https://critiqs.app/r/key");
});

test("after the tab leaves for one review page and comes back, an older answer opens nothing", async () => {
  const later = Promise.withResolvers<string>();
  const backend = workspaceBackend({
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/" }), project("p2", { reviewUrl: "https://beta.com/" })], complete: true } },
    listReviewLinks: async (projectId: string) => [link({ linkId: projectId, origin: projectId === "p1" ? "https://acme.com" : "https://beta.com" })],
    copyReviewLink: (linkId: string) => (linkId === "p1" ? Promise.resolve("https://critiqs.app/r/first") : later.promise),
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  const [first, second] = [...page.querySelectorAll(".workspace-row")].map(opener);
  await click(second);
  await click(first);
  await settle();
  expect(assigned).toEqual(["https://critiqs.app/r/first"]);
  const shown = new Event("pageshow");
  Object.defineProperty(shown, "persisted", { value: true });
  await act(async () => void window.dispatchEvent(shown));
  await act(async () => later.resolve("https://critiqs.app/r/late"));
  await settle();
  expect(assigned).toEqual(["https://critiqs.app/r/first"]);
});

test("a review link from the website the backend names opens directly from a preview on another origin", async () => {
  const backend = workspaceBackend();
  const page = await render(<Workspace extensionUrl={EXTENSION} website="https://critiqs.example" />, { backend });
  const review = `https://critiqs.example/r/${"b".repeat(26)}`;
  await paste(page, review);
  expect(assigned).toEqual([review]);
  expect(creates(backend)).toEqual([]);
});

test("a paste whose lookup is still pending opens nothing once a row's review has opened", async () => {
  const lookup = Promise.withResolvers<{ status: "none" }>();
  const backend = workspaceBackend({
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/" }), project("p2", { reviewUrl: "https://beta.com/" })], complete: true } },
    findProjectsForOrigin: () => lookup.promise,
    listReviewLinks: async (projectId: string) => [link({ linkId: projectId, origin: projectId === "p1" ? "https://acme.com" : "https://beta.com" })],
    copyReviewLink: async (linkId: string) => `https://critiqs.app/r/${linkId}`,
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  await openAdd(page);
  await type(labelled(page, "Prototype link"), "https://beta.com/");
  await click(button(page, "Add and review"));
  await click(opener(page.querySelector(".workspace-row")!));
  await settle();
  expect(assigned).toEqual(["https://critiqs.app/r/p1"]);
  await act(async () => lookup.resolve({ status: "none" }));
  await settle();
  await settle();
  expect(assigned).toEqual(["https://critiqs.app/r/p1"]);
});

test("after a request succeeds, the next one sends a new key, so a paused link's replacement is a new link", async () => {
  const keys: string[] = [];
  let paused = false;
  const backend = workspaceBackend({
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/" })], complete: true } },
    listReviewLinks: async () => (keys.length === 0 ? [] : [link({ linkId: "first", paused })]),
    copyReviewLink: async () => "https://critiqs.app/r/first",
    createReviewLink: async (_projectId: string, _address: string, requestKey: string) => {
      keys.push(requestKey);
      return { linkId: `l${keys.length}` as never, key: "k", url: `https://critiqs.app/r/made-${keys.length}`, status: "checking" as const };
    },
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  await paste(page, "https://acme.com/");
  expect(assigned).toEqual(["https://critiqs.app/r/made-1"]);
  paused = true;
  const shown = new Event("pageshow");
  Object.defineProperty(shown, "persisted", { value: true });
  await act(async () => void window.dispatchEvent(shown));
  await click(button(page, "Add and review"));
  await settle();
  await settle();
  expect(assigned).toEqual(["https://critiqs.app/r/made-1", "https://critiqs.app/r/made-2"]);
  expect(new Set(keys).size).toBe(2);
});

const SITES: ProjectSite[] = [
  { origin: "https://acme.com", name: "Production", primary: true, linked: true },
  { origin: "https://qa.acme.com", name: "QA", primary: false, linked: false },
  { origin: "https://admin.acme.com", name: null, primary: false, linked: true },
];
const OWNER_ITEMS = ["Copy review link", "Manage review links", OUTSIDE];

test("one site: the row opens it, with no list of sites beside Open review or in More", async () => {
  const backend = workspaceBackend({
    sites: true,
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/" })], complete: true } },
    projectSites: { p1: [SITES[0]!] },
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  const row = page.querySelector(".workspace-row")!;
  expect(rowParts(row)).toEqual(["p1", "acme.com · No comments yet"]);
  expect(opener(row)).not.toBeNull();
  expect(sitesButton(row)).toBeUndefined();
  expect(await moreItems(row)).toEqual(OWNER_ITEMS);
});

test("an owner's chevron beside Open review lists every site, primary first and marked; choosing one opens that site's link at the review address's path", async () => {
  const backend = workspaceBackend({
    sites: true,
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/app" })], complete: true } },
    projectSites: { p1: SITES },
    listReviewLinks: async () => [link({ linkId: "prod", origin: "https://acme.com", startPath: "/app" })],
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  expect(rowParts(page.querySelector(".workspace-row")!)).toEqual(["p1", "acme.com · No comments yet"]);
  // More no longer lists sites.
  expect(await moreItems(page.querySelector(".workspace-row")!)).toEqual(OWNER_ITEMS);
  const toggle = sitesButton(page)!;
  expect([toggle.getAttribute("aria-label"), toggle.getAttribute("aria-haspopup"), toggle.getAttribute("aria-expanded")]).toEqual(["Choose a site for p1", "menu", "false"]);
  await click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(menuItems(page)).toEqual(["Open on Production(default)", "Open on QA", "Open on admin.acme.com"]);

  await click([...page.querySelectorAll<HTMLElement>(".menu .menu-item")][1]);
  await settle();
  // QA has no link yet, so its owner makes one for the review address's path there.
  expect(names(backend)).toEqual(["listReviewLinks", "createReviewLink"]);
  expect(backend.calls.find((call) => call.name === "createReviewLink")?.args.slice(0, 2)).toEqual(["p1", "https://qa.acme.com/app"]);
  expect(assigned).toEqual(["https://critiqs.app/r/newkey"]);
  expect(page.querySelector(".menu")).toBeNull();
});

test("every item of More and of the list of sites starts with an icon", async () => {
  const backend = workspaceBackend({
    sites: true,
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/app" })], complete: true } },
    projectSites: { p1: SITES },
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  const row = page.querySelector(".workspace-row")!;
  const icons = async (toggle: HTMLButtonElement | undefined) => {
    await click(toggle);
    const items = [...row.querySelectorAll(".menu .menu-item")].map((item) => [text(item), item.firstElementChild?.tagName.toLowerCase()]);
    await click(toggle);
    return items;
  };
  expect(await icons(moreButton(row))).toEqual(OWNER_ITEMS.map((item) => [item, "svg"]));
  expect(await icons(sitesButton(row))).toEqual([
    ["Open on Production(default)", "svg"],
    ["Open on QA", "svg"],
    ["Open on admin.acme.com", "svg"],
  ]);
});

test("clicking a row opens its review on the primary site, at the review address's path", async () => {
  const backend = workspaceBackend({
    sites: true,
    workspaceState: { status: "ready", data: { projects: [project("p1", { name: "Checkout", reviewUrl: "https://qa.acme.com/app" })], complete: true } },
    projectSites: { p1: SITES },
    listReviewLinks: async () => [link({ linkId: "prod", origin: "https://acme.com", startPath: "/" })],
    copyReviewLink: async () => "https://critiqs.app/r/prod",
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  const row = page.querySelector(".workspace-row")!;
  // Open review, its list of sites, and More are the row's controls; nothing interactive sits inside another.
  expect([...row.querySelectorAll("button, a")].map((control) => [control.getAttribute("aria-label"), control.textContent])).toEqual([
    ["Open review of Checkout", "Open review"],
    ["Choose a site for Checkout", ""],
    ["More actions for Checkout", ""],
  ]);
  expect(row.querySelector("button button, button a, a button, a a")).toBeNull();
  await click(opener(row));
  await settle();
  expect(backend.calls.filter((call) => call.name === "listReviewLinks").map((call) => call.args)).toEqual([["p1"]]);
  expect(assigned).toEqual(["https://critiqs.app/r/prod#/app"]);
});

test("the list of sites closes on Escape and gives focus back to its button", async () => {
  const backend = workspaceBackend({
    sites: true,
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/" })], complete: true } },
    projectSites: { p1: SITES },
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  const toggle = sitesButton(page)!;
  await click(toggle);
  await settle();
  expect(document.activeElement?.textContent).toContain("Production");
  await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  expect(page.querySelector(".menu")).toBeNull();
  expect(document.activeElement).toBe(toggle);
});

test("a member's row opens the sites a link is served to them on, through that link, making none", async () => {
  const backend = workspaceBackend({
    sites: true,
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/app", isOwner: false })], complete: true } },
    projectSites: { p1: SITES },
    siteReviewLink: async (_projectId, origin) => `https://critiqs.app/r/served-${new URL(origin).host}#/app`,
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  const row = page.querySelector(".workspace-row")!;
  expect(rowParts(row)).toEqual(["p1", "acme.com · No comments yet"]);
  expect(opener(row)).not.toBeNull();
  // Members get no Copy review link or Manage review links.
  expect(await moreItems(row)).toEqual([OUTSIDE]);
  await click(sitesButton(row));
  expect(menuItems(page)).toEqual(["Open on Production(default)", "Open on admin.acme.com"]);
  await click([...page.querySelectorAll<HTMLElement>(".menu .menu-item")][1]);
  await settle();
  expect(backend.calls.filter((call) => call.name === "siteReviewLink").map((call) => call.args)).toEqual([["p1", "https://admin.acme.com", "/app"]]);
  expect(names(backend)).toEqual(["siteReviewLink"]);
  expect(assigned).toEqual(["https://critiqs.app/r/served-admin.acme.com#/app"]);
});

test("a member whose site's link went away is told so, and nothing opens", async () => {
  const backend = workspaceBackend({
    sites: true,
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/", isOwner: false })], complete: true } },
    projectSites: { p1: [SITES[0]!] },
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  await click(opener(page.querySelector(".workspace-row")!));
  await settle();
  expect(text(page)).toContain("That site has no review link you can open now.");
  expect(assigned).toEqual([]);
});

test("a backend without sites: no list of sites, and members' rows open nothing", async () => {
  const backend = workspaceBackend({
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/" }), project("p2", { reviewUrl: "https://acme.com/", isOwner: false })], complete: true } },
    projectSites: { p1: SITES, p2: SITES },
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  const [owner, member] = [...page.querySelectorAll(".workspace-row")];
  expect([opener(owner!) !== null, opener(member!) !== null]).toEqual([true, false]);
  expect([sitesButton(owner!), sitesButton(member!)]).toEqual([undefined, undefined]);
  expect(await moreItems(owner!)).toEqual(OWNER_ITEMS);
  expect(await moreItems(member!)).toEqual([OUTSIDE]);
});

// A project whose review address is missing, local, or hidden by its owners still opens its other sites.
for (const [scenario, reviewUrl] of [
  ["no review address", null],
  ["a local review address", "http://localhost:3000/home"],
  ["a hidden primary site", "https://app.acme.com/home"],
] as const) {
  test(`the row and Copy review link use the project's listed site with ${scenario}`, async () => {
    const clipboard = fakeClipboard();
    const backend = workspaceBackend({
      sites: true,
      workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl })], complete: true } },
      projectSites: { p1: [{ origin: "https://qa.acme.com", name: "QA", primary: false, linked: true }] },
      createReviewLink: async (_id, address) => ({ linkId: "new" as never, key: "k", url: `https://critiqs.app/r/${new URL(address).hostname}`, status: "checking" as const }),
    });
    const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
    const row = page.querySelector(".workspace-row")!;
    expect(sitesButton(row)).toBeUndefined();
    await choose(row, "Copy review link");
    await settle();
    expect(clipboard.text).toBe("https://critiqs.app/r/qa.acme.com");
    await click(opener(row));
    await settle();
    expect(assigned).toEqual(["https://critiqs.app/r/qa.acme.com"]);
  });
}

const layout = (page: Element) => [...page.querySelectorAll(".workspace-list")].map((list) => (list.classList.contains("tiles") ? "tiles" : "rows"));
const pressed = (page: Element) => [...page.querySelectorAll(".workspace-layout button[aria-pressed='true']")].map((choice) => choice.getAttribute("aria-label"));
const twoProjects = () =>
  workspaceBackend({
    workspaceState: { status: "ready", data: { projects: [project("p1", { name: "checkout", reviewUrl: "https://acme.com/" }), project("p2", { name: "Docs", reviewUrl: "https://docs.example.org/" })], complete: true } },
  });

test("Rows or Tiles switches how projects are drawn, and this browser remembers the choice", async () => {
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend: twoProjects() });
  expect(page.querySelector(".workspace-layout")?.getAttribute("aria-label")).toBe("Layout");
  // Icons only, each named for screen readers and in its tooltip.
  expect([...page.querySelectorAll(".workspace-layout button")].map((choice) => [choice.getAttribute("aria-label"), choice.getAttribute("title"), text(choice), choice.querySelector("svg") !== null])).toEqual([
    ["Rows", "Rows", "", true],
    ["Tiles", "Tiles", "", true],
  ]);
  expect(layout(page)).toEqual(["rows"]);
  expect(pressed(page)).toEqual(["Rows"]);
  await click(button(page, "Tiles"));
  expect(layout(page)).toEqual(["tiles"]);
  expect(pressed(page)).toEqual(["Tiles"]);
  // Every project is still there, and still opens and has its More.
  expect([...page.querySelectorAll(".workspace-row")].map((row) => [rowParts(row)[0], opener(row) !== null, moreButton(row) !== undefined])).toEqual([
    ["checkout", true, true],
    ["Docs", true, true],
  ]);
  const again = await reload(<Workspace extensionUrl={EXTENSION} />, { backend: twoProjects() });
  expect(layout(again)).toEqual(["tiles"]);
  await click(button(again, "Rows"));
  const third = await reload(<Workspace extensionUrl={EXTENSION} />, { backend: twoProjects() });
  expect(layout(third)).toEqual(["rows"]);
});

test("with storage refused, the page draws rows and Tiles still switches", async () => {
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage")!;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get: () => {
      throw new DOMException("The operation is insecure.", "SecurityError");
    },
  });
  try {
    const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend: twoProjects() });
    expect(layout(page)).toEqual(["rows"]);
    await click(button(page, "Tiles"));
    expect(layout(page)).toEqual(["tiles"]);
  } finally {
    Object.defineProperty(globalThis, "localStorage", storage);
  }
});

test("search and the organization filter work in tiles too", async () => {
  const organizations = [org("o1", "Acme", true), org("o2", "Client work")];
  const backend = workspaceBackend({
    organizations,
    workspaceState: {
      status: "ready",
      data: {
        projects: [project("p1", { name: "Client app", organization: { id: "o2", name: "Client work", role: "admin" } }), project("p2", { name: "Checkout", organization: { id: "o1", name: "Acme", role: "admin" } })],
        complete: true,
      },
    },
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  await click(button(page, "Tiles"));
  expect([...page.querySelectorAll(".workspace-group-label")].map((label) => label.textContent)).toEqual(["Acme", "Client work"]);
  expect(layout(page)).toEqual(["tiles", "tiles"]);
  await type(page.querySelector("input[type='search']"), "client");
  expect([...page.querySelectorAll(".workspace-row-name")].map((name) => name.textContent)).toEqual(["Client app"]);
});

test("until a project has a screenshot, its thumbnail is its name's first letter", async () => {
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend: twoProjects() });
  const thumbs = [...page.querySelectorAll(".workspace-row .workspace-thumb")];
  expect(thumbs.map((thumb) => [thumb.textContent, thumb.getAttribute("aria-hidden")])).toEqual([
    ["C", "true"],
    ["D", "true"],
  ]);
  await click(button(page, "Tiles"));
  expect([...page.querySelectorAll(".workspace-row .workspace-thumb")].map((thumb) => thumb.textContent)).toEqual(["C", "D"]);
});

test("a project's thumbnail shows in rows and tiles, read once with the sign-in; without one, its letter shows", async () => {
  const objectUrls: string[] = [];
  const created = URL.createObjectURL;
  const revoked = URL.revokeObjectURL;
  URL.createObjectURL = () => {
    objectUrls.push(`blob:thumb-${objectUrls.length}`);
    return objectUrls.at(-1)!;
  };
  URL.revokeObjectURL = () => {};
  try {
    const url = "https://backend.convex.site/capture?thumbnail=p1&at=5";
    const backend = workspaceBackend({
      thumbnails: true,
      workspaceState: {
        status: "ready",
        data: { projects: [project("p1", { name: "checkout", reviewUrl: "https://acme.com/", thumbnail: { url, capturedAt: 5 } }), project("p2", { name: "Docs", reviewUrl: "https://docs.example.org/", thumbnail: null })], complete: true },
      },
    });
    const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
    await settle();
    const thumbs = () => [...page.querySelectorAll(".workspace-row .workspace-thumb")].map((thumb) => (thumb instanceof HTMLImageElement ? `img ${thumb.getAttribute("src")} alt="${thumb.alt}"` : `letter ${thumb.textContent}`));
    expect(thumbs()).toEqual(['img blob:thumb-0 alt=""', "letter D"]);
    await click(button(page, "Tiles"));
    await settle();
    expect(layout(page)).toEqual(["tiles"]);
    expect(thumbs()).toEqual([expect.stringMatching(/^img blob:thumb-\d alt=""$/), "letter D"]);
    expect(backend.calls.filter((call) => call.name === "loadThumbnail").map((call) => call.args)).toEqual([[url]]);
  } finally {
    URL.createObjectURL = created;
    URL.revokeObjectURL = revoked;
  }
});

test("an image the browser can't decode gives way to the letter", async () => {
  const created = URL.createObjectURL;
  URL.createObjectURL = () => "blob:thumbnail";
  try {
    const backend = workspaceBackend({
      thumbnails: true,
      loadThumbnail: async () => new Blob(["not a picture"], { type: "image/jpeg" }),
      workspaceState: { status: "ready", data: { projects: [project("p1", { name: "checkout", thumbnail: { url: "https://backend.convex.site/capture?thumbnail=p1&at=5", capturedAt: 5 } })], complete: true } },
    });
    const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
    await settle();
    const image = page.querySelector<HTMLImageElement>("img.workspace-thumb")!;
    expect(image.getAttribute("src")).toBe("blob:thumbnail");
    await act(async () => image.dispatchEvent(new Event("error")));
    expect([...page.querySelectorAll(".workspace-row .workspace-thumb")].map((thumb) => [thumb.tagName, thumb.textContent])).toEqual([["SPAN", "C"]]);
  } finally {
    URL.createObjectURL = created;
  }
});

test("an image that can't be read, or a backend without thumbnails, leaves the letter", async () => {
  const backend = workspaceBackend({
    thumbnails: true,
    loadThumbnail: async () => null,
    workspaceState: { status: "ready", data: { projects: [project("p1", { name: "checkout", thumbnail: { url: "https://backend.convex.site/capture?thumbnail=p1&at=5", capturedAt: 5 } }), project("p2", { name: "Docs" })], complete: true } },
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  await settle();
  expect([...page.querySelectorAll(".workspace-row .workspace-thumb")].map((thumb) => [thumb.tagName, thumb.textContent])).toEqual([
    ["SPAN", "C"],
    ["SPAN", "D"],
  ]);
  expect(backend.calls.filter((call) => call.name === "loadThumbnail")).toHaveLength(1);
});

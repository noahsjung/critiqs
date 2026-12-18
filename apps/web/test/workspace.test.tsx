import { afterEach, beforeEach, expect, test } from "bun:test";
import type { OrganizationSummary, ProjectInfo, ProjectSite, WorkspaceProject } from "@critiqs/core";
import { getFunctionName } from "convex/server";
import { convexBackend, type NewProject } from "../src/backend.ts";
import { readHostConfig, rewriteFor } from "../../../site-src/host-rules.ts";
import { routeOf } from "../src/route.ts";
import { Workspace } from "../src/ui/Workspace.tsx";
import { act } from "react";
import { button, click, fakeAuth, fakeBackend, labelled, reload, render, rerender, settle, text, type } from "./render.tsx";

// The workspace at /workspace: add a prototype's link to make its project and
// install Critiqs, or open a project's site below, with its open and unread comments.

const LIVE = { version: 1, live: true, builds: false, allowCritiqs: false };
const HOUR = 3_600_000;

let assigned: string[] = [];
const realLocation = window.location;
beforeEach(() => {
  assigned = [];
  localStorage.clear();
  Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, origin: "https://critiqs.app", assign: (url: string) => void assigned.push(url) } });
});
const realOpen = window.open;
afterEach(() => {
  Object.defineProperty(window, "location", { configurable: true, value: realLocation });
  window.open = realOpen;
});

const org = (id: string, name: string, home = false): OrganizationSummary => ({ id, name, role: "admin", home }) as OrganizationSummary;

function project(id: string, overrides: Partial<WorkspaceProject> = {}): WorkspaceProject {
  return { _id: id, name: id, tags: [], createdAt: 0, reviewUrl: null, isOwner: true, lastActivityAt: null, ...overrides };
}

/** A row as people read it: its name and details. */
const rowParts = (row: Element) => [row.querySelector(".workspace-row-name")?.textContent, text(row.querySelector(".note")!)];
/** A row's Open site, the link that opens its default site live; null when the row opens nothing. */
const opener = (row: Element) => row.querySelector<HTMLAnchorElement>("a.workspace-row-open");
const moreButton = (row: Element) => button(row, /^More actions for /);
/** The chevron beside Open site, listing the sites to open; missing with one site or none. */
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
const names = (backend: ReturnType<typeof fakeBackend>) => backend.calls.map((call) => call.name).filter((name) => name !== "syncReviewer");
const creates = (backend: ReturnType<typeof fakeBackend>) => backend.calls.filter((call) => call.name === "createProject").map((call) => call.args[0] as NewProject);

/** Opens Add, unless its dialog is open, and adds `value`'s project. */
async function openAdd(page: Element) {
  if (page.querySelector("[role='dialog']") === null) await click(button(page, "Add"));
}

async function paste(page: Element, value: string) {
  await openAdd(page);
  await type(labelled(page, "Prototype link"), value);
  await click(button(page, "Add project"));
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
  expect(routeOf("/projects/p1")).toEqual({ page: "project", projectId: "p1" });
  expect(routeOf("/projects/p1/")).toEqual({ page: "project", projectId: "p1" });
  expect(routeOf("/projects/p1/mockups/m1")).toEqual({ page: "mockup", projectId: "p1", mockupId: "m1" });
  expect(routeOf("/projects/p1/mockups/m1/")).toEqual({ page: "mockup", projectId: "p1", mockupId: "m1" });
  expect(routeOf("/projects/p1/more")).toEqual({ page: "start" });
  expect(routeOf("/projects/p1/mockups")).toEqual({ page: "start" });
  expect(routeOf("/projects/p1/mockups/m1/more")).toEqual({ page: "start" });
  expect(routeOf("/projects/%E0%A4%A")).toEqual({ page: "start" });
  expect(routeOf("/projects/p1/mockups/%E0%A4%A")).toEqual({ page: "start" });
  expect(routeOf("/workspace/more")).toEqual({ page: "start" });
  expect(routeOf("/start")).toEqual({ page: "start" });
  expect(routeOf("/r/abcdefghijklmnopqrstuvwxyz")).toEqual({ page: "review", key: "abcdefghijklmnopqrstuvwxyz" });
  expect(routeOf("/review-links/p1")).toEqual({ page: "sites", projectId: "p1" });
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
  const page = await render(<Workspace />, { backend, auth: fakeAuth(null) });
  expect(page.querySelector("h1")?.textContent).toBe("Projects");
  expect(text(page)).toContain("Sign in to see your projects and their comments.");
  expect(button(page, "Sign in with email")).toBeDefined();
  expect(page.querySelector("a[href='/start']")?.textContent).toBe("Get started");
  expect(document.title).toBe("Projects · Critiqs");
  expect(names(backend)).toEqual([]);
});

test("Add, the page's one primary action, opens a dialog asking for the prototype's link; Escape closes it", async () => {
  const page = await render(<Workspace />, { backend: workspaceBackend() });
  const add = button(page, "Add")!;
  expect(add.className).toContain("primary");
  expect(page.querySelector("[role='dialog']")).toBeNull();
  await click(add);
  const dialog = page.querySelector("[role='dialog']")!;
  expect(dialog.querySelector("h3")?.textContent).toBe("Add a project");
  expect(document.activeElement).toBe(labelled(page, "Prototype link")!);
  // Inside the dialog, Add project is the one primary button.
  expect([...dialog.querySelectorAll(".btn.primary")].map((primary) => primary.textContent)).toEqual(["Add project"]);
  await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  expect(page.querySelector("[role='dialog']")).toBeNull();
  await click(button(page, "Add"));
  await click(button(page.querySelector("[role='dialog']")!, "Close"));
  expect(page.querySelector("[role='dialog']")).toBeNull();
});

test("while Add is open the page behind it is inert, so focus can't leave the dialog; closing it gives the page and focus back to Add", async () => {
  const backend = workspaceBackend({ workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/" })], complete: true } } });
  const page = await render(<Workspace />, { backend });
  const add = button(page, "Add")!;
  add.focus();
  await click(add);
  const dialog = page.querySelector("[role='dialog']")!;
  const behind = [add, opener(page.querySelector(".workspace-list li")!)!, ...[...page.querySelectorAll("input")].filter((field) => !dialog.contains(field))];
  expect(behind.length).toBeGreaterThan(2);
  for (const element of behind) expect(element.closest("[inert]")).not.toBeNull();
  expect(dialog.closest("[inert]")).toBeNull();
  expect(dialog.textContent).toContain("Only your organization's members can review a new project. Change this in Project setup.");
  await click(button(dialog, "Close"));
  expect(document.querySelector("[inert]")).toBeNull();
  expect(document.activeElement).toBe(add);
});

test("closing Add while a new project is being created, then adding the same link again, resends it under the same key", async () => {
  const pending = Promise.withResolvers<string>();
  const backend = workspaceBackend({ createKeys: true, createProject: () => pending.promise });
  const page = await render(<Workspace />, { backend });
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
  const page = await render(<Workspace />, { backend });
  await paste(page, "not a link");
  expect(page.querySelector("[role='alert']")?.textContent).toBe("Enter a web address, such as https://your-prototype.com.");
  expect(names(backend)).toEqual([]);
});

test("a new link, in the only organization: creates the project and opens its setup page, making no review link", async () => {
  const backend = workspaceBackend({ createKeys: true });
  const page = await render(<Workspace />, { backend });
  await paste(page, "acme.vercel.app/pricing");
  expect(creates(backend)).toEqual([
    { name: "acme", reviewUrl: "https://acme.vercel.app/pricing", organizationId: "o1", answers: {}, stack: null, idempotencyKey: expect.stringMatching(/^[0-9a-f]{32}$/) as unknown as string },
  ]);
  expect(names(backend)).toEqual(["findProjectsForOrigin", "createProject"]);
  expect(backend.calls.find((call) => call.name === "findProjectsForOrigin")?.args).toEqual(["https://acme.vercel.app"]);
  expect(assigned).toEqual(["https://critiqs.app/setup/k57abcdefghijklmnop"]);
});

test("in two organizations, it asks which one, home first, and creates in the one chosen", async () => {
  const backend = workspaceBackend({ organizations: [org("o1", "Acme"), org("o2", "Client work", true)] });
  const page = await render(<Workspace />, { backend });
  await paste(page, "https://acme.com/");
  expect(creates(backend)).toEqual([]);
  const select = [...page.querySelectorAll(".workspace-paste .ds-select")][0];
  expect(select?.textContent).toBe("Client work");
  await click(select);
  await click([...document.querySelectorAll("[role='menuitemradio']")].find((item) => item.textContent?.includes("Acme")));
  await click(button(page, "Create project"));
  await settle();
  await settle();
  expect(creates(backend).map((sent) => sent.organizationId)).toEqual(["o1"]);
  expect(assigned).toEqual(["https://critiqs.app/setup/k57abcdefghijklmnop"]);
});

test("a plan's limit shows in words", async () => {
  const limit = Object.assign(new Error("[CONVEX] Uncaught"), { data: { code: "limit", message: "Your plan includes 3 projects." } });
  const backend = workspaceBackend({ createProject: async () => Promise.reject(limit) });
  const page = await render(<Workspace />, { backend });
  await paste(page, "https://acme.com/");
  expect(page.querySelector("[role='alert']")?.textContent).toContain("Your plan includes 3 projects.");
  expect(assigned).toEqual([]);
});

test("one matching project: opens its setup page, creating nothing", async () => {
  const backend = workspaceBackend({ workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/" })], complete: true } } });
  const page = await render(<Workspace />, { backend });
  await paste(page, "https://acme.com/pricing");
  expect(names(backend)).toEqual(["findProjectsForOrigin"]);
  expect(assigned).toEqual(["https://critiqs.app/setup/p1"]);
});

for (const [reviewUrl, pasted, forms] of [
  ["https://www.acme.com/", "acme.com/pricing", ["https://acme.com", "https://www.acme.com"]],
  ["https://acme.com/", "https://www.acme.com/", ["https://www.acme.com", "https://acme.com"]],
] as const) {
  test(`a project at ${reviewUrl} opens for ${pasted}, by the site's forms the server gives, creating nothing`, async () => {
    const backend = workspaceBackend({
      workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl })], complete: true } },
      findProjectsForOrigin: async () => ({ status: "none", forms: [...forms] }),
    });
    const page = await render(<Workspace />, { backend });
    await paste(page, pasted);
    expect(names(backend)).toEqual(["findProjectsForOrigin"]);
    expect(assigned).toEqual(["https://critiqs.app/setup/p1"]);
  });
}

test("a project saved at its host with a final dot opens for a paste of the site's other form", async () => {
  const backend = workspaceBackend({
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://www.acme.com./billing" })], complete: true } },
    findProjectsForOrigin: async () => ({ status: "none", forms: ["https://acme.com", "https://www.acme.com"] }),
  });
  const page = await render(<Workspace />, { backend });
  await paste(page, "acme.com/billing");
  expect(names(backend)).toEqual(["findProjectsForOrigin"]);
  expect(assigned).toEqual(["https://critiqs.app/setup/p1"]);
});

test("a lookup that fails creates nothing: it says so, and Add project tries again", async () => {
  let fail = true;
  const backend = workspaceBackend({
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://www.acme.com/billing" })], complete: true } },
    findProjectsForOrigin: async () => {
      if (fail) throw new Error("query temporarily unavailable");
      return { status: "none", forms: ["https://acme.com", "https://www.acme.com"] };
    },
  });
  const page = await render(<Workspace />, { backend });
  await paste(page, "acme.com/billing");
  expect(page.querySelector("[role='alert']")?.textContent).toBe("Your projects couldn't be checked for this link. Try again.");
  expect(names(backend)).toEqual(["findProjectsForOrigin"]);
  expect(assigned).toEqual([]);
  // Answered, the lookup finds the project on the site's other form.
  fail = false;
  await click(button(page, "Add project"));
  await settle();
  await settle();
  expect(names(backend)).toEqual(["findProjectsForOrigin", "findProjectsForOrigin"]);
  expect(assigned).toEqual(["https://critiqs.app/setup/p1"]);
});

test("a lookup that fails still opens the workspace's own project on the link's origin", async () => {
  const backend = workspaceBackend({
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/" })], complete: true } },
    findProjectsForOrigin: async () => Promise.reject(new Error("offline")),
  });
  const page = await render(<Workspace />, { backend });
  await paste(page, "https://acme.com/pricing");
  expect(names(backend)).toEqual(["findProjectsForOrigin"]);
  expect(assigned).toEqual(["https://critiqs.app/setup/p1"]);
});

test("an older backend's lookup gives no forms, so only the exact origin matches a review address", async () => {
  const backend = workspaceBackend({ workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://www.acme.com/" })], complete: true } } });
  const page = await render(<Workspace />, { backend });
  await paste(page, "acme.com");
  expect(names(backend)).toEqual(["findProjectsForOrigin", "createProject"]);
  expect(creates(backend)[0]?.reviewUrl).toBe("https://acme.com/");
});

test("a member's project found by the lookup opens its setup page too, which shows anyone signed in the install steps", async () => {
  const member = { ...project("p2", { reviewUrl: "https://acme.com/" }), isOwner: false } satisfies ProjectInfo;
  const backend = workspaceBackend({ findProjectsForOrigin: async () => ({ status: "found", project: member }) });
  const page = await render(<Workspace />, { backend });
  await paste(page, "https://acme.com/");
  expect(names(backend)).toEqual(["findProjectsForOrigin"]);
  expect(assigned).toEqual(["https://critiqs.app/setup/p2"]);
});

test("several matching projects ask which; picking one opens it", async () => {
  const backend = workspaceBackend({
    workspaceState: { status: "ready", data: { projects: [project("Marketing", { reviewUrl: "https://acme.com/" }), project("Checkout", { reviewUrl: "https://acme.com/cart" })], complete: true } },
  });
  const page = await render(<Workspace />, { backend });
  await paste(page, "https://acme.com/");
  expect(text(page)).toContain("Which project?");
  expect(text(page)).not.toContain("Only your organization's members can review a new project.");
  expect(button(page, /^New project/)).toBeDefined();
  await click(button(page, /^Checkout/));
  expect(text(page)).not.toContain("Only your organization's members can review a new project.");
  await settle();
  expect(names(backend)).toEqual(["findProjectsForOrigin"]);
  expect(assigned).toEqual(["https://critiqs.app/setup/Checkout"]);
});

test("a local address creates the project and opens its setup page, like any other", async () => {
  const backend = workspaceBackend();
  const page = await render(<Workspace />, { backend });
  await paste(page, "localhost:3000");
  expect(names(backend)).toEqual(["findProjectsForOrigin", "createProject"]);
  expect(creates(backend)[0]?.reviewUrl).toBe("http://localhost:3000/");
  expect(assigned).toEqual(["https://critiqs.app/setup/k57abcdefghijklmnop"]);
});

test("each row shows its address, open and unread comments, and last activity; members get no Manage sites", async () => {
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
  const page = await render(<Workspace />, { backend });
  const rows = [...page.querySelectorAll(".workspace-row")];
  expect(rows.map(rowParts)).toEqual([
    ["Checkout", "acme.com · 3 open · 1 unread · 3h"],
    // Counts still loading: the row shows without them.
    ["Docs", "No address yet · 5h"],
    ["Partner site", "partner.com · No open comments · 2h"],
    // No comments yet says only that.
    ["Fresh", "fresh.dev · No comments yet"],
  ]);
  // A row with an address opens it, for owners and members alike; one without (and no sites) opens nothing.
  expect(rows.map((row) => opener(row) !== null)).toEqual([true, false, true, true]);
  expect(moreButton(rows[0]!)?.getAttribute("aria-label")).toBe("More actions for Checkout");
  expect(await moreItems(rows[0]!)).toEqual(["Manage sites"]);
  expect(await moreItems(rows[1]!)).toEqual(["Manage sites"]);
  // A member's row has no More at all.
  expect(moreButton(rows[2]!)).toBeUndefined();
  expect(await moreItems(rows[3]!)).toEqual(["Manage sites"]);
});

test("More holds Manage sites, on this tab", async () => {
  const backend = workspaceBackend({ workspaceState: { status: "ready", data: { projects: [project("p 1", { reviewUrl: "https://acme.com/cart" })], complete: true } } });
  const page = await render(<Workspace />, { backend });
  const more = moreButton(page.querySelector(".workspace-row")!);
  await click(more);
  const links = Object.fromEntries([...page.querySelectorAll<HTMLAnchorElement>(".menu a.menu-item")].map((anchor) => [anchor.textContent, [anchor.getAttribute("href"), anchor.target]]));
  expect(links).toEqual({ "Manage sites": ["/sites/p%201", ""] });
  // Following a link closes the menu.
  await click(page.querySelector(".menu a.menu-item"));
  expect(more?.getAttribute("aria-expanded")).toBe("false");
});

test("counts past what was counted say so with +", async () => {
  const backend = workspaceBackend({
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/", lastActivityAt: Date.now() - HOUR })], complete: false } },
    activity: { p1: { status: "ready", data: { open: 100, unread: 40, partial: true } } },
  });
  const page = await render(<Workspace />, { backend });
  expect(text(page)).toContain("100+ open · 40+ unread");
  expect(text(page)).toContain("Some projects aren't shown.");
});

test("search filters by name or address; nothing found says so", async () => {
  const backend = workspaceBackend({
    workspaceState: { status: "ready", data: { projects: [project("p1", { name: "Checkout", reviewUrl: "https://acme.com/" }), project("p2", { name: "Docs", reviewUrl: "https://docs.example.org/" })], complete: true } },
  });
  const page = await render(<Workspace />, { backend });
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
  const page = await render(<Workspace />, { backend });
  const groups = () => [...page.querySelectorAll(".workspace-group-label")].map((label) => label.textContent);
  expect(groups()).toEqual(["Acme", "Client work", "Other projects"]);
  const filter = page.querySelector(".workspace-tools .ds-select");
  expect(filter?.textContent).toBe("All organizations");
  await click(filter);
  await click([...document.querySelectorAll("[role='menuitemradio']")].find((item) => item.textContent?.includes("Client work")));
  expect(groups()).toEqual([]);
  expect([...page.querySelectorAll(".workspace-row-name")].map((name) => name.textContent)).toEqual(["Client app"]);
});

test("an older backend lists the person's own projects, without counts or activity", async () => {
  const mine = [{ _id: "p1", name: "Checkout", tags: [], createdAt: 0, reviewUrl: "https://acme.com/", isOwner: true } satisfies ProjectInfo];
  const backend = fakeBackend({ workspace: false, reviewLinks: LIVE, organizations: [org("o1", "Acme", true)], mine });
  const page = await render(<Workspace />, { backend });
  const row = page.querySelector(".workspace-row")!;
  expect(rowParts(row)).toEqual(["Checkout", "acme.com"]);
  expect(opener(row)).not.toBeNull();
  expect(await moreItems(row)).toEqual(["Manage sites"]);
});

test("no projects yet: says so and offers Add", async () => {
  const page = await render(<Workspace />, { backend: workspaceBackend() });
  const empty = page.querySelector(".workspace-empty")!;
  expect(text(empty)).toContain("No projects yet. Add your prototype's link to start.");
  await click(button(empty, "Add"));
  expect(page.querySelector("[role='dialog']")?.getAttribute("aria-label")).toBe("Add a project");
});

// Found in review: each case below failed before its fix.

test("a pasted Critiqs page, a review link included, is no prototype and never becomes a project's address", async () => {
  const backend = workspaceBackend();
  const page = await render(<Workspace />, { backend });
  await paste(page, `https://critiqs.app/r/${"a".repeat(26)}#/pricing`);
  expect(text(page)).toContain("That's a Critiqs page. Paste your prototype's link.");
  await paste(page, "https://critiqs.app/workspace");
  expect(text(page)).toContain("That's a Critiqs page. Paste your prototype's link.");
  expect(assigned).toEqual([]);
  expect(creates(backend)).toEqual([]);
});

test("an answer that arrives after signing out opens nothing", async () => {
  const pending = Promise.withResolvers<string>();
  const backend = workspaceBackend({ createProject: () => pending.promise });
  const page = await render(<Workspace />, { backend });
  await paste(page, "https://acme.com/");
  await rerender(<Workspace />, { backend, auth: fakeAuth(null) });
  await act(async () => pending.resolve("p-late"));
  await settle();
  expect(assigned).toEqual([]);
});

test("closing Add while its project is on the way opens nothing", async () => {
  const pending = Promise.withResolvers<string>();
  const backend = workspaceBackend({ createProject: () => pending.promise });
  const page = await render(<Workspace />, { backend });
  await paste(page, "https://acme.com/");
  expect(button(page, "Creating…")?.disabled).toBe(true);
  await click(button(page.querySelector("[role='dialog']")!, "Close"));
  await act(async () => pending.resolve("p-late"));
  await settle();
  expect(assigned).toEqual([]);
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
  const page = await render(<Workspace />, { backend: failing });
  await paste(page, "https://acme.com/");
  await click(button(page, "Add project"));
  await settle();
  await settle();
  expect(projectKeys).toHaveLength(2);
  expect(new Set(projectKeys).size).toBe(1);
});

test("an address the backend says to ask about asks even for one project, with New project", async () => {
  const local = project("p1", { reviewUrl: "http://localhost:3000/" });
  const backend = workspaceBackend({
    workspaceState: { status: "ready", data: { projects: [local], complete: true } },
    findProjectsForOrigin: async () => ({ status: "choose" as const, projects: [local] }),
  });
  const page = await render(<Workspace />, { backend });
  await paste(page, "http://localhost:3000/");
  expect(text(page)).toContain("Which project?");
  expect(button(page, /^New project/)).toBeDefined();
});

test("the organization choice takes focus when Add project opens it", async () => {
  const backend = workspaceBackend({ organizations: [org("o1", "One", true), org("o2", "Two")] });
  const page = await render(<Workspace />, { backend });
  await paste(page, "https://acme.com/");
  expect(document.activeElement?.classList.contains("ds-select")).toBe(true);
});

test("a page of the website the backend names is no prototype either, from a preview on another origin", async () => {
  const backend = workspaceBackend();
  const page = await render(<Workspace website="https://critiqs.example" />, { backend });
  await paste(page, `https://critiqs.example/r/${"b".repeat(26)}`);
  expect(text(page)).toContain("That's a Critiqs page. Paste your prototype's link.");
  expect(assigned).toEqual([]);
  expect(creates(backend)).toEqual([]);
});

const SITES: ProjectSite[] = [
  { origin: "https://acme.com", name: "Production", primary: true, linked: true, installed: true },
  { origin: "https://qa.acme.com", name: "QA", primary: false, linked: false, installed: false },
  { origin: "https://admin.acme.com", name: null, primary: false, linked: false, installed: true },
];

/** Clicks `link` and says whether the page stopped the browser following it; the browser itself never follows it here. */
async function follows(link: Element | null): Promise<boolean> {
  let followed = false;
  const after = (event: Event) => {
    followed = !event.defaultPrevented;
    event.preventDefault();
  };
  document.addEventListener("click", after);
  await act(async () => void link?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
  document.removeEventListener("click", after);
  return followed;
}

/** Records `window.open` calls instead of opening anything. */
function openedTabs(): string[][] {
  const opened: string[][] = [];
  window.open = (url?: string | URL, target?: string, features?: string) => (opened.push([String(url), target ?? "", features ?? ""]), null);
  return opened;
}

const sitesBackend = (isOwner: boolean, sites = SITES) =>
  workspaceBackend({
    sites: true,
    workspaceState: { status: "ready", data: { projects: [project("p1", { name: "Checkout", reviewUrl: "https://acme.com/app?tab=1", isOwner })], complete: true } },
    projectSites: { p1: sites },
  });

test("the project's name opens its insights page, with the row's hit area; Open site opens the default site live in a new tab with no referrer; nothing interactive sits inside another", async () => {
  const backend = sitesBackend(true);
  const page = await render(<Workspace />, { backend });
  const row = page.querySelector(".workspace-row")!;
  expect([...row.querySelectorAll("button, a")].map((control) => [control.getAttribute("aria-label"), control.textContent])).toEqual([
    [null, "Checkout"],
    ["Open Checkout's site", "Open site"],
    ["Choose a site for Checkout", ""],
    ["More actions for Checkout", ""],
  ]);
  expect(row.querySelector("button button, button a, a button, a a")).toBeNull();
  const name = row.querySelector<HTMLAnchorElement>("a.row-link")!;
  expect([name.textContent, name.getAttribute("href"), name.target]).toEqual(["Checkout", "/projects/p1", ""]);
  // Only the name's link stretches over the row; Open site and the menus sit above it.
  expect(row.querySelectorAll(".row-link")).toHaveLength(1);
  const open = opener(row)!;
  expect([open.getAttribute("href"), open.target, open.rel]).toEqual(["https://acme.com/app?tab=1", "_blank", "noopener noreferrer"]);
  // Critiqs is installed there: the link opens at once, with no dialog and no review link.
  expect(await follows(open)).toBe(true);
  expect(page.querySelector("[role='dialog']")).toBeNull();
  expect(names(backend)).toEqual([]);
});

test("the chevron lists every site, the default first and marked, each with an icon, for members too; an installed one opens in a new tab", async () => {
  for (const isOwner of [true, false]) {
    const tabs = openedTabs();
    const page = await render(<Workspace />, { backend: sitesBackend(isOwner) });
    const row = page.querySelector(".workspace-row")!;
    const toggle = sitesButton(row)!;
    expect([toggle.getAttribute("aria-label"), toggle.getAttribute("aria-haspopup")]).toEqual(["Choose a site for Checkout", "menu"]);
    await click(toggle);
    expect(menuItems(page)).toEqual(["Open Production(default)", "Open QA", "Open admin.acme.com"]);
    expect([...row.querySelectorAll(".menu .menu-item")].map((item) => item.firstElementChild?.tagName.toLowerCase())).toEqual(["svg", "svg", "svg"]);
    // Each site opens at the review address's path; the default at the address itself.
    await click([...page.querySelectorAll<HTMLElement>(".menu .menu-item")][2]);
    expect(tabs).toEqual([["https://admin.acme.com/", "_blank", "noopener noreferrer"]]);
    expect(page.querySelector(".menu")).toBeNull();
    expect(page.querySelector("[role='dialog']")).toBeNull();
  }
});

test("a site without Critiqs installed asks first: the extension, Install on the site for owners, or Open site anyway", async () => {
  for (const isOwner of [true, false]) {
    const tabs = openedTabs();
    const page = await render(<Workspace />, { backend: sitesBackend(isOwner) });
    await click(sitesButton(page.querySelector(".workspace-row")!));
    await click([...page.querySelectorAll<HTMLElement>(".menu .menu-item")][1]);
    expect(tabs).toEqual([]);
    const dialog = page.querySelector("[role='dialog']")!;
    expect(dialog.querySelector("h3")?.textContent).toBe("Comment on qa.acme.com");
    expect(text(dialog)).toContain("Critiqs needs to be on the page. Use the extension, or install Critiqs on the site.");
    const actions = [...dialog.querySelectorAll<HTMLAnchorElement>("a")].map((action) => [action.textContent, action.getAttribute("href"), action.target, action.className.includes("primary")]);
    expect(actions).toEqual([
      ...(isOwner ? [["Install on the site", "https://critiqs.app/setup/p1", "", false]] : []),
      ["Get the extension", "https://github.com/noahsjung/critiqs/tree/main/packages/extension#build-and-load-it-unpacked", "_blank", true],
      ["Open site anyway", "https://qa.acme.com/", "_blank", false],
    ]);
    // Open site anyway opens it and closes the dialog.
    expect(await follows(dialog.querySelector("a.open-site-anyway"))).toBe(true);
    expect(page.querySelector("[role='dialog']")).toBeNull();
  }
});

test("Open site on a project with no sites opens its review address, a local one included, asking first", async () => {
  const backend = workspaceBackend({ workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "http://localhost:3000/home" })], complete: true } } });
  const page = await render(<Workspace />, { backend });
  const open = opener(page.querySelector(".workspace-row")!)!;
  expect(open.getAttribute("href")).toBe("http://localhost:3000/home");
  expect(sitesButton(page)).toBeUndefined();
  expect(await follows(open)).toBe(false);
  expect(page.querySelector("[role='dialog'] h3")?.textContent).toBe("Comment on localhost:3000");
  expect(names(backend)).toEqual([]);
});

// A project whose review address is missing, local, or hidden by its owners still opens its listed site.
for (const [scenario, reviewUrl] of [
  ["no review address", null],
  ["a local review address", "http://localhost:3000/home"],
  ["a hidden primary site", "https://app.acme.com/home"],
] as const) {
  test(`Open site opens the project's listed site with ${scenario}`, async () => {
    const backend = workspaceBackend({
      sites: true,
      workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl })], complete: true } },
      projectSites: { p1: [{ origin: "https://qa.acme.com", name: "QA", primary: false, linked: false, installed: true }] },
    });
    const page = await render(<Workspace />, { backend });
    const row = page.querySelector(".workspace-row")!;
    expect(sitesButton(row)).toBeUndefined();
    // Another site opens at its root: it may not have the review address's page.
    expect(opener(row)?.getAttribute("href")).toBe("https://qa.acme.com/");
  });
}

test("a project whose every site is hidden shows no Open site, never the hidden review address; its owners keep Manage sites", async () => {
  const backend = workspaceBackend({
    sites: true,
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://app.acme.com/home" })], complete: true } },
    projectSites: { p1: [] },
  });
  const page = await render(<Workspace />, { backend });
  const row = page.querySelector(".workspace-row")!;
  expect(opener(row)).toBeNull();
  expect(sitesButton(row)).toBeUndefined();
  expect([...row.querySelectorAll("a")].some((anchor) => anchor.getAttribute("href")?.startsWith("https://app.acme.com"))).toBe(false);
  expect(await moreItems(row)).toEqual(["Manage sites"]);
});
test("the list of sites closes on Escape and gives focus back to its button", async () => {
  const backend = workspaceBackend({
    sites: true,
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/" })], complete: true } },
    projectSites: { p1: SITES },
  });
  const page = await render(<Workspace />, { backend });
  const toggle = sitesButton(page)!;
  await click(toggle);
  await settle();
  expect(document.activeElement?.textContent).toContain("Production");
  await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  expect(page.querySelector(".menu")).toBeNull();
  expect(document.activeElement).toBe(toggle);
});

const layout = (page: Element) => [...page.querySelectorAll(".workspace-list")].map((list) => (list.classList.contains("tiles") ? "tiles" : "rows"));
const pressed = (page: Element) => [...page.querySelectorAll(".workspace-layout button[aria-pressed='true']")].map((choice) => choice.getAttribute("aria-label"));
const twoProjects = () =>
  workspaceBackend({
    workspaceState: { status: "ready", data: { projects: [project("p1", { name: "checkout", reviewUrl: "https://acme.com/" }), project("p2", { name: "Docs", reviewUrl: "https://docs.example.org/" })], complete: true } },
  });

test("Rows or Tiles switches how projects are drawn, and this browser remembers the choice", async () => {
  const page = await render(<Workspace />, { backend: twoProjects() });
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
  const again = await reload(<Workspace />, { backend: twoProjects() });
  expect(layout(again)).toEqual(["tiles"]);
  await click(button(again, "Rows"));
  const third = await reload(<Workspace />, { backend: twoProjects() });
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
    const page = await render(<Workspace />, { backend: twoProjects() });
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
  const page = await render(<Workspace />, { backend });
  await click(button(page, "Tiles"));
  expect([...page.querySelectorAll(".workspace-group-label")].map((label) => label.textContent)).toEqual(["Acme", "Client work"]);
  expect(layout(page)).toEqual(["tiles", "tiles"]);
  await type(page.querySelector("input[type='search']"), "client");
  expect([...page.querySelectorAll(".workspace-row-name")].map((name) => name.textContent)).toEqual(["Client app"]);
});

test("until a project has a screenshot, its thumbnail is its name's first letter", async () => {
  const page = await render(<Workspace />, { backend: twoProjects() });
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
    const page = await render(<Workspace />, { backend });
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
    const page = await render(<Workspace />, { backend });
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
  const page = await render(<Workspace />, { backend });
  await settle();
  expect([...page.querySelectorAll(".workspace-row .workspace-thumb")].map((thumb) => [thumb.tagName, thumb.textContent])).toEqual([
    ["SPAN", "C"],
    ["SPAN", "D"],
  ]);
  expect(backend.calls.filter((call) => call.name === "loadThumbnail")).toHaveLength(1);
});

/** Picks `file` in the open Change thumbnail dialog's file picker, as the browser reports a choice. */
async function pickFile(page: Element, file: File) {
  const input = page.querySelector<HTMLInputElement>("[role='dialog'] input[type='file']")!;
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  await settle();
}
const dialogOf = (page: Element) => page.querySelector("[role='dialog']");
async function openChangeThumbnail(page: Element) {
  await click(moreButton(page.querySelector(".workspace-row")!));
  await click([...page.querySelectorAll(".menu .menu-item")].find((item) => text(item) === "Change thumbnail…"));
}

test("More offers Change thumbnail… to owners, on a backend that takes custom thumbnails", async () => {
  const projects = [project("p1", { name: "Checkout" }), project("p2", { name: "Partner site", isOwner: false })];
  const custom = workspaceBackend({ thumbnails: true, customThumbnails: true, workspaceState: { status: "ready", data: { projects, complete: true } } });
  const page = await render(<Workspace />, { backend: custom });
  const rows = [...page.querySelectorAll(".workspace-row")];
  expect(await moreItems(rows[0]!)).toEqual(["Manage sites", "Change thumbnail…"]);
  // A member's row has no More at all.
  expect(moreButton(rows[1]!)).toBeUndefined();

  const older = workspaceBackend({ thumbnails: true, workspaceState: { status: "ready", data: { projects, complete: true } } });
  const before = await render(<Workspace />, { backend: older });
  expect(await moreItems(before.querySelector(".workspace-row")!)).toEqual(["Manage sites"]);
});

test("Change thumbnail shows the current picture; Upload image picks a PNG, JPEG, or WebP, saves it, and gives focus back to More", async () => {
  const backend = workspaceBackend({
    thumbnails: true,
    customThumbnails: true,
    workspaceState: { status: "ready", data: { projects: [project("p1", { name: "Checkout", thumbnail: null })], complete: true } },
  });
  const page = await render(<Workspace />, { backend });
  await openChangeThumbnail(page);
  const dialog = dialogOf(page)!;
  expect(dialog.getAttribute("aria-label")).toBe("Change thumbnail");
  // No thumbnail yet: the letter, named as the project's thumbnail; only Upload image, the one primary action.
  const preview = dialog.querySelector(".thumbnail-preview .workspace-thumb")!;
  expect([preview.getAttribute("role"), preview.getAttribute("aria-label"), preview.textContent]).toEqual(["img", "Checkout's thumbnail", "C"]);
  expect(text(dialog.querySelector(".thumbnail-lead")!)).toBe("Critiqs takes a picture of the site's landing page. Upload an image to use instead.");
  expect([...dialog.querySelectorAll(".ds-actions button")].map((choice) => [text(choice), choice.className])).toEqual([["Upload image", "btn primary"]]);
  // The picker takes only what the browser can draw: no SVG or GIF.
  const input = dialog.querySelector<HTMLInputElement>("input[type='file']")!;
  expect(input.accept).toBe("image/png,image/jpeg,image/webp");
  let opened = 0;
  input.click = () => {
    opened += 1;
  };
  await click(button(dialog, "Upload image"));
  expect(opened).toBe(1);

  // A file the picker shouldn't have let through is refused before anything is sent.
  await pickFile(page, new File(["<svg xmlns='http://www.w3.org/2000/svg'/>"], "logo.svg", { type: "image/svg+xml" }));
  expect(text(dialog.querySelector("[role='alert']")!)).toBe("Choose a PNG, JPEG, or WebP image.");
  const huge = new File(["x"], "huge.png", { type: "image/png" });
  Object.defineProperty(huge, "size", { value: 20 * 1024 * 1024 + 1 });
  await pickFile(page, huge);
  expect(text(dialog.querySelector("[role='alert']")!)).toBe("Choose an image under 20 MB.");
  expect(backend.calls.filter((call) => call.name === "chooseThumbnail")).toEqual([]);

  const picture = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "shot.webp", { type: "image/webp" });
  await pickFile(page, picture);
  expect(backend.calls.filter((call) => call.name === "chooseThumbnail").map((call) => call.args)).toEqual([["p1", picture]]);
  expect(dialogOf(page)).toBeNull();
  expect(document.activeElement).toBe(moreButton(page.querySelector(".workspace-row")!)!);
});

test("a custom thumbnail offers Use automatic, which removes it; a failure says why and keeps the dialog open", async () => {
  let refuse = true;
  const backend = workspaceBackend({
    thumbnails: true,
    customThumbnails: true,
    resetThumbnail: async () => {
      if (refuse) throw new Error("offline");
    },
    chooseThumbnail: async () => {
      throw Object.assign(new Error("[CONVEX] Uncaught CritiqsError: This project's thumbnail has changed a lot in the last hour. Try again later."), {
        data: { code: "limit", message: "This project's thumbnail has changed a lot in the last hour. Try again later." },
      });
    },
    workspaceState: {
      status: "ready",
      data: { projects: [project("p1", { name: "Checkout", thumbnail: { url: "https://backend.convex.site/capture?thumbnail=p1&at=5", capturedAt: 5, source: "custom" } })], complete: true },
    },
  });
  const page = await render(<Workspace />, { backend });
  await settle();
  await openChangeThumbnail(page);
  const dialog = dialogOf(page)!;
  expect(dialog.querySelector<HTMLImageElement>(".thumbnail-preview img")?.alt).toBe("Checkout's thumbnail");
  expect(text(dialog.querySelector(".thumbnail-lead")!)).toBe("This project uses an uploaded image until you switch back.");
  expect([...dialog.querySelectorAll(".ds-actions button")].map((choice) => [text(choice), choice.className])).toEqual([
    ["Use automatic", "btn"],
    ["Upload image", "btn primary"],
  ]);

  // The backend's own reason shows; nothing else changes.
  await pickFile(page, new File(["png"], "shot.png", { type: "image/png" }));
  expect(text(dialog.querySelector("[role='alert']")!)).toBe("This project's thumbnail has changed a lot in the last hour. Try again later.");

  await click(button(dialog, "Use automatic"));
  await settle();
  expect(text(dialogOf(page)!.querySelector("[role='alert']")!)).toBe("The thumbnail couldn't be changed. Try again.");
  refuse = false;
  await click(button(dialogOf(page)!, "Use automatic"));
  await settle();
  expect(backend.calls.filter((call) => call.name === "resetThumbnail").map((call) => call.args)).toEqual([["p1"], ["p1"]]);
  expect(dialogOf(page)).toBeNull();
});

const customProject = (overrides: Parameters<typeof fakeBackend>[0] = {}) =>
  workspaceBackend({
    thumbnails: true,
    customThumbnails: true,
    workspaceState: {
      status: "ready",
      data: { projects: [project("p1", { name: "Checkout", thumbnail: { url: "https://backend.convex.site/capture?thumbnail=p1&at=5", capturedAt: 5, source: "custom" } })], complete: true },
    },
    ...overrides,
  });

test("an image the browser can't read asks for another; only a failed upload says to try again", async () => {
  // The website's own Convex backend, with a browser that can't decode the bytes picked (a truncated PNG, or HTML named .png).
  const sent: string[] = [];
  const client = { mutation: async (ref: unknown) => void sent.push(getFunctionName(ref as never)) };
  const convex = convexBackend(client as never, null, { siteUrl: "https://backend.convex.site", getToken: async () => "token" }, { createKeys: false, addressEdits: false, developerResends: false, workspace: true, sites: false, siteLookup: false, thumbnails: true, customThumbnails: true, mockups: false, insights: false, projectDeletion: false, startupVisibility: false, reviewLinks: null });
  let upload: "convex" | "fails" = "convex";
  const backend = customProject({
    chooseThumbnail: async (projectId, image) => {
      if (upload === "fails") throw new Error("The screenshot could not be uploaded.");
      await convex.chooseThumbnail(projectId, image);
    },
  });
  const globals = globalThis as Record<string, unknown>;
  const saved = globals.createImageBitmap;
  globals.createImageBitmap = async () => {
    throw new DOMException("The source image could not be decoded.", "InvalidStateError");
  };
  try {
    const page = await render(<Workspace />, { backend });
    await openChangeThumbnail(page);
    await pickFile(page, new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "cut-off.png", { type: "image/png" }));
    expect(text(dialogOf(page)!.querySelector("[role='alert']")!)).toBe("This image couldn't be read. Choose another image.");
    expect(sent).toEqual([]);

    upload = "fails";
    await pickFile(page, new File(["png"], "shot.png", { type: "image/png" }));
    expect(text(dialogOf(page)!.querySelector("[role='alert']")!)).toBe("The image couldn't be uploaded. Try again.");
  } finally {
    globals.createImageBitmap = saved;
  }
});

test("a reset that ends after its dialog was closed leaves a Change thumbnail opened since alone", async () => {
  const finish: (() => void)[] = [];
  const backend = customProject({ resetThumbnail: () => new Promise<void>((resolve) => finish.push(resolve)) });
  const page = await render(<Workspace />, { backend });
  await settle();
  await openChangeThumbnail(page);
  await click(button(dialogOf(page)!, "Use automatic"));
  await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  expect(dialogOf(page)).toBeNull();

  await openChangeThumbnail(page);
  await act(async () => finish[0]!());
  await settle();
  // The second dialog is still open, and still offers its own choices.
  expect(dialogOf(page)).not.toBeNull();
  expect(button(dialogOf(page)!, "Use automatic")?.getAttribute("aria-disabled")).toBeNull();
});

test("while an action runs focus stays on its button, which does nothing; after a failure focus is back in the dialog", async () => {
  const fail: ((error: Error) => void)[] = [];
  const backend = customProject({ chooseThumbnail: () => new Promise<void>((_, reject) => fail.push(reject)) });
  const page = await render(<Workspace />, { backend });
  await settle();
  await openChangeThumbnail(page);
  const dialog = dialogOf(page)!;
  const upload = button(dialog, "Upload image")!;
  let opened = 0;
  dialog.querySelector<HTMLInputElement>("input[type='file']")!.click = () => {
    opened += 1;
  };
  upload.focus();
  await pickFile(page, new File(["png"], "shot.png", { type: "image/png" }));

  // Busy: the pressed button keeps focus and says so; neither button starts anything.
  expect(document.activeElement).toBe(upload);
  expect(text(upload)).toBe("Uploading…");
  expect([upload.disabled, upload.getAttribute("aria-disabled"), upload.getAttribute("aria-busy")]).toEqual([false, "true", "true"]);
  expect(button(dialog, "Use automatic")!.getAttribute("aria-disabled")).toBe("true");
  await click(upload);
  await click(button(dialog, "Use automatic"));
  expect(opened).toBe(0);
  expect(backend.calls.filter((call) => call.name === "resetThumbnail")).toEqual([]);

  // Focus left the dialog meanwhile (the browser's file picker gives it to the page): the failure brings it back.
  upload.blur();
  await act(async () => fail[0]!(new Error("offline")));
  await settle();
  expect(text(dialog.querySelector("[role='alert']")!)).toBe("The image couldn't be uploaded. Try again.");
  expect(document.activeElement).toBe(button(dialog, "Upload image")!);
  expect(button(dialog, "Upload image")!.getAttribute("aria-disabled")).toBeNull();
});

test("a failed reset after a second click beside the busy button puts focus back on Use automatic, so Enter retries", async () => {
  const fail: ((error: Error) => void)[] = [];
  const backend = customProject({ resetThumbnail: () => new Promise<void>((_, reject) => fail.push(reject)) });
  const page = await render(<Workspace />, { backend });
  await settle();
  await openChangeThumbnail(page);
  const dialog = dialogOf(page)!;
  const reset = button(dialog, "Use automatic")!;
  reset.focus();
  await click(reset);
  // The second click of a double click lands on the dialog itself, which takes focus.
  const surface = dialog as HTMLElement;
  surface.focus();
  expect(document.activeElement).not.toBe(reset);
  await act(async () => fail[0]!(new Error("offline")));
  await settle();
  expect(text(dialog.querySelector("[role='alert']")!)).toBe("The thumbnail couldn't be changed. Try again.");
  expect(document.activeElement).toBe(button(dialog, "Use automatic")!);
  expect(backend.calls.filter((call) => call.name === "resetThumbnail").length).toBe(1);
});

import { afterEach, beforeEach, expect, test } from "bun:test";
import type { OrganizationSummary, ProjectInfo, ProjectSite, WorkspaceProject } from "@critiqs/core";
import type { NewProject, ReviewLinkSummary } from "../src/backend.ts";
import { routeOf } from "../src/route.ts";
import { Workspace } from "../src/ui/Workspace.tsx";
import { act } from "react";
import { button, click, fakeAuth, fakeBackend, fakeClipboard, labelled, refusingClipboard, render, rerender, settle, text, type } from "./render.tsx";

// The workspace at /workspace: paste a link to land on its review page, or
// pick up a project below, with its open and unread comments.

const EXTENSION = "https://chromewebstore.google.com/detail/critiqs";
const LIVE = { version: 1, live: true, builds: false, allowCritiqs: false };
const HOUR = 3_600_000;

let assigned: string[] = [];
const realLocation = window.location;
beforeEach(() => {
  assigned = [];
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

/** A row as people read it: name, details, then each action. */
const rowParts = (row: Element) => [row.querySelector("strong")?.textContent, text(row.querySelector(".note")!), ...[...row.querySelectorAll(".workspace-row-actions > *")].map((action) => action.textContent)];
const names = (backend: ReturnType<typeof fakeBackend>) => backend.calls.map((call) => call.name).filter((name) => name !== "syncReviewer");
const creates = (backend: ReturnType<typeof fakeBackend>) => backend.calls.filter((call) => call.name === "createProject").map((call) => call.args[0] as NewProject);

async function paste(page: Element, value: string) {
  await type(labelled(page, "Prototype link"), value);
  await click(button(page, "Review"));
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

test("/workspace is the workspace, and every other page still resolves", () => {
  expect(routeOf("/workspace")).toEqual({ page: "workspace" });
  expect(routeOf("/workspace/")).toEqual({ page: "workspace" });
  expect(routeOf("/workspace/more")).toEqual({ page: "start" });
  expect(routeOf("/start")).toEqual({ page: "start" });
  expect(routeOf("/r/abcdefghijklmnopqrstuvwxyz")).toEqual({ page: "review", key: "abcdefghijklmnopqrstuvwxyz" });
  expect(routeOf("/review-links/p1")).toEqual({ page: "review-links", projectId: "p1" });
  expect(routeOf("/t", "", "#key")).toEqual({ page: "thread", key: "key" });
  expect(routeOf("/t/key")).toEqual({ page: "thread", key: "key" });
  expect(routeOf("/setup/s1")).toEqual({ page: "setup", id: "s1" });
  expect(routeOf("/allow-critiqs")).toEqual({ page: "allow-critiqs", projectId: null, origin: null });
});

test("signed out, it asks to sign in and points newcomers to Get started", async () => {
  const backend = workspaceBackend();
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend, auth: fakeAuth(null) });
  expect(text(page)).toContain("Your workspace");
  expect(text(page)).toContain("Sign in to see your projects and their comments.");
  expect(button(page, "Sign in with email")).toBeDefined();
  expect(page.querySelector("a[href='/start']")?.textContent).toBe("Get started");
  expect(document.title).toBe("Workspace · Critiqs");
  expect(names(backend)).toEqual([]);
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
  const rows = [...page.querySelectorAll(".workspace-row")].map(rowParts);
  expect(rows[0]).toEqual(["Checkout", "acme.com · 3 open · 1 unread · 3h", "Open review", "Copy link", "Manage", "Open prototype"]);
  // Counts still loading: the row shows without them.
  expect(rows[1]).toEqual(["Docs", "No address yet · 5h", "Manage"]);
  expect(rows[2]).toEqual(["Partner site", "partner.com · No open comments · 2h", "Open prototype"]);
  // No comments yet says only that.
  expect(rows[3]).toEqual(["Fresh", "fresh.dev · No comments yet", "Open review", "Copy link", "Manage", "Open prototype"]);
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
  expect([...page.querySelectorAll(".workspace-row strong")].map((name) => name.textContent)).toEqual(["Docs"]);
  await type(search, "check");
  expect([...page.querySelectorAll(".workspace-row strong")].map((name) => name.textContent)).toEqual(["Checkout"]);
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
  expect([...page.querySelectorAll(".workspace-row strong")].map((name) => name.textContent)).toEqual(["Client app"]);
});

test("Copy link gets the project's link, or makes one, and copies it", async () => {
  const clipboard = fakeClipboard();
  const backend = workspaceBackend({ workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/" })], complete: true } } });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  await click(button(page, "Copy link"));
  await settle();
  expect(names(backend)).toEqual(["listReviewLinks", "createReviewLink"]);
  expect(clipboard.text).toBe("https://critiqs.app/r/newkey");
  expect(button(page, "Copied")).toBeDefined();
});

test("Open review on a row with a local address says why, with the install steps", async () => {
  const backend = workspaceBackend({ workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "http://localhost:3000/" })], complete: true } } });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  expect(button(page, "Copy link")).toBeUndefined();
  await click(button(page, "Open review"));
  expect(text(page.querySelector(".workspace-row")!)).toContain("This address only opens on your computer, so it can't open here.");
  expect(page.querySelector(".workspace-row a[href$='/setup/p1']")?.textContent).toBe("Install Critiqs");
  expect(names(backend)).toEqual([]);
});

test("an older backend lists the person's own projects, without counts or activity", async () => {
  const mine = [{ _id: "p1", name: "Checkout", tags: [], createdAt: 0, reviewUrl: "https://acme.com/", isOwner: true } satisfies ProjectInfo];
  const backend = fakeBackend({ workspace: false, reviewLinks: LIVE, organizations: [org("o1", "Acme", true)], mine });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  expect(rowParts(page.querySelector(".workspace-row")!)).toEqual(["Checkout", "acme.com", "Open review", "Copy link", "Manage", "Open prototype"]);
});

test("no projects yet: says how to start", async () => {
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend: workspaceBackend() });
  expect(text(page)).toContain("No projects yet. Paste a link above to start reviewing it.");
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
    else await click(button(page, "Open review"));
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
  await click(button(page, "Review"));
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
  await click(button(again, "Review"));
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
  await click(button(page, "Open review"));
  await settle();
  expect(assigned).toHaveLength(1);
  const shown = new Event("pageshow");
  Object.defineProperty(shown, "persisted", { value: true });
  await act(async () => void window.dispatchEvent(shown));
  expect(button(page, "Open review")?.disabled).toBe(false);
});

test("a refused copy says so at once and offers the link selected, to copy by hand", async () => {
  refusingClipboard();
  const backend = workspaceBackend({
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/" })], complete: true } },
    listReviewLinks: async () => [link({})],
    copyReviewLink: async () => "https://critiqs.app/r/key",
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  await click(button(page, "Copy link"));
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
  const [first, second] = [...page.querySelectorAll(".workspace-row")].map((row) => button(row, "Open review"));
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
  await type(labelled(page, "Prototype link"), "https://beta.com/");
  await click(button(page, "Review"));
  await click(button(page.querySelector(".workspace-row")!, "Open review"));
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
  await click(button(page, "Review"));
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
const siteMenu = (page: Element) => button(page, "Choose a site");
const menuItems = () => [...document.querySelectorAll(".menu .menu-item")].map((item) => text(item));

test("one site: a plain Open review, with no site menu", async () => {
  const backend = workspaceBackend({
    sites: true,
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/" })], complete: true } },
    projectSites: { p1: [SITES[0]!] },
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  expect(rowParts(page.querySelector(".workspace-row")!)).toEqual(["p1", "acme.com · No comments yet", "Open review", "Copy link", "Manage", "Open prototype"]);
  expect(siteMenu(page)).toBeUndefined();
});

test("an owner's row lists every site, primary first and marked; choosing one opens that site's link at the review address's path", async () => {
  const backend = workspaceBackend({
    sites: true,
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/app" })], complete: true } },
    projectSites: { p1: SITES },
    listReviewLinks: async () => [link({ linkId: "prod", origin: "https://acme.com", startPath: "/app" })],
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  expect(rowParts(page.querySelector(".workspace-row")!)).toEqual(["p1", "acme.com · No comments yet", "Open review", "Copy link", "Manage", "Open prototype"]);
  const toggle = siteMenu(page)!;
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  await click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(menuItems()).toEqual(["Production(default)", "QA", "admin.acme.com"]);

  await click([...document.querySelectorAll<HTMLElement>(".menu .menu-item")][1]);
  await settle();
  // QA has no link yet, so its owner makes one for the review address's path there.
  expect(names(backend)).toEqual(["listReviewLinks", "createReviewLink"]);
  expect(backend.calls.find((call) => call.name === "createReviewLink")?.args.slice(0, 2)).toEqual(["p1", "https://qa.acme.com/app"]);
  expect(assigned).toEqual(["https://critiqs.app/r/newkey"]);
  expect(document.querySelector(".menu")).toBeNull();
});

test("the site menu closes on Escape and gives focus back to its button", async () => {
  const backend = workspaceBackend({
    sites: true,
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/" })], complete: true } },
    projectSites: { p1: SITES },
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  const toggle = siteMenu(page)!;
  await click(toggle);
  await settle();
  expect(document.activeElement?.textContent).toContain("Production");
  await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  expect(document.querySelector(".menu")).toBeNull();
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
  // Members still get no Copy link or Manage.
  expect(rowParts(page.querySelector(".workspace-row")!)).toEqual(["p1", "acme.com · No comments yet", "Open review", "Open prototype"]);
  await click(siteMenu(page));
  expect(menuItems()).toEqual(["Production(default)", "admin.acme.com"]);
  await click([...document.querySelectorAll<HTMLElement>(".menu .menu-item")][1]);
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
  await click(button(page, "Open review"));
  await settle();
  expect(text(page)).toContain("That site has no review link you can open now.");
  expect(assigned).toEqual([]);
});

test("a backend without sites keeps today's row: no site menu, and members get no Open review", async () => {
  const backend = workspaceBackend({
    workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl: "https://acme.com/" }), project("p2", { reviewUrl: "https://acme.com/", isOwner: false })], complete: true } },
    projectSites: { p1: SITES, p2: SITES },
  });
  const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
  const rows = [...page.querySelectorAll(".workspace-row")].map(rowParts);
  expect(rows).toEqual([
    ["p1", "acme.com · No comments yet", "Open review", "Copy link", "Manage", "Open prototype"],
    ["p2", "acme.com · No comments yet", "Open prototype"],
  ]);
  expect(siteMenu(page)).toBeUndefined();
});

// A project whose review address is missing, local, or hidden by its owners still opens its other sites.
for (const [scenario, reviewUrl] of [
  ["no review address", null],
  ["a local review address", "http://localhost:3000/home"],
  ["a hidden primary site", "https://app.acme.com/home"],
] as const) {
  test(`Open review and Copy link use the project's listed site with ${scenario}`, async () => {
    const clipboard = fakeClipboard();
    const backend = workspaceBackend({
      sites: true,
      workspaceState: { status: "ready", data: { projects: [project("p1", { reviewUrl })], complete: true } },
      projectSites: { p1: [{ origin: "https://qa.acme.com", name: "QA", primary: false, linked: true }] },
      createReviewLink: async (_id, address) => ({ linkId: "new" as never, key: "k", url: `https://critiqs.app/r/${new URL(address).hostname}`, status: "checking" as const }),
    });
    const page = await render(<Workspace extensionUrl={EXTENSION} />, { backend });
    const row = page.querySelector(".workspace-row")!;
    expect(button(row, "Choose a site")).toBeUndefined();
    await click(button(row, "Copy link"));
    await settle();
    expect(clipboard.text).toBe("https://critiqs.app/r/qa.acme.com");
    await click(button(row, "Open review"));
    await settle();
    expect(assigned).toEqual(["https://critiqs.app/r/qa.acme.com"]);
  });
}

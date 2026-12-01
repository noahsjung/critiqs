import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PanelSignIn, ProjectInfo, ProjectSite } from "@critiqs/core";
import { act } from "react";
import type { ReviewLinkSummary, ReviewOpen, ReviewReady } from "../src/backend.ts";
import type { PanelOptions } from "../src/shared.ts";
import { type ReviewHost, ReviewHostContext, ReviewPage } from "../src/ui/ReviewPage.tsx";
import { button, click, fakeAuth, fakeBackend, render, settle, text } from "./render.tsx";

// The review page's site control: a project open on several sites (QA,
// production, an admin app) switches between them from the bar, keeping the
// page shown, for the people who get its sites.

const frameWindows = new WeakMap<HTMLIFrameElement, { postMessage(): void }>();
Object.defineProperty(HTMLIFrameElement.prototype, "contentWindow", {
  configurable: true,
  get(this: HTMLIFrameElement) {
    if (!frameWindows.has(this)) frameWindows.set(this, { postMessage() {} });
    return frameWindows.get(this);
  },
});

const KEY = "e3wpz767dgupur6kns2ox725mg";
const FRAME = `http://v-${"abcdefghijklmnopqrstuvwxyz"}.review.localhost:5960`;
const SITES: ProjectSite[] = [
  { origin: "https://shop.example.com", name: "Production", primary: true, linked: true },
  { origin: "https://qa.shop.example.com", name: "QA", primary: false, linked: false },
  { origin: "https://admin.shop.example.com", name: null, primary: false, linked: true },
];

function ready(source: ReviewReady["source"] = { kind: "site", origin: "https://shop.example.com" }, projectId: string | null = "p1"): ReviewOpen {
  return {
    kind: "ready",
    entry: { origin: FRAME, path: "/products/42", leaseId: "lease-1", renewalSecret: "renewal-secret", expiresAt: Date.now() + 600_000, renewEveryMs: 300_000 },
    projectId,
    projectName: projectId === null ? null : "Shop",
    source,
  };
}

function fakeHost() {
  const mounted: { options: PanelOptions; updates: Partial<PanelOptions>[] }[] = [];
  const host: ReviewHost = {
    deployment: { backendUrl: "https://backend.convex.cloud", siteUrl: "https://backend.convex.site", signInUrl: "https://backend.convex.site", transport: "convex", signIn: null },
    session: { acceptPanelSignIn: () => undefined } as unknown as ReviewHost["session"],
    mountPanel: async () => (_container, options) => {
      const entry = { options, updates: [] as Partial<PanelOptions>[] };
      mounted.push(entry);
      return { ready: Promise.resolve(), update: (changes) => void entry.updates.push(changes), destroy: () => undefined };
    },
    signInClient: undefined as PanelSignIn | undefined,
    extensionUrl: "https://extension.example/critiqs",
    framePolicy: async () => "frame-ancestors 'none'; frame-src http://*.review.localhost:5960",
  };
  const surface = () => [mounted[0]!.options, ...mounted[0]!.updates].reduce<PanelOptions["review"]>((current, update) => update.review ?? current, undefined)!;
  return { host, surface };
}

const project = (isOwner: boolean): ProjectInfo => ({ _id: "p1", name: "Shop", tags: [], createdAt: 0, reviewUrl: "https://shop.example.com/", isOwner });

let assigned: string[] = [];
const realAssign = window.location.assign;
beforeEach(() => {
  assigned = [];
  window.location.assign = (url: string | URL) => void assigned.push(String(url));
});
afterEach(() => {
  window.location.assign = realAssign;
  // The bar follows the frame into the address; the next page opens where its link starts.
  window.history.replaceState(null, "", "/");
});

async function open(backend: ReturnType<typeof fakeBackend>, signedIn = true) {
  const { host, surface } = fakeHost();
  const container = await render(<ReviewHostContext.Provider value={host}><ReviewPage linkKey={KEY} /></ReviewHostContext.Provider>, { backend, auth: fakeAuth(signedIn ? "sam@acme.com" : null) });
  await settle();
  await settle();
  return { container, surface };
}

/** The site control's button, which is the site's name and its chevron: only with more than one site. */
const siteMenu = (container: Element) => container.querySelector<HTMLButtonElement>('.review-source button[aria-haspopup="menu"]') ?? undefined;
/** The open menu's sites, the current one checked. */
const menuItems = () => [...document.querySelectorAll(".menu .menu-item")].map((item) => `${item.getAttribute("aria-checked") === "true" ? "✓ " : ""}${text(item).replace(/^✓/, "")}`);

async function choose(name: string) {
  await click([...document.querySelectorAll<HTMLElement>(".menu .menu-item")].find((item) => text(item).replace(/^✓/, "") === name));
  await settle();
}

const links = [{ linkId: "admin", kind: "site", origin: "https://admin.shop.example.com", startPath: "/", status: "active", paused: false, createdAt: 1 } as ReviewLinkSummary];

test("one site: the bar shows the host as plain text, with nothing to switch to", async () => {
  const { container } = await open(fakeBackend({ sites: true, openReviewLink: async () => ready(), project: project(true), projectSites: { p1: [SITES[0]!] } }));
  expect(container.querySelector(".review-source button") === null).toBe(true);
  expect(container.querySelector(".review-source strong")?.textContent).toBe("shop.example.com");
});

test("an owner switches to another site at the page shown, through that site's link, in this tab", async () => {
  const backend = fakeBackend({
    sites: true,
    openReviewLink: async () => ready(),
    project: project(true),
    projectSites: { p1: SITES },
    listReviewLinks: async () => links,
    copyReviewLink: async (linkId) => `https://critiqs.app/r/key-of-${linkId}`,
  });
  const { container, surface } = await open(backend);
  // The site's name and its chevron are one button, named by the name it shows.
  const toggle = siteMenu(container)!;
  expect(toggle.querySelector("strong")?.textContent).toBe("shop.example.com");
  expect(toggle.textContent).toBe("shop.example.com");
  expect(toggle.querySelector("svg")).not.toBeNull();
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  await click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(menuItems()).toEqual(["✓ Production", "QA", "admin.shop.example.com"]);
  // The current site again changes nothing.
  await choose("Production");
  expect(assigned).toEqual([]);

  await act(async () => surface().onState!({ url: `${FRAME}/checkout`, viewport: { width: 1000 } } as never));
  await click(siteMenu(container));
  await choose("admin.shop.example.com");
  expect(assigned).toEqual(["https://critiqs.app/r/key-of-admin#/checkout"]);
  expect(backend.calls.map((call) => call.name).filter((name) => ["listReviewLinks", "copyReviewLink", "createReviewLink", "siteReviewLink"].includes(name))).toEqual(["listReviewLinks", "copyReviewLink"]);
});

test("a member gets only the sites a link is served to them on, through that link, making none", async () => {
  const backend = fakeBackend({
    sites: true,
    openReviewLink: async () => ready(),
    project: project(false),
    projectSites: { p1: SITES },
    siteReviewLink: async (_projectId, origin, path) => `https://critiqs.app/r/served-${new URL(origin).host}#${path}`,
  });
  const { container } = await open(backend);
  await click(siteMenu(container));
  expect(menuItems()).toEqual(["✓ Production", "admin.shop.example.com"]);
  await choose("admin.shop.example.com");
  expect(backend.calls.filter((call) => call.name === "siteReviewLink").map((call) => call.args)).toEqual([["p1", "https://admin.shop.example.com", "/products/42"]]);
  expect(backend.calls.some((call) => call.name === "listReviewLinks" || call.name === "createReviewLink")).toBe(false);
  expect(assigned).toEqual(["https://critiqs.app/r/served-admin.shop.example.com#/products/42"]);
});

test("a shared build has no site control, and neither does someone signed out", async () => {
  const shared = await open(fakeBackend({ sites: true, openReviewLink: async () => ready({ kind: "share", origin: "https://build.example.com", expiresAt: Date.now() + 86_400_000 }), project: project(true), projectSites: { p1: SITES } }));
  expect(siteMenu(shared.container)).toBeUndefined();
  const signedOut = await open(fakeBackend({ sites: true, openReviewLink: async () => ready(undefined, null), projectSites: { p1: SITES } }), false);
  expect(siteMenu(signedOut.container)).toBeUndefined();
});

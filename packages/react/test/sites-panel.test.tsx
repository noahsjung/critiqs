import { afterEach, expect, test } from "bun:test";
import type { Anchor, ThreadDetail, ThreadSummary } from "@critiqs/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App } from "../src/App.tsx";
import { Session } from "../src/session.ts";
import { TransportContext } from "../src/transport.ts";
import { type FakeBackend, fakeTransport } from "./fake-transport.tsx";

// One project, several sites (local, QA, production): the comments panel lists
// this site's comments as before and keeps other sites' behind one button,
// without drawing their pins here.

const originalUrl = window.location.href;
const SIGN_IN = "https://auth.example";
const SCREEN = "patient-engagement";

function anchorAt(url: string, options: { screen?: string; purposeId?: string } = {}): Anchor {
  return {
    screen: options.screen ?? SCREEN,
    viewState: {},
    scope: "shared",
    target: {
      purposeId: options.purposeId ?? "review",
      recordKey: null,
      clues: { tagName: "button", role: null, label: "Review", path: "main:1/button:1" },
    },
    evidence: { url, capturedAt: 1, revision: "v1", persona: null, viewport: { width: 800, height: 600 }, marker: null, userAgent: null },
  };
}

/** A thread by `author`, left at `url`; `at` orders activity. */
function summary(id: string, author: string, url: string, at: number, options: { screen?: string; purposeId?: string } = {}): ThreadSummary {
  return {
    _id: id,
    status: "open",
    anchor: anchorAt(url, options),
    location: null,
    tags: [],
    createdAt: at,
    lastMessageAt: at,
    messageCount: 1,
    unread: false,
    preview: { body: `${author}'s comment`, authorName: author, authorImageUrl: null },
  };
}

function detail(thread: ThreadSummary): ThreadDetail {
  return {
    _id: thread._id,
    status: "open",
    anchor: thread.anchor,
    tags: [],
    capture: { status: "failed", failureReason: "Blocked by the browser." },
    createdAt: thread.createdAt,
    lastMessageAt: thread.lastMessageAt,
    messageCount: 1,
    projectId: "project",
    statusChangedByName: null,
    reattachedByName: null,
    readState: { lastReadAt: thread.lastMessageAt, manualUnread: false },
    messages: [
      {
        _id: `${thread._id}-message`,
        body: thread.preview!.body,
        createdAt: thread.createdAt,
        editedAt: null,
        revision: "v1",
        author: { name: thread.preview!.authorName, imageUrl: null },
        isMine: false,
        reactions: [],
        mentions: [],
      },
    ],
  };
}

const THREADS = [
  summary("here", "Hana", "https://qa.acme.com/y", 1),
  summary("production", "Pat", "https://acme.com/x", 5),
  summary("local-new", "Lee", "http://localhost:3000/x", 4),
  summary("local-old", "Lou", "http://localhost:5173/", 3),
  summary("unreadable", "Bo", "not an address", 2),
];

const backend: FakeBackend = { project: { _id: "project", name: "Pilot", tags: [], createdAt: 1, reviewUrl: null, isOwner: true }, threads: THREADS, thread: undefined };

let root: Root | null = null;
let host: HTMLElement | null = null;
let page: HTMLElement | null = null;
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  page?.remove();
  page = null;
  backend.thread = undefined;
  backend.sites = undefined;
  backend.threads = THREADS;
  localStorage.clear();
  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(originalUrl);
});

/** The element every thread was left on, shown on this page. */
function renderTarget() {
  page = document.createElement("main");
  const button = document.createElement("button");
  button.setAttribute("data-critiqs-id", "review");
  button.textContent = "Review";
  button.getBoundingClientRect = () => new DOMRect(40, 80, 120, 30);
  button.getClientRects = () => [new DOMRect(40, 80, 120, 30)] as unknown as DOMRectList;
  (button as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true;
  page.append(button);
  document.body.append(page);
}

async function mount(url: string, options: { openThread?: string; projectId?: string; usePathScreen?: boolean } | string = {}) {
  const opts = typeof options === "string" ? { openThread: options } : options;
  const projectId = opts.projectId ?? "project";
  backend.project = { ...backend.project!, _id: projectId };
  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(url);
  const payload = btoa(JSON.stringify({ sub: "dana", name: "Dana", email: "dana@example.com" }));
  localStorage.setItem(
    `critiqs:session:${SIGN_IN}`,
    JSON.stringify({ accessToken: `header.${payload}.signature`, refreshToken: "fixture-token", expiresAt: Date.now() + 900_000 }),
  );
  localStorage.setItem("critiqs:sidebar-open", JSON.stringify(true));
  renderTarget();
  host = document.createElement("critiqs-root");
  document.body.append(host);
  const shadow = host.attachShadow({ mode: "open" });
  const container = document.createElement("div");
  shadow.append(container);
  root = createRoot(container);
  const session = new Session(SIGN_IN, localStorage, async () => new Response(null, { status: 204 }));
  await act(async () =>
    root!.render(
      <TransportContext.Provider value={fakeTransport(backend)}>
        <App
          props={{
            projectId,
            ...(opts.usePathScreen === true ? {} : { getContext: () => ({ screen: SCREEN, viewState: {} }) }),
          }}
          deployment={{ backendUrl: "https://backend.convex.cloud", siteUrl: "https://backend.convex.site", signInUrl: SIGN_IN, transport: "convex", signIn: null }}
          session={session}
          host={host!}
          shadow={host!.shadowRoot!}
          {...(opts.openThread === undefined ? {} : { openThread: opts.openThread })}
        />
      </TransportContext.Provider>,
    ),
  );
  await frames();
  await act(async () => shadow.querySelector<HTMLButtonElement>('[aria-label="Comment mode"]')!.click());
  await frames();
  return shadow;
}

async function unmountApp() {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  page?.remove();
  page = null;
}

async function frames(count = 3) {
  for (let i = 0; i < count; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
}

const authors = (scope: ParentNode) => Array.from(scope.querySelectorAll(".entry .author")).map((name) => name.textContent);
const section = (scope: ParentNode, label: string) => scope.querySelector<HTMLElement>(`section[aria-label="${label}"]`);
const pinned = (shadow: ShadowRoot) => Array.from(shadow.querySelectorAll<HTMLButtonElement>(".pin")).map((pin) => pin.getAttribute("aria-label"));
const otherSitesButton = (shadow: ShadowRoot) => section(shadow, "Other sites")!.querySelector<HTMLButtonElement>("button")!;
const crossSiteSwitch = (shadow: ShadowRoot) => shadow.querySelector<HTMLButtonElement>('.cross-site-toggle button[role="switch"]');
const threadWindow = (shadow: ShadowRoot) => shadow.querySelector<HTMLElement>('section[aria-label="Comment thread"]');

test("on QA, QA's comments show as before; other sites' wait behind one button and draw no pins", async () => {
  const shadow = await mount("https://qa.acme.com/x");

  // A comment whose saved address can't be read counts as this site.
  expect(authors(section(shadow, "In this view")!)).toEqual(["Bo", "Hana"]);
  expect(otherSitesButton(shadow).textContent).toBe("3 on other sites");
  expect(otherSitesButton(shadow).getAttribute("aria-expanded")).toBe("false");
  expect(authors(section(shadow, "Other sites")!)).toEqual([]);
  expect(pinned(shadow).sort()).toEqual(["Open comment by Bo", "Open comment by Hana"]);
});

test("opening other sites lists each under its name, newest first; every local address is one Local site", async () => {
  const shadow = await mount("https://qa.acme.com/x");
  await act(async () => otherSitesButton(shadow).click());

  const others = section(shadow, "Other sites")!;
  expect(otherSitesButton(shadow).textContent).toBe("Hide other sites");
  expect(otherSitesButton(shadow).getAttribute("aria-expanded")).toBe("true");
  expect(Array.from(others.querySelectorAll(".site-title")).map((title) => title.textContent)).toEqual(["acme.com", "Local"]);
  expect(authors(section(others, "acme.com")!)).toEqual(["Pat"]);
  expect(authors(section(others, "Local")!)).toEqual(["Lee", "Lou"]);
  // Opening the list draws no more pins.
  expect(pinned(shadow).sort()).toEqual(["Open comment by Bo", "Open comment by Hana"]);

  await act(async () => otherSitesButton(shadow).click());
  expect(authors(others)).toEqual([]);
});

test("each other site is headed by the name its owners gave it, else its host", async () => {
  backend.sites = [
    { origin: "https://acme.com", name: "Production", primary: true, linked: true },
    { origin: "https://qa.acme.com", name: "QA", primary: false, linked: true },
  ];
  const shadow = await mount("https://qa.acme.com/x");
  await act(async () => otherSitesButton(shadow).click());

  const others = section(shadow, "Other sites")!;
  expect(Array.from(others.querySelectorAll(".site-title")).map((title) => title.textContent)).toEqual(["Production", "Local"]);
  expect(authors(section(others, "Production")!)).toEqual(["Pat"]);
});

test("www. and the bare host are one site only where the project's sites say so: pins, this view and other sites agree", async () => {
  // Someone who gets no sites: each origin is its own site, as the server's rule can't be known here.
  let shadow = await mount("https://www.acme.com/x");
  expect(authors(section(shadow, "In this view")!)).toEqual(["Bo"]);
  expect(pinned(shadow)).toEqual(["Open comment by Bo"]);
  await act(async () => otherSitesButton(shadow).click());
  expect(authors(section(shadow, "acme.com")!)).toEqual(["Pat"]);
  await act(async () => root?.unmount());
  host?.remove();
  page?.remove();

  // The project's sites list both forms as one site: the bare host's comments are this site's.
  backend.sites = [{ origin: "https://acme.com", forms: ["https://acme.com", "https://www.acme.com"], name: "Production", primary: true, linked: true }];
  shadow = await mount("https://www.acme.com/x");
  expect(authors(section(shadow, "In this view")!)).toEqual(["Pat", "Bo"]);
  expect(pinned(shadow).sort()).toEqual(["Open comment by Bo", "Open comment by Pat"]);
  expect(otherSitesButton(shadow).textContent).toBe("3 on other sites");
});

test("www. before a public suffix stays its own site: the suffix's comments draw no pins there", async () => {
  backend.threads = [summary("here", "Hana", "https://www.github.io/y", 1), summary("suffix", "Pat", "https://github.io/x", 5)];
  backend.sites = [
    { origin: "https://github.io", forms: ["https://github.io"], name: null, primary: true, linked: true },
    { origin: "https://www.github.io", forms: ["https://www.github.io", "https://www.www.github.io"], name: "Ours", primary: false, linked: true },
  ];
  const shadow = await mount("https://www.github.io/x");
  expect(pinned(shadow)).toEqual(["Open comment by Hana"]);
  await act(async () => otherSitesButton(shadow).click());
  expect(authors(section(shadow, "github.io")!)).toEqual(["Pat"]);
});

test("a comment on another site opened from its link opens the list, so its row shows", async () => {
  backend.thread = detail(THREADS[1]!);
  const shadow = await mount("https://qa.acme.com/x", "production");
  await frames();

  expect(otherSitesButton(shadow).getAttribute("aria-expanded")).toBe("true");
  expect(authors(section(shadow, "acme.com")!)).toEqual(["Pat"]);
  // Collapsing it again is still the reviewer's choice.
  await act(async () => otherSitesButton(shadow).click());
  expect(authors(section(shadow, "Other sites")!)).toEqual([]);
});

test("opening a comment left on another site still shows its pin here", async () => {
  backend.thread = detail(THREADS[1]!);
  const shadow = await mount("https://qa.acme.com/x");
  await act(async () => otherSitesButton(shadow).click());
  const pat = Array.from(section(shadow, "acme.com")!.querySelectorAll<HTMLButtonElement>(".entry")).find((entry) => entry.textContent?.includes("Pat"))!;
  await act(async () => pat.click());
  await frames();

  expect(pinned(shadow)).toContain("Open comment by Pat, from acme.com");
  expect(pinned(shadow)).not.toContain("Open comment by Lee");
});

test("on a local address, local comments are this site's and the others wait behind the button", async () => {
  const shadow = await mount("http://localhost:4000/x");

  expect(authors(section(shadow, "In this view")!)).toEqual(["Lee", "Lou", "Bo"]);
  expect(otherSitesButton(shadow).textContent).toBe("2 on other sites");
});

test("a panel that can't read its page's address lists and pins every comment as before", async () => {
  const shadow = await mount("about:blank");

  expect(section(shadow, "Other sites")).toBeNull();
  expect(crossSiteSwitch(shadow)).toBeNull();
  expect(authors(section(shadow, "In this view")!)).toEqual(["Pat", "Lee", "Lou", "Bo", "Hana"]);
  expect(pinned(shadow)).toHaveLength(5);
});

test("when there are no cross-site threads, the cross-site pins toggle is hidden", async () => {
  backend.threads = [summary("local-only", "Lee", "http://localhost:3000/pricing", 4, { screen: "/pricing" })];
  const shadow = await mount("http://localhost:5173/pricing", { usePathScreen: true });

  expect(crossSiteSwitch(shadow)).toBeNull();
  expect(section(shadow, "Other sites")).toBeNull();
  expect(authors(section(shadow, "In this view")!)).toEqual(["Lee"]);
});

test("toggling cross-site pins on localhost matches path routes across origins, renders host badges on pins and sidebar entries, and toggles cleanly back off", async () => {
  backend.threads = [
    summary("local-here", "Lee", "http://localhost:5173/pricing", 1, { screen: "/pricing" }),
    summary("qa-here", "Maya", "https://qa.example.com/pricing/", 5, { screen: "/pricing/" }),
    summary("staging-other-route", "Sam", "https://staging.example.com/settings", 4, { screen: "/settings" }),
  ];
  const shadow = await mount("http://localhost:5173/pricing", { usePathScreen: true });

  // Default: OFF. Other sites stay collapsed and no cross-site pins appear on localhost.
  const toggle = crossSiteSwitch(shadow)!;
  expect(toggle).not.toBeNull();
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(section(shadow, "Other sites")).not.toBeNull();
  expect(pinned(shadow)).toEqual(["Open comment by Lee"]);
  expect(shadow.querySelectorAll(".entry .site-badge")).toHaveLength(0);

  // Turn ON: QA thread on /pricing/ matches localhost /pricing, pins on page with host badge, and gets sidebar host badge.
  await act(async () => toggle.click());
  await frames();

  expect(crossSiteSwitch(shadow)!.getAttribute("aria-checked")).toBe("true");
  expect(section(shadow, "Other sites")).toBeNull();
  expect(authors(section(shadow, "In this view")!)).toEqual(["Maya", "Lee"]);
  expect(authors(section(shadow, "Other screens")!)).toEqual(["Sam"]);

  // Sidebar items: cross-site entries carry host badges; local entry does not.
  const inViewEntries = Array.from(section(shadow, "In this view")!.querySelectorAll(".entry"));
  expect(inViewEntries[0]!.querySelector(".site-badge")?.textContent).toBe("qa.example.com");
  expect(inViewEntries[1]!.querySelector(".site-badge")).toBeNull();
  expect(section(shadow, "Other screens")!.querySelector(".site-badge")?.textContent).toBe("staging.example.com");

  // Pins on page: local pin has no host badge; QA pin has cross-site host badge; other-route staging has no pin here.
  expect(pinned(shadow).sort()).toEqual(["Open comment by Lee", "Open comment by Maya, from qa.example.com"]);
  const crossPin = shadow.querySelector<HTMLButtonElement>(".pin.cross-site")!;
  expect(crossPin).not.toBeNull();
  expect(crossPin.querySelector(".pin-site")?.textContent).toBe("qa.example.com");

  // Turn back OFF: restores default Other sites grouping and removes cross-site pins.
  await act(async () => crossSiteSwitch(shadow)!.click());
  await frames();

  expect(crossSiteSwitch(shadow)!.getAttribute("aria-checked")).toBe("false");
  expect(section(shadow, "Other sites")).not.toBeNull();
  expect(pinned(shadow)).toEqual(["Open comment by Lee"]);
});

test("missing-element cross-site threads fall back gracefully without crashing or rendering off-screen pins", async () => {
  const missingQa = summary("qa-missing", "Maya", "https://qa.example.com/pricing", 5, { screen: "/pricing", purposeId: "deleted-banner" });
  backend.threads = [missingQa];
  backend.thread = detail(missingQa);
  const shadow = await mount("http://localhost:5173/pricing", { usePathScreen: true });

  await act(async () => crossSiteSwitch(shadow)!.click());
  await frames();

  expect(pinned(shadow)).toEqual([]);
  expect(section(shadow, "In this view")).toBeNull();
  const hiddenOnPage = section(shadow, "Hidden on this page")!;
  expect(hiddenOnPage).not.toBeNull();
  expect(authors(hiddenOnPage)).toEqual(["Maya"]);
  expect(hiddenOnPage.querySelector(".site-badge")?.textContent).toBe("qa.example.com");
  // Hidden rows without trigger hints omit the long warning copy in the sidebar; full details stay in the thread card.
  expect(hiddenOnPage.querySelector(".status-tag")).toBeNull();

  // Clicking the missing-anchor thread docks the thread window cleanly with Saved context and origin link.
  await act(async () => hiddenOnPage.querySelector<HTMLButtonElement>(".entry")!.click());
  await frames();

  const win = threadWindow(shadow)!;
  expect(win).not.toBeNull();
  expect(win.classList.contains("docked")).toBe(true);
  expect(win.querySelector(".site-origin-bar")?.textContent).toContain("qa.example.com");
  const originalLink = win.querySelector<HTMLAnchorElement>(".site-origin-link")!;
  expect(originalLink.getAttribute("href")).toBe("https://qa.example.com/pricing?critiqs=qa-missing");
  expect(originalLink.getAttribute("target")).toBe("_blank");
  expect(originalLink.getAttribute("rel")).toBe("noopener noreferrer");
});

test("clicking a cross-site thread while toggled on scrolls to and highlights its pin in-place while keeping Open original accessible", async () => {
  const qaThread = summary("qa-live", "Maya", "https://qa.example.com/pricing?tier=pro", 5, { screen: "/pricing" });
  backend.threads = [qaThread];
  backend.thread = detail(qaThread);
  const shadow = await mount("http://localhost:5173/pricing", { usePathScreen: true });

  const scrolled: Element[] = [];
  const targetButton = page!.querySelector("button")!;
  targetButton.scrollIntoView = () => {
    scrolled.push(targetButton);
  };

  await act(async () => crossSiteSwitch(shadow)!.click());
  await frames();

  const entry = section(shadow, "In this view")!.querySelector<HTMLButtonElement>(".entry")!;
  await act(async () => entry.click());
  await frames();

  // Stayed on localhost (no external jump), scrolled target into view, highlighted, and opened thread beside pin.
  expect(window.location.href).toBe("http://localhost:5173/pricing");
  expect(scrolled.map((element) => element === targetButton)).toEqual([true]);
  expect(shadow.querySelector(".highlight")).not.toBeNull();
  const win = threadWindow(shadow)!;
  expect(win).not.toBeNull();
  expect(win.classList.contains("docked")).toBe(false);
  expect(shadow.querySelector('.pin.cross-site[aria-expanded="true"]')).not.toBeNull();

  // Subtle origin bar shows source host and deep link to original site URL.
  expect(win.querySelector(".site-origin-bar .site-badge")?.textContent).toBe("qa.example.com");
  const originalLink = win.querySelector<HTMLAnchorElement>(".site-origin-link")!;
  expect(originalLink.getAttribute("href")).toBe("https://qa.example.com/pricing?tier=pro&critiqs=qa-live");
});

test("cross-site pins toggle persists across reloads per projectId and does not leak to another project", async () => {
  backend.threads = [summary("qa-live", "Maya", "https://qa.example.com/pricing", 5, { screen: "/pricing" })];
  let shadow = await mount("http://localhost:5173/pricing", { projectId: "project-a", usePathScreen: true });

  await act(async () => crossSiteSwitch(shadow)!.click());
  await frames();
  expect(localStorage.getItem("critiqs:other-site-pins:project-a")).toBe("true");
  expect(pinned(shadow)).toEqual(["Open comment by Maya, from qa.example.com"]);

  // Reloading project-a keeps cross-site pins active immediately.
  await unmountApp();
  shadow = await mount("http://localhost:5173/pricing", { projectId: "project-a", usePathScreen: true });
  expect(crossSiteSwitch(shadow)!.getAttribute("aria-checked")).toBe("true");
  expect(pinned(shadow)).toEqual(["Open comment by Maya, from qa.example.com"]);

  // Opening a different project starts OFF.
  await unmountApp();
  shadow = await mount("http://localhost:5173/pricing", { projectId: "project-b", usePathScreen: true });
  expect(crossSiteSwitch(shadow)!.getAttribute("aria-checked")).toBe("false");
  expect(pinned(shadow)).toEqual([]);
});

test("cross-site pins sit above the target's top edge and anchor their right edge at its corner so neither target text nor neighbours are covered", async () => {
  backend.threads = [summary("qa-live", "Maya", "https://qa.example.com/pricing", 5, { screen: "/pricing" })];
  const shadow = await mount("http://localhost:5173/pricing", { usePathScreen: true });

  await act(async () => crossSiteSwitch(shadow)!.click());
  await frames();

  const pin = shadow.querySelector<HTMLButtonElement>(".pin.cross-site")!;
  expect(pin).not.toBeNull();
  expect(pin.style.left).toBe("");
  expect(pin.style.right).not.toBe("");
  // Target button rect is x=40..160, y=80..110 -> top-right corner at (160, 80).
  const rightEdge = window.innerWidth - Number.parseFloat(pin.style.right);
  expect(rightEdge).toBeGreaterThanOrEqual(160);
  expect(rightEdge).toBeLessThanOrEqual(window.innerWidth - 360 - 3);
  // Positioned at rect.top (80) with CSS margin-top: -28px so the 26px pill sits fully above the target (52..78 < 80).
  expect(Number.parseFloat(pin.style.top)).toBe(80);
  const { STYLES } = await import("../src/styles.ts");
  expect(STYLES).toContain(".pin.cross-site {");
  expect(STYLES).toContain("margin: -28px 0 0 0;");
});

test("when only resolved other-site threads exist under the default Open filter, the toggle stays hidden", async () => {
  const resolvedQa: ThreadSummary = { ...summary("qa-resolved", "Maya", "https://qa.example.com/pricing", 5, { screen: "/pricing" }), status: "resolved" };
  backend.threads = [summary("local-open", "Lee", "http://localhost:5173/pricing", 1, { screen: "/pricing" }), resolvedQa];
  const shadow = await mount("http://localhost:5173/pricing", { usePathScreen: true });

  expect(crossSiteSwitch(shadow)).toBeNull();
});

test("a local round pin and a cross-site pill on the same element stack with a clean gap and zero overlap", async () => {
  backend.threads = [
    summary("local-here", "Kai", "http://localhost:5173/pricing", 1, { screen: "/pricing" }),
    summary("qa-here", "Maya", "https://qa.example.com/pricing", 5, { screen: "/pricing" }),
  ];
  const shadow = await mount("http://localhost:5173/pricing", { usePathScreen: true });

  await act(async () => crossSiteSwitch(shadow)!.click());
  await frames();

  const localPin = shadow.querySelector<HTMLButtonElement>(".pin:not(.cross-site)")!;
  const crossPin = shadow.querySelector<HTMLButtonElement>(".pin.cross-site")!;
  expect(localPin).not.toBeNull();
  expect(crossPin).not.toBeNull();
  // Round pin visual band: [top - 13, top + 13]; cross-site pill visual band: [top - 28, top - 2].
  const localTop = Number.parseFloat(localPin.style.top) - 13;
  const localBottom = Number.parseFloat(localPin.style.top) + 13;
  const crossTop = Number.parseFloat(crossPin.style.top) - 28;
  const crossBottom = Number.parseFloat(crossPin.style.top) - 2;
  const gap = Math.max(crossTop - localBottom, localTop - crossBottom);
  expect(gap).toBe(4);
});

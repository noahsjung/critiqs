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

function anchorAt(url: string): Anchor {
  return {
    screen: SCREEN,
    viewState: {},
    scope: "shared",
    target: { purposeId: "review", recordKey: null, clues: { tagName: "button", role: null, label: "Review", path: "main:1/button:1" } },
    evidence: { url, capturedAt: 1, revision: "v1", persona: null, viewport: { width: 800, height: 600 }, marker: null, userAgent: null },
  };
}

/** A thread by `author`, left at `url`; `at` orders activity. */
function summary(id: string, author: string, url: string, at: number): ThreadSummary {
  return {
    _id: id,
    status: "open",
    anchor: anchorAt(url),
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

async function mount(url: string, openThread?: string) {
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
          props={{ projectId: "project", getContext: () => ({ screen: SCREEN, viewState: {} }) }}
          deployment={{ backendUrl: "https://backend.convex.cloud", siteUrl: "https://backend.convex.site", signInUrl: SIGN_IN, transport: "convex", signIn: null }}
          session={session}
          host={host!} shadow={host!.shadowRoot!}
          {...(openThread === undefined ? {} : { openThread })}
        />
      </TransportContext.Provider>,
    ),
  );
  await frames();
  await act(async () => shadow.querySelector<HTMLButtonElement>('[aria-label="Comment mode"]')!.click());
  await frames();
  return shadow;
}

async function frames(count = 3) {
  for (let i = 0; i < count; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
}

const authors = (scope: ParentNode) => Array.from(scope.querySelectorAll(".entry .author")).map((name) => name.textContent);
const section = (scope: ParentNode, label: string) => scope.querySelector<HTMLElement>(`section[aria-label="${label}"]`);
const pinned = (shadow: ShadowRoot) => Array.from(shadow.querySelectorAll<HTMLButtonElement>(".pin")).map((pin) => pin.getAttribute("aria-label"));
const otherSitesButton = (shadow: ShadowRoot) => section(shadow, "Other sites")!.querySelector<HTMLButtonElement>("button")!;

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

  expect(pinned(shadow)).toContain("Open comment by Pat");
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
  expect(authors(section(shadow, "In this view")!)).toEqual(["Pat", "Lee", "Lou", "Bo", "Hana"]);
  expect(pinned(shadow)).toHaveLength(5);
});

import { afterEach, expect, test } from "bun:test";
import { type ElementRef, type NewThread, PageLayerError, type PageMessage, type PageState, type ThreadSummary } from "@critiqs/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App, type ReviewSurface } from "../src/App.tsx";
import type { ThumbnailRequest } from "../src/thumbnail.ts";
import { PageLink } from "../src/page-layer/link.ts";
import { mapFrameUrl, reviewEndpoint } from "../src/page-layer/review.ts";
import { Session } from "../src/session.ts";
import { type CritiqsTransport, TransportContext } from "../src/transport.ts";
import type { Mode } from "../src/ui/Toolbar.tsx";
import { commentField, fieldText, typeInto } from "./comment-field.ts";
import { type FakeBackend, fakeTransport } from "./fake-transport.tsx";
import { measured, pageState, scriptedPage } from "./scripted-page.tsx";

// The panel in a review link's page: the reviewer picks and writes signed
// out, signs in inside the page on posting, and the draft survives it; what
// the frame reports is mapped and checked, and real thread IDs and names
// never reach it.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SIGN_IN = "https://auth.example";
const FRAME = "https://v-abcdefghijklmnopqrstuvwxyz.review.example";
const deployment = { backendUrl: "https://backend.convex.cloud", siteUrl: "https://backend.convex.site", signInUrl: SIGN_IN, transport: "convex", signIn: null } as const;
const tokens = () => {
  const payload = btoa(JSON.stringify({ sub: "dana", name: "Dana", email: "dana@example.com" }));
  return { accessToken: `header.${payload}.signature`, refreshToken: "fixture", expiresAt: Date.now() + 900_000 };
};

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  localStorage.clear();
});

const picked = (document = "page-a") => ({
  occurrence: { ref: "e1" as ElementRef, recordKey: null },
  target: { purposeId: "buy", recordKey: null, clues: { tagName: "button", role: null, label: "Buy", path: "main:1/button:1" } },
  context: pageState(document, 1).context,
});

function summary(id: string, width: number): ThreadSummary {
  return {
    _id: id,
    status: "open",
    anchor: {
      screen: "pilot",
      viewState: {},
      target: picked().target,
      scope: "shared",
      evidence: { url: "https://prototype.example/pilot", viewport: { width, height: 800 }, marker: null, capturedAt: 1, revision: null, userAgent: null, persona: null },
    },
    location: null,
    tags: [],
    createdAt: 1,
    lastMessageAt: 1,
    messageCount: 1,
    unread: false,
    preview: { body: "Too small on phones", authorName: "Lee Reviewer", authorImageUrl: null },
  };
}

/** The panel in a review page, signed out, over a scripted page layer. */
async function reviewPanel(
  options: {
    backend?: Partial<FakeBackend>;
    signedIn?: boolean;
    answers?: Parameters<typeof scriptedPage>[0];
    panel?: ReviewSurface["panel"];
    connections?: boolean;
    website?: string;
    withoutReview?: boolean;
    /** The review page's other callbacks, such as `onHiddenChange`. */
    surface?: Partial<Pick<ReviewSurface, "onHiddenChange" | "onToolbarShown">>;
    /** The review page's own root, holding the panel's host, as the website draws in a shadow root of its own; the document without it. */
    pageRoot?: ShadowRoot;
    transport?: Partial<CritiqsTransport>;
    captureThumbnail?: boolean;
  } = {},
) {
  let shown = pageState("page-a", 1);
  const page = scriptedPage({ display: async () => shown, measure: measured, capture: async () => ({ status: "captured", image: new Blob(["png"]) }), reveal: async () => ({ status: "failed", reason: "not here", keepOccurrence: false }), ...options.answers });
  const link = new PageLink(page.endpoint, { initial: shown });
  const created: NewThread[] = [];
  if (options.signedIn) localStorage.setItem(`critiqs:session:${SIGN_IN}`, JSON.stringify(tokens()));
  const session = new Session(SIGN_IN, localStorage, async () => new Response(null, { status: 204 }));
  const backend: FakeBackend = { project: { _id: "project", name: "Acme", tags: [], createdAt: 1, reviewUrl: null, isOwner: false }, threads: [], ...options.backend };
  const transport = { ...fakeTransport(backend), createThread: async (thread: NewThread) => (created.push(thread), "thread-new"), ...options.transport };
  // The review page's thumbnail request: of the page the frame first shows, while `frameSuits`.
  let frameSuits = true;
  const thumbnailRequest = (): ThumbnailRequest => ({ page: "https://prototype.example/pilot", ready: () => frameSuits });
  let captureThumbnail = options.captureThumbnail === true ? thumbnailRequest() : undefined;
  const calls: string[] = [];
  let finishSignIn: (signedIn: boolean) => void = () => {};
  let mode: Mode = "comment";
  let projectId: string | null = options.signedIn ? "project" : null;
  // Without `panel`, the page's side panel: open, and opened or closed as the panel asks.
  let sideOpen = true;
  const sidePanel = (): ReviewSurface["panel"] => ({
    layout: "side",
    open: sideOpen,
    onOpenChange: (open) => {
      calls.push(open ? "panel:open" : "panel:close");
      sideOpen = open;
      render();
    },
  });
  const review: Omit<ReviewSurface, "panel"> = {
    get mode() {
      return mode;
    },
    onModeChange: (next) => {
      calls.push(`mode:${next}`);
      mode = next;
      render();
    },
    ensureReviewer: () => {
      calls.push("ensureReviewer");
      return new Promise<boolean>((resolve) => (finishSignIn = resolve));
    },
    onThreadOpened: async (width) => {
      calls.push(`width:${width}`);
    },
    signOut: () => void calls.push("signOut"),
    ...options.surface,
  };
  host = document.createElement("div");
  (options.pageRoot ?? document.body).append(host);
  const shadow = host.attachShadow({ mode: "open" });
  const container = document.createElement("div");
  shadow.append(container);
  root = createRoot(container);
  const render = () =>
    root!.render(
      <TransportContext.Provider value={transport}>
        <App
          props={{ projectId: projectId ?? undefined }}
          deployment={{ ...deployment, connections: options.connections === true, ...(options.website === undefined ? {} : { website: options.website }) }}
          session={session}
          host={host!} shadow={host!.shadowRoot!}
          page={link}
          review={options.withoutReview === true ? undefined : { ...review, mode, panel: options.panel ?? sidePanel(), ...(captureThumbnail === undefined ? {} : { captureThumbnail }) }}
        />
      </TransportContext.Provider>,
    );
  await act(async () => render());
  return {
    shadow,
    page,
    created,
    calls,
    /** The review page signs the reviewer in and learns the project, as `ensureReviewer` does. */
    async signIn() {
      await act(async () => {
        session.acceptPanelSignIn(tokens());
        projectId = "project";
        render();
        finishSignIn(true);
      });
      await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    },
    async cancelSignIn() {
      await act(async () => finishSignIn(false));
    },
    async navigate() {
      shown = pageState("page-b", 1);
      await act(async () => page.emit("state", shown));
    },
    async pick(document = "page-a") {
      await act(async () => page.emit("picked", picked(document)));
    },
    rerender: () => act(async () => render()),
    /** The review page asks for the project's thumbnail, or stops asking. */
    async wantThumbnail(wanted: boolean) {
      captureThumbnail = wanted ? thumbnailRequest() : undefined;
      await act(async () => render());
      await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    },
    /** The review page starts asking, inside the caller's `act`, so something else can happen before the panel's effects run. */
    askThumbnail() {
      captureThumbnail = thumbnailRequest();
      render();
    },
    /** The frame's mapped address now. */
    currentUrl: () => link.getState().url,
    /** The frame goes to another address of the same document. */
    async goTo(url: string) {
      shown = { ...pageState("page-a", 2), url };
      await act(async () => page.emit("state", shown));
    },
    /** Whether the frame suits a thumbnail now, as the review page's request answers. */
    frameSuits(suits: boolean) {
      frameSuits = suits;
    },
  };
}

test("signed out, the reviewer picks and writes; posting signs them in and keeps the draft, which is then posted", async () => {
  const panel = await reviewPanel();
  // No sign-in popup in Comment mode.
  expect(panel.calls).toEqual([]);
  await panel.pick();
  const form = panel.shadow.querySelector<HTMLFormElement>('form[aria-label="New comment"]')!;
  expect(form.textContent).toContain("You'll sign in with your email when you post");
  await typeInto(commentField(form)!, "The buy button is cut off");
  await act(async () => form.requestSubmit());
  expect(panel.calls).toContain("ensureReviewer");
  expect(panel.created).toEqual([]);
  // Signing in (null → reviewer) keeps the selection and the text.
  await panel.signIn();
  expect(panel.created.map((thread) => thread.body)).toEqual(["The buy button is cut off"]);
  expect(panel.created[0]!.projectId).toBe("project");
  expect(panel.calls).not.toContain("mode:browse");
});

test("a sign-in that's cancelled keeps the draft to post later", async () => {
  const panel = await reviewPanel();
  await panel.pick();
  const form = panel.shadow.querySelector<HTMLFormElement>('form[aria-label="New comment"]')!;
  await typeInto(commentField(form)!, "Keep me");
  await act(async () => form.requestSubmit());
  await panel.cancelSignIn();
  const still = panel.shadow.querySelector<HTMLFormElement>('form[aria-label="New comment"]')!;
  expect(fieldText(commentField(still)!)).toBe("Keep me");
  expect(still.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false);
  expect(panel.created).toEqual([]);
});

test("AT-25: the frame navigating during sign-in drops the selection, keeps the text, and posts nothing about the old page", async () => {
  const panel = await reviewPanel();
  await panel.pick();
  const form = panel.shadow.querySelector<HTMLFormElement>('form[aria-label="New comment"]')!;
  await typeInto(commentField(form)!, "Price is wrong");
  await act(async () => form.requestSubmit());
  await panel.navigate();
  await panel.signIn();
  expect(panel.created).toEqual([]);
  expect(panel.shadow.querySelector('form[aria-label="New comment"]') === null).toBe(true);
  expect(panel.shadow.textContent).toContain("Your comment's text is kept");
  // Selecting again on the new page brings the text back with the new element.
  await panel.pick("page-b");
  const again = panel.shadow.querySelector<HTMLFormElement>('form[aria-label="New comment"]')!;
  expect(fieldText(commentField(again)!)).toBe("Price is wrong");
});

test("opening a thread from the list shows the frame at its width first", async () => {
  const panel = await reviewPanel({ signedIn: true, backend: { threads: [summary("t1", 390)] } });
  const item = [...panel.shadow.querySelectorAll<HTMLElement>("aside.sidebar button")].find((element) => element.textContent?.includes("Too small on phones"));
  expect(item).toBeDefined();
  await act(async () => item!.click());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(panel.calls).toContain("width:390");
});

/** The panel's floating toolbar and its buttons, by name. */
const toolbar = (shadow: ShadowRoot) => shadow.querySelector<HTMLElement>('[role="toolbar"][aria-label="Critiqs"]');
const toolbarButton = (shadow: ShadowRoot, name: string) => toolbar(shadow)?.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`) ?? null;

test("the panel's own toolbar shows on the review page; its modes ask the page, which owns the mode", async () => {
  const panel = await reviewPanel();
  expect(toolbar(panel.shadow)).not.toBeNull();
  expect(toolbarButton(panel.shadow, "Comment mode")!.getAttribute("aria-pressed")).toBe("true");
  // Mockup shows only while it is offered (review-mockups.test.tsx); signed out it isn't.
  expect(toolbarButton(panel.shadow, "Mockup mode")).toBeNull();
  await act(async () => toolbarButton(panel.shadow, "Browse mode")!.click());
  expect(panel.calls).toEqual(["mode:browse"]);
  expect(toolbarButton(panel.shadow, "Browse mode")!.getAttribute("aria-pressed")).toBe("true");
  await act(async () => toolbarButton(panel.shadow, "Comment mode")!.click());
  expect(panel.calls).toEqual(["mode:browse", "mode:comment"]);
});

test("the panel tells the review page its toolbar is up while it shows, so the page's bar leaves the account to it", async () => {
  const shown: boolean[] = [];
  const panel = await reviewPanel({ surface: { onToolbarShown: (up) => void shown.push(up) } });
  expect(toolbar(panel.shadow)).not.toBeNull();
  expect(shown).toEqual([true]);
  await act(async () => root!.unmount());
  root = null;
  expect(shown).toEqual([true, false]);
});

test("the toolbar's sidebar button closes and opens the side panel, as its Close does", async () => {
  const panel = await reviewPanel();
  expect(panel.shadow.querySelector("aside.sidebar")).not.toBeNull();
  const sidebarButton = () => toolbarButton(panel.shadow, "Comments")!;
  expect(sidebarButton().getAttribute("aria-pressed")).toBe("true");
  await act(async () => sidebarButton().click());
  expect(panel.calls).toEqual(["panel:close"]);
  expect(panel.shadow.querySelector("aside.sidebar")).toBeNull();
  expect(sidebarButton().getAttribute("aria-pressed")).toBe("false");
  await act(async () => sidebarButton().click());
  expect(panel.calls).toEqual(["panel:close", "panel:open"]);
  await act(async () => panel.shadow.querySelector<HTMLButtonElement>('aside.sidebar button[aria-label="Close sidebar"]')!.click());
  expect(panel.calls).toEqual(["panel:close", "panel:open", "panel:close"]);
});

test("on a narrow screen the toolbar's sidebar button opens the sheet, and the toolbar sits above it", async () => {
  const asked: boolean[] = [];
  const shut = await reviewPanel({ panel: { layout: "sheet", open: false, onOpenChange: (open) => void asked.push(open) } });
  expect(toolbar(shut.shadow)!.style.bottom).toBe("16px");
  await act(async () => toolbarButton(shut.shadow, "Comments")!.click());
  expect(asked).toEqual([true]);
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  const open = await reviewPanel({ panel: { layout: "sheet", open: true, onOpenChange: (open) => void asked.push(open) } });
  expect(toolbar(open.shadow)!.style.bottom).toBe("calc(var(--sheet-height) + 16px)");
  await act(async () => toolbarButton(open.shadow, "Comments")!.click());
  expect(asked).toEqual([true, false]);
});

test("signed out, the toolbar's Sign in signs in inside the page, the way posting does", async () => {
  const panel = await reviewPanel();
  const signIn = [...toolbar(panel.shadow)!.querySelectorAll("button")].find((button) => button.textContent === "Sign in")!;
  await act(async () => signIn.click());
  expect(panel.calls).toEqual(["ensureReviewer"]);
});

test("on a narrow screen the sidebar is a sheet: shown while the page opens it, closed by its own button", async () => {
  const closed: string[] = [];
  const shut = await reviewPanel({ panel: { layout: "sheet", open: false, onOpenChange: (open) => void closed.push(open ? "open" : "close") } });
  expect(shut.shadow.querySelector("aside.sidebar") === null).toBe(true);
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  const open = await reviewPanel({ panel: { layout: "sheet", open: true, onOpenChange: (open) => void closed.push(open ? "open" : "close") } });
  const sheet = open.shadow.querySelector<HTMLElement>("aside.sidebar.sheet")!;
  expect(sheet).not.toBeNull();
  // The full width of the window, not the side panel's: no width of its own and no edge to drag.
  expect(sheet.style.width).toBe("");
  expect(open.shadow.querySelector(".sidebar-resize") === null).toBe(true);
  const close = open.shadow.querySelector<HTMLButtonElement>('button[aria-label="Close comments"]')!;
  await act(async () => close.click());
  expect(closed).toEqual(["close"]);
});

test("the hide shortcut tells the review page Critiqs is hidden, and shown again", async () => {
  const hidden: boolean[] = [];
  const toolbarShown: boolean[] = [];
  const panel = await reviewPanel({ surface: { onHiddenChange: (value) => void hidden.push(value), onToolbarShown: (up) => void toolbarShown.push(up) } });
  const shortcut = () => act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "\\", code: "Backslash", metaKey: true, ctrlKey: true, bubbles: true })));
  const sidePanel = () => act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "|", code: "Backslash", metaKey: true, shiftKey: true, bubbles: true })));
  await shortcut();
  expect(hidden.at(-1)).toBe(true);
  expect(toolbarShown.at(-1)).toBe(false);
  expect(panel.shadow.host instanceof HTMLElement && panel.shadow.host.style.display).toBe("none");
  // Cmd/Ctrl+Shift+\ while hidden opens only the side panel, keeping the toolbar hidden.
  await sidePanel();
  expect(hidden.at(-1)).toBe(false);
  expect(toolbarShown.at(-1)).toBe(false);
  expect(toolbar(panel.shadow)!.hidden).toBe(true);
  // Cmd/Ctrl+\ hides everything again, then restores both.
  await shortcut();
  expect(hidden.at(-1)).toBe(true);
  await shortcut();
  expect(hidden.at(-1)).toBe(false);
  expect(toolbarShown.at(-1)).toBe(true);
  expect(toolbar(panel.shadow)!.hidden).toBe(false);
});

test("the toolbar's account menu: name and email, the panel's items with Project setup, and Sign out, which asks the page", async () => {
  const panel = await reviewPanel();
  await panel.signIn();
  const openMenu = () => act(async () => toolbarButton(panel.shadow, "Signed in as Dana")!.click());
  const items = () => [...panel.shadow.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')];
  const choose = (name: string) => act(async () => items().find((item) => item.textContent?.trim() === name)!.click());
  await openMenu();
  const menu = panel.shadow.querySelector('[role="menu"]')!;
  expect([menu.querySelector(".identity .name")?.textContent, menu.querySelector(".identity .email")?.textContent]).toEqual(["Dana", "dana@example.com"]);
  expect(items().map((item) => item.textContent?.trim()).slice(0, 2)).toEqual(["Project setup", "Change display name…"]);
  expect(items().at(-1)?.textContent?.trim()).toBe("Sign out");
  // Project setup shows in the sidebar, which the page is asked to open (on a narrow screen, its sheet).
  await choose("Project setup");
  expect(panel.calls).toContain("panel:open");
  expect(panel.shadow.querySelector("aside.sidebar")!.textContent).toContain("Project setup");
  await openMenu();
  await choose("Sign out");
  expect(panel.calls.at(-1)).toBe("signOut");
});

test("an open menu of the review page's own gets Escape before the panel, in Comment mode too", async () => {
  const website = document.body.appendChild(document.createElement("div"));
  const pageRoot = website.attachShadow({ mode: "open" });
  const panel = await reviewPanel({ pageRoot });
  await panel.pick();
  // The review page's menu listens as the panel's menus do: on the window, in the capture phase, opened after the panel.
  const heard: string[] = [];
  const listen = (event: KeyboardEvent) => void heard.push(event.key);
  window.addEventListener("keydown", listen, true);
  const menu = pageRoot.appendChild(Object.assign(document.createElement("div"), { className: "menu" }));
  const escape = () => act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  try {
    await escape();
    expect(heard).toEqual(["Escape"]);
    expect(panel.shadow.querySelector('form[aria-label="New comment"]')).not.toBeNull();
    // With the menu closed, Escape is the panel's again: it cancels the new comment and reaches nothing else.
    menu.remove();
    await escape();
    expect(heard).toEqual(["Escape"]);
    expect(panel.shadow.querySelector('form[aria-label="New comment"]')).toBeNull();
  } finally {
    window.removeEventListener("keydown", listen, true);
    website.remove();
  }
});

test("with the sheet down, a comment's composer has the window's whole width", async () => {
  const panel = await reviewPanel({ panel: { layout: "sheet", open: false, onOpenChange: () => undefined } });
  await panel.pick();
  const composer = panel.shadow.querySelector<HTMLElement>('form[aria-label="New comment"]')!;
  expect(composer).not.toBeNull();
  // Centered in the whole window (${window.innerWidth} px here), not in the part left of a sidebar that isn't there.
  expect(Math.round(Number.parseFloat(composer.style.left) + 160)).toBe(Math.round(window.innerWidth / 2));
});

// ---------------------------------------------------------------------------
// The frame's side (reviewEndpoint)

const frameState = (url: string, located: PageState["located"] = {}): PageState => ({ ...pageState("doc", 1), url, located });
const frame = { frameOrigin: FRAME, mapUrl: (url: URL) => `https://shop.example.com${url.pathname}` };

test("AT-24: addresses the frame reports must be on its lease origin, and are mapped", () => {
  expect(mapFrameUrl(frame, `${FRAME}/products/42?secret=1#x`)).toBe("https://shop.example.com/products/42");
  for (const spoofed of ["https://evil.com/x", "file:///etc/passwd", "javascript:alert(1)", "about:blank", `${FRAME.replace("https", "http")}/x`, "https://v-abcdefghijklmnopqrstuvwxyz.review.example.evil.com/", "not a url"]) {
    expect(mapFrameUrl(frame, spoofed)).toBeNull();
  }
});

test("AT-24: a spoofed measurement fails the request; a spoofed state is ignored", async () => {
  const page = scriptedPage({ measure: async () => ({ ...(await measured()), url: "https://evil.com/x" }), connect: async () => ({ protocol: 1, state: frameState(`${FRAME}/`) }) });
  const endpoint = reviewEndpoint(page.endpoint, frame);
  await expect(endpoint.request("measure", { ref: null })).rejects.toBeInstanceOf(PageLayerError);
  const seen: string[] = [];
  endpoint.on("state", (state) => seen.push(state.url));
  page.emit("state", frameState("https://evil.com/x"));
  page.emit("state", frameState(`${FRAME}/ok`));
  expect(seen).toEqual(["https://shop.example.com/ok"]);
});

test("AT-23: threads reach the frame only as aliases with generic labels and no tickets, and come back as themselves", async () => {
  const sent: unknown[] = [];
  const page = scriptedPage({ display: async (params) => (sent.push(params), frameState(`${FRAME}/`, { p1: { status: "not-found" }, p9: { status: "not-found" } })), reveal: async (params) => (sent.push(params), { status: "failed", reason: "x", keepOccurrence: false }) });
  const endpoint = reviewEndpoint(page.endpoint, frame);
  const location = { screen: "s", viewState: {}, target: picked().target, scope: "shared" as const };
  const state = await endpoint.request("display", {
    hidden: false,
    exposedRight: null,
    watch: [{ threadId: "jd7realthreadid", location }],
    pins: [
      { threadId: "jd7realthreadid", authorName: "Lee Reviewer", unread: true, resolved: false, tickets: [{ tracker: "linear", key: "ENG-14", status: { label: "Triage", category: "open" } }], site: "qa.acme.com" },
      { threadId: "jd7otherthread", authorName: "Dana Owner", unread: false, resolved: true, tickets: [] },
    ],
    selected: { threadId: "jd7realthreadid", ref: null },
    highlight: null,
    picking: null,
    picked: null,
  });
  await endpoint.request("reveal", { threadId: "jd7otherthread", location, chosen: null });
  const wire = JSON.stringify(sent);
  expect(wire).not.toContain("jd7");
  expect(wire).not.toContain("Lee Reviewer");
  expect(wire).not.toContain("Dana Owner");
  expect(wire).not.toContain("ENG-14");
  expect(wire).not.toContain("Triage");
  expect(wire).not.toContain("qa.acme.com");
  expect(wire).not.toContain('"site"');
  expect(wire.match(/"authorName":"Reviewer"/g)?.length).toBe(2);
  // Located comes back by real ID; an alias the panel never sent is dropped.
  expect(Object.keys(state.located)).toEqual(["jd7realthreadid"]);
  const pins: string[] = [];
  endpoint.on("pin", ({ threadId }) => pins.push(threadId));
  page.emit("pin", { threadId: "p2", occurrence: { ref: "e1" as ElementRef, recordKey: null } });
  page.emit("pin", { threadId: "p77", occurrence: { ref: "e1" as ElementRef, recordKey: null } });
  expect(pins).toEqual(["jd7otherthread"]);
});

// ---------------------------------------------------------------------------
// mountPanel for a review frame

/** A transport whose page layer answers `connect` with a state whose screen is `screenLength` characters. */
function answeringTransport(screenLength: number) {
  let receive: (message: unknown) => void = () => {};
  return {
    send(message: PageMessage) {
      if (message.kind !== "request" || message.method !== "connect") return;
      const state = { ...pageState("doc", 1), url: `${FRAME}/`, context: { screen: "s".repeat(screenLength), viewState: {}, persona: null } };
      queueMicrotask(() => receive({ tag: "critiqs:page-layer", v: 1, channel: message.channel, kind: "result", id: message.id, result: { protocol: 1, state } }));
    },
    listen(handler: (message: unknown) => void) {
      receive = handler;
      return () => {};
    },
    onClose: () => () => {},
    close() {},
  };
}

test("AT-16 in the review page: a review frame always gets the untrusted limits", async () => {
  const { mountPanel } = await import("../src/page-layer/mount.tsx");
  const connects = async (review: boolean) => {
    const container = document.body.appendChild(document.createElement("div"));
    const mounted = mountPanel(container, {
      transport: answeringTransport(20_000),
      channel: "review-link",
      backend: "https://backend.invalid",
      ...(review ? { review: { frameOrigin: FRAME, mapUrl: (url: URL) => `https://shop.example.com${url.pathname}`, mode: "comment" as const, onModeChange() {}, ensureReviewer: async () => false, signOut() {}, panel: { layout: "side" as const, open: true, onOpenChange() {} } } } : {}),
    });
    const shown = await Promise.race([mounted.ready.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 150))]);
    mounted.destroy();
    container.remove();
    return shown;
  };
  // Installed limits take the host's 20,000-character screen; a review frame's are refused.
  expect(await connects(false)).toBe(true);
  expect(await connects(true)).toBe(false);
});

test("the review page's panel never reports Connected: the review page isn't the prototype's own page", async () => {
  const asked: string[] = [];
  const realFetch = globalThis.fetch;
  const originalUrl = window.location.href;
  const setUrl = (url: string) => (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(url);
  // The review page is an https page, as a prototype is: only the panel's place tells them apart.
  setUrl("https://critiqs.example/r/key");
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    asked.push(String(input));
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  try {
    const reported = () => asked.filter((url) => url === `${deployment.siteUrl}/critiqs/connected`).length;
    const review = await reviewPanel({ signedIn: true, connections: true });
    await review.rerender();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(reported()).toBe(0);
    // The same panel on a page of its own, as an install is, reports it.
    await act(async () => root?.unmount());
    host?.remove();
    await reviewPanel({ signedIn: true, connections: true, withoutReview: true });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(reported()).toBe(1);
  } finally {
    globalThis.fetch = realFetch;
    setUrl(originalUrl);
  }
});

/** A browser that draws images: each capture decodes as 2560 × 1600 and encodes as a small JPEG. */
function drawingBrowser() {
  const drawn: { width: number; height: number }[] = [];
  const saved = { createImageBitmap: globalThis.createImageBitmap, getContext: HTMLCanvasElement.prototype.getContext, toBlob: HTMLCanvasElement.prototype.toBlob };
  Object.assign(globalThis, { createImageBitmap: async () => ({ width: 2560, height: 1600, close() {} }) });
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
    return { fillStyle: "", fillRect() {}, drawImage: () => drawn.push({ width: this.width, height: this.height }) } as never;
  } as never;
  HTMLCanvasElement.prototype.toBlob = function (callback: BlobCallback, type?: string) {
    callback(new Blob(["jpeg"], { type: type ?? "image/png" }));
  };
  return {
    drawn,
    restore() {
      Object.assign(globalThis, { createImageBitmap: saved.createImageBitmap });
      HTMLCanvasElement.prototype.getContext = saved.getContext;
      HTMLCanvasElement.prototype.toBlob = saved.toBlob;
    },
  };
}

/** The panel in a review page with a backend that saves thumbnails, recording each capture, upload and save. */
async function thumbnailPanel(options: { signedIn: boolean; captureThumbnail: boolean; capture?: () => Promise<{ status: "captured"; image: Blob }>; upload?: () => Promise<void> }) {
  const log: string[] = [];
  const uploads: Blob[] = [];
  const panel = await reviewPanel({
    signedIn: options.signedIn,
    captureThumbnail: options.captureThumbnail,
    answers: { capture: async () => (log.push("capture"), await (options.capture?.() ?? { status: "captured" as const, image: new Blob(["png"]) })) },
    transport: {
      uploadImage: async (projectId, image) => {
        uploads.push(image);
        log.push(`upload:${projectId}`);
        await options.upload?.();
        return "thumbnail-file";
      },
      setThumbnail: async (projectId, fileId) => void log.push(`save:${projectId}:${fileId}`),
    },
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  return { panel, log, uploads };
}

test("asked for a thumbnail, the signed-in panel captures the frame once, scales it to 1280 wide, and saves it", async () => {
  const browser = drawingBrowser();
  try {
    const { panel, log, uploads } = await thumbnailPanel({ signedIn: true, captureThumbnail: true });
    expect(log).toEqual(["capture", "upload:project", "save:project:thumbnail-file"]);
    expect(browser.drawn).toEqual([{ width: 1280, height: 800 }]);
    expect(uploads.map((image) => image.type)).toEqual(["image/jpeg"]);
    // Asked again, or asked once more after a pause, it never takes a second.
    await panel.rerender();
    await panel.wantThumbnail(false);
    await panel.wantThumbnail(true);
    expect(log.filter((entry) => entry === "capture")).toHaveLength(1);
  } finally {
    browser.restore();
  }
});

test("a thumbnail waits for the reviewer's sign-in, and is never taken unless the review page asks", async () => {
  const browser = drawingBrowser();
  try {
    const waiting = await thumbnailPanel({ signedIn: false, captureThumbnail: true });
    expect(waiting.log).toEqual([]);
    await waiting.panel.signIn();
    expect(waiting.log).toEqual(["capture", "upload:project", "save:project:thumbnail-file"]);
    await act(async () => root?.unmount());

    const unasked = await thumbnailPanel({ signedIn: true, captureThumbnail: false });
    expect(unasked.log).toEqual([]);
  } finally {
    browser.restore();
  }
});

test("a thumbnail is dropped when the frame shows another address before its capture is back", async () => {
  const browser = drawingBrowser();
  let finish: (value: { status: "captured"; image: Blob }) => void = () => {};
  try {
    const { panel, log } = await thumbnailPanel({ signedIn: true, captureThumbnail: true, capture: () => new Promise((resolve) => (finish = resolve)) });
    await act(async () => panel.page.emit("state", { ...pageState("page-a", 2), url: "https://prototype.example/pricing" }));
    await act(async () => finish({ status: "captured", image: new Blob(["png"]) }));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(log).toEqual(["capture"]);
  } finally {
    browser.restore();
  }
});

test("a navigation between the review page's request and the panel's capture takes nothing: only the approved page is", async () => {
  const browser = drawingBrowser();
  try {
    const { panel, log } = await thumbnailPanel({ signedIn: true, captureThumbnail: false });
    await act(async () => {
      panel.askThumbnail();
      panel.page.emit("state", { ...pageState("page-a", 2), url: "https://prototype.example/pricing" });
    });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(panel.currentUrl()).toBe("https://prototype.example/pricing");
    expect(log).toEqual([]);
  } finally {
    browser.restore();
  }
});

test("a thumbnail already uploaded is not saved when the frame leaves the approved page first", async () => {
  const browser = drawingBrowser();
  let finish: () => void = () => {};
  try {
    const { panel, log } = await thumbnailPanel({ signedIn: true, captureThumbnail: true, upload: () => new Promise((resolve) => (finish = resolve)) });
    expect(log).toEqual(["capture", "upload:project"]);
    await act(async () => panel.page.emit("state", { ...pageState("page-a", 2), url: "https://prototype.example/pricing" }));
    await act(async () => finish());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(log).toEqual(["capture", "upload:project"]);
  } finally {
    browser.restore();
  }
});

test("the approved page with another query is still that page", async () => {
  const browser = drawingBrowser();
  try {
    const { panel, log } = await thumbnailPanel({ signedIn: true, captureThumbnail: false });
    await panel.goTo("https://prototype.example/pilot?tab=1");
    await panel.wantThumbnail(true);
    expect(log).toEqual(["capture", "upload:project", "save:project:thumbnail-file"]);
  } finally {
    browser.restore();
  }
});

test("a frame that stops suiting a thumbnail, as a phone width does, takes none, or saves none once it changes mid-way", async () => {
  const browser = drawingBrowser();
  try {
    // Before the capture.
    const before = await thumbnailPanel({ signedIn: true, captureThumbnail: false });
    before.panel.frameSuits(false);
    await before.panel.wantThumbnail(true);
    expect(before.log).toEqual([]);
    await act(async () => root?.unmount());

    // While capturing.
    let captured: (value: { status: "captured"; image: Blob }) => void = () => {};
    const during = await thumbnailPanel({ signedIn: true, captureThumbnail: true, capture: () => new Promise((resolve) => (captured = resolve)) });
    during.panel.frameSuits(false);
    await act(async () => captured({ status: "captured", image: new Blob(["png"]) }));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(during.log).toEqual(["capture"]);
    await act(async () => root?.unmount());

    // While uploading.
    let uploaded: () => void = () => {};
    const saving = await thumbnailPanel({ signedIn: true, captureThumbnail: true, upload: () => new Promise((resolve) => (uploaded = resolve)) });
    saving.panel.frameSuits(false);
    await act(async () => uploaded());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(saving.log).toEqual(["capture", "upload:project"]);
  } finally {
    browser.restore();
  }
});

test("on a review page, the toolbar's Your projects opens the website's Projects page in the same tab", async () => {
  const panel = await reviewPanel({ website: "https://critiqs.example" });
  await panel.signIn();
  await act(async () => toolbarButton(panel.shadow, "Signed in as Dana")!.click());
  const link = panel.shadow.querySelector<HTMLAnchorElement>('[role="menu"] a[role="menuitem"]');
  expect([link?.textContent, link?.getAttribute("href"), link?.hasAttribute("target")]).toEqual(["Your projects", "https://critiqs.example/projects", false]);
});

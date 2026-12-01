import { afterEach, expect, test } from "bun:test";
import type { PageCopy, PageState } from "@critiqs/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App, type ReviewSurface } from "../src/App.tsx";
import { PageLink } from "../src/page-layer/link.ts";
import { type ReviewFrame, reviewEndpoint } from "../src/page-layer/review.ts";
import { Session } from "../src/session.ts";
import { TransportContext } from "../src/transport.ts";
import type { Mode } from "../src/ui/Toolbar.tsx";
import { type FakeBackend, fakeTransport } from "./fake-transport.tsx";
import { scriptedPage } from "./scripted-page.tsx";

// Mockup mode in a review link's page: offered only once the reviewer is
// signed in with the project known, it covers the prototype's frame with the
// frame's page copy, which is other people's HTML: shown sandboxed without
// scripts and cleaned of everything that could run or navigate, with its
// addresses checked against the lease origin like everything else the frame
// reports. M toggles it, and leaving it returns to Comment.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SIGN_IN = "https://auth.example";
const FRAME = "https://v-abcdefghijklmnopqrstuvwxyz.review.example";
const frameInfo: ReviewFrame = { frameOrigin: FRAME, mapUrl: (url) => `https://shop.example.com${url.pathname}` };
const deployment = { backendUrl: "https://backend.convex.cloud", siteUrl: "https://backend.convex.site", signInUrl: SIGN_IN, transport: "convex", signIn: null, mockups: true } as const;
/** Where the review page's frame is, below its bar and left of the panel. */
const FRAME_BOX = { left: 0, top: 52, width: 760, height: 500 };

const frameState = (path = "/pilot"): PageState => ({
  document: "page-a",
  version: 1,
  url: `${FRAME}${path}`,
  context: { screen: "pilot", viewState: {}, persona: null },
  viewport: { width: FRAME_BOX.width, height: FRAME_BOX.height },
  restores: false,
  located: {},
});

const pageCopy = (html: string, url = `${FRAME}/pilot?session=1`): PageCopy => ({
  html,
  width: FRAME_BOX.width,
  height: 900,
  viewportWidth: FRAME_BOX.width,
  viewportHeight: FRAME_BOX.height,
  scrollY: 0,
  capturedAt: 7,
  url,
  context: { screen: "pilot", viewState: {}, persona: null },
  recordKey: null,
});

/** A copy as the prototype's own scripts could send it: something that would run, navigate, or submit in every place they could put it. */
const HOSTILE = [
  "<!DOCTYPE html><html><head>",
  '<base href="https://evil.example/" target="_top">',
  '<meta http-equiv="refresh" content="0;url=https://evil.example/"><meta name="referrer" content="unsafe-url">',
  "<script>top.critiqsRan = 'script'</script>",
  '</head><body onload="top.critiqsRan = \'onload\'" data-critiqs-node="1">',
  '<h1 data-critiqs-node="2" onclick="top.critiqsRan = \'onclick\'">Checkout</h1>',
  '<a href="javascript:top.critiqsRan=\'link\'" target="_top" data-critiqs-node="3">Pay</a>',
  '<a href="https://evil.example/" target="_top" data-critiqs-node="4">Away</a>',
  '<form action="https://evil.example/steal" target="_top" data-critiqs-node="5"><input name="card" data-critiqs-node="6"><button formaction="javascript:x" data-critiqs-node="7">Go</button></form>',
  '<img src="/logo.png" onerror="top.critiqsRan = \'onerror\'" data-critiqs-node="8">',
  '<iframe srcdoc="<script>top.critiqsRan=1</script>" data-critiqs-node="9"></iframe>',
  '<svg data-critiqs-node="10"><script>top.critiqsRan = "svg"</script></svg>',
  "</body></html>",
].join("");

let root: Root | null = null;
let host: HTMLElement | null = null;
let frameArea: HTMLElement | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  frameArea?.remove();
  frameArea = null;
  localStorage.clear();
  delete (window as { critiqsRan?: unknown }).critiqsRan;
});

const tokens = () => {
  const payload = btoa(JSON.stringify({ sub: "dana", name: "Dana", email: "dana@example.com" }));
  return { accessToken: `header.${payload}.signature`, refreshToken: "fixture", expiresAt: Date.now() + 900_000 };
};

/** The review page's frame: an element in its own container, at `FRAME_BOX`. */
function frameElement() {
  frameArea = document.body.appendChild(document.createElement("div"));
  const frame = frameArea.appendChild(document.createElement("div"));
  const rect = (box: typeof FRAME_BOX) => () => new DOMRect(box.left, box.top, box.width, box.height);
  frameArea.getBoundingClientRect = rect(FRAME_BOX);
  frame.getBoundingClientRect = rect(FRAME_BOX);
  return frame;
}

/** The panel in a review page around a scripted frame, its page layer behind `reviewEndpoint`, as `mountPanel` puts it. */
async function reviewPanel(options: { signedIn?: boolean; copy?: () => Promise<PageCopy>; place?: boolean; mode?: Mode; panel?: ReviewSurface["panel"]; mockups?: boolean } = {}) {
  const page = scriptedPage({
    display: async () => frameState(),
    copyPage: options.copy ?? (async () => pageCopy('<!DOCTYPE html><html><head></head><body data-critiqs-node="1"><h1 data-critiqs-node="2">Checkout</h1></body></html>')),
  });
  const endpoint = reviewEndpoint(page.endpoint, frameInfo);
  const link = new PageLink(endpoint, { initial: { ...frameState(), url: "https://shop.example.com/pilot" } });
  const signedIn = options.signedIn ?? true;
  if (signedIn) localStorage.setItem(`critiqs:session:${SIGN_IN}`, JSON.stringify(tokens()));
  const session = new Session(SIGN_IN, localStorage, async () => new Response(null, { status: 204 }));
  const backend: FakeBackend = {
    project: { _id: "project", name: "Acme", tags: [], createdAt: 1, reviewUrl: null, isOwner: false },
    threads: [],
    ...(options.mockups === false ? {} : { mockups: { list: [] } }),
  };
  const transport = fakeTransport(backend);
  const calls: string[] = [];
  const offered: boolean[] = [];
  let mode: Mode = options.mode ?? "comment";
  let projectId: string | null = signedIn ? "project" : null;
  const frame = frameElement();
  host = document.createElement("div");
  document.body.append(host);
  const shadow = host.attachShadow({ mode: "open" });
  const container = document.createElement("div");
  shadow.append(container);
  root = createRoot(container);
  const render = () =>
    root!.render(
      <TransportContext.Provider value={transport}>
        <App
          props={{ projectId: projectId ?? undefined }}
          deployment={deployment}
          session={session}
          host={host!} shadow={host!.shadowRoot!}
          page={link}
          {...(options.place === false ? {} : { mockups: { kind: "frame" as const, frame: () => frame } })}
          review={{
            mode,
            onModeChange: (next) => {
              calls.push(`mode:${next}`);
              mode = next;
              render();
            },
            onMockupOffered: (value) => offered.push(value),
            ensureReviewer: async () => false,
            signOut: () => undefined,
            panel: options.panel ?? { layout: "side", open: true, onOpenChange: () => undefined },
          }}
        />
      </TransportContext.Provider>,
    );
  await act(async () => render());
  await frames();
  return {
    shadow,
    calls,
    offered,
    page,
    endpoint,
    async signIn() {
      await act(async () => {
        session.acceptPanelSignIn(tokens());
        projectId = "project";
        render();
      });
      await frames();
    },
  };
}

async function frames(count = 4) {
  for (let i = 0; i < count; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
}

async function press(key: string) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, composed: true, cancelable: true });
  await act(async () => void document.body.dispatchEvent(event));
  await frames();
}

/** The page copy in front, once shown. */
function shownCopy(shadow: ShadowRoot): HTMLIFrameElement | null {
  return shadow.querySelector<HTMLIFrameElement>('[data-testid="mockup-canvas"] iframe.shown');
}

async function waitForCopy(shadow: ShadowRoot) {
  for (let round = 0; round < 25 && shownCopy(shadow) === null; round++) await frames(1);
  return shownCopy(shadow);
}

test("Mockup mode is offered once the reviewer is signed in with the project known, and only where the page gives it a place", async () => {
  const mockupButton = (shadow: ShadowRoot) => shadow.querySelector<HTMLButtonElement>('[role="toolbar"] button[aria-label="Mockup mode"]');
  const signedOut = await reviewPanel({ signedIn: false });
  expect(signedOut.offered.at(-1)).toBe(false);
  // Signed out, the toolbar has no Mockup and M changes nothing: the review page signs people in only to post.
  expect(mockupButton(signedOut.shadow)).toBeNull();
  await press("m");
  expect(signedOut.calls).toEqual([]);

  await signedOut.signIn();
  expect(signedOut.offered.at(-1)).toBe(true);
  // Offered, the toolbar's Mockup asks the page to switch.
  await act(async () => mockupButton(signedOut.shadow)!.click());
  expect(signedOut.calls).toEqual(["mode:mockup"]);
  await act(async () => root?.unmount());
  root = null;

  const noPlace = await reviewPanel({ place: false });
  expect(noPlace.offered).not.toContain(true);
  await act(async () => root?.unmount());
  root = null;

  const noMockups = await reviewPanel({ mockups: false });
  expect(noMockups.offered).not.toContain(true);
});

test("Mockup mode covers the frame with the frame's page copy, sandboxed without scripts, leaving the page's bar in view", async () => {
  const { shadow } = await reviewPanel({ mode: "mockup" });
  const copy = await waitForCopy(shadow);

  expect(copy).not.toBeNull();
  // Exactly allow-same-origin: never scripts, forms, popups, or top navigation.
  expect(copy!.getAttribute("sandbox")).toBe("allow-same-origin");
  expect(copy!.contentDocument!.querySelector("h1")!.textContent).toBe("Checkout");
  // Over the frame's box, in window coordinates, clipped to it: the bar above (52 px) and the panel to the right aren't covered.
  expect([copy!.style.left, copy!.style.top, copy!.style.width, copy!.style.height]).toEqual(["0px", "52px", "760px", "500px"]);
  const canvas = shadow.querySelector<HTMLElement>('[data-testid="mockup-canvas"]')!;
  expect(canvas.style.clipPath).toBe(`inset(52px ${window.innerWidth - 760}px ${window.innerHeight - 552}px 0px)`);
  // Its hint sits inside the frame, below the bar.
  expect(shadow.querySelector<HTMLElement>(".mode-hint")!.style.top).toBe("64px");
  // Beside a wide frame the Mockup panel shows while the page has it open, and closes as the sidebar does.
  expect(shadow.querySelector('aside[aria-label="Mockup"]:not([hidden]) button[aria-label="Close sidebar"]')).not.toBeNull();
});

test("a hostile page copy runs, navigates, and submits nothing", async () => {
  const before = window.location.href;
  const { shadow } = await reviewPanel({ mode: "mockup", copy: async () => pageCopy(HOSTILE) });
  const copy = await waitForCopy(shadow);
  expect(copy).not.toBeNull();
  expect(copy!.getAttribute("sandbox")).toBe("allow-same-origin");

  const shown = copy!.contentDocument!;
  const elements = Array.from(shown.querySelectorAll("*"));
  expect(elements.filter((element) => ["script", "iframe", "object", "embed"].includes(element.localName))).toEqual([]);
  expect(shown.querySelector("meta[http-equiv]")).toBeNull();
  const attributes = elements.flatMap((element) => element.getAttributeNames().map((name) => `${name}=${element.getAttribute(name)}`));
  expect(attributes.filter((attribute) => /^(on|target|formtarget|action|formaction|srcdoc|referrerpolicy)|javascript:/i.test(attribute))).toEqual([]);
  // The copy's own base is replaced by the page it came from, on the lease origin, without its query.
  expect(Array.from(shown.querySelectorAll("base")).map((base) => base.outerHTML)).toEqual([`<base href="${FRAME}/pilot">`]);
  expect(shown.querySelector('meta[name="referrer"]')!.getAttribute("content")).toBe("");

  // Clicking the copy's links and submitting its form still does nothing.
  await act(async () => {
    (shown.querySelector('[data-critiqs-node="3"]') as HTMLElement).click();
    (shown.querySelector('[data-critiqs-node="4"]') as HTMLElement).click();
    shown.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await frames();
  expect((window as { critiqsRan?: unknown }).critiqsRan).toBeUndefined();
  expect(window.location.href).toBe(before);
  // What was shown is what's left of the copy: its elements and text.
  expect(shown.querySelector("h1")!.textContent).toBe("Checkout");
  expect(shown.querySelector("input[name=card]")).not.toBeNull();
});

test("the frame's page copy is cleaned at the review link's boundary, before Mockup mode shows or stores it", async () => {
  const { endpoint } = await reviewPanel({ copy: async () => pageCopy(HOSTILE) });
  const copy = await endpoint.request("copyPage", {});

  expect(copy.url).toBe("https://shop.example.com/pilot");
  expect(copy.html).not.toMatch(/<script|<iframe|http-equiv|onload=|onclick=|onerror=|target=|action=|javascript:/i);
  expect(copy.html).not.toContain(`<base href="https://evil.example/"`);
  expect(copy.html).toContain(`<base href="${FRAME}/pilot">`);
  expect(copy.html).toContain("Checkout");
});

test("a page copy the frame reports for an address off its lease origin is refused", async () => {
  const offOrigin = async () => pageCopy("<p>Elsewhere</p>", "https://evil.example/pilot");
  const { endpoint } = await reviewPanel({ copy: offOrigin });
  expect(endpoint.request("copyPage", {})).rejects.toThrow("outside this review link");
  await act(async () => root?.unmount());
  root = null;

  const { shadow } = await reviewPanel({ mode: "mockup", copy: offOrigin });
  await frames(6);
  expect(shownCopy(shadow)).toBeNull();
  expect(shadow.textContent).toContain("The page couldn't be frozen");
});

test("M toggles Mockup mode, and leaving it returns to Comment", async () => {
  const { shadow, calls } = await reviewPanel();
  await press("m");
  expect(calls).toEqual(["mode:mockup"]);
  expect(await waitForCopy(shadow)).not.toBeNull();

  await press("m");
  expect(calls).toEqual(["mode:mockup", "mode:comment"]);
  expect(shadow.querySelector('[data-testid="mockup-canvas"]')).toBeNull();
});

test("on a narrow screen, Mockup mode's panel is the page's sheet, which closes back to the frame", async () => {
  let closed = 0;
  const { shadow } = await reviewPanel({ mode: "mockup", panel: { layout: "sheet", open: false, onOpenChange: (open) => void (open || closed++) } });
  await waitForCopy(shadow);
  expect(shadow.querySelector('aside[aria-label="Mockup"]')).toBeNull();
  await act(async () => root?.unmount());
  root = null;

  const opened = await reviewPanel({ mode: "mockup", panel: { layout: "sheet", open: true, onOpenChange: (open) => void (open || closed++) } });
  const sheet = opened.shadow.querySelector('aside[aria-label="Mockup"]:not([hidden])')!;
  expect(sheet.classList.contains("sheet")).toBe(true);
  await act(async () => sheet.querySelector<HTMLButtonElement>('button[aria-label="Close mockups"]')!.click());
  expect(closed).toBe(1);
});

test("on a narrow screen, Escape closes Mockup mode's sheet as its Close button does", async () => {
  let closed = 0;
  const { shadow, calls } = await reviewPanel({ mode: "mockup", panel: { layout: "sheet", open: true, onOpenChange: (open) => void (open || closed++) } });
  await waitForCopy(shadow);
  expect(shadow.querySelector('aside[aria-label="Mockup"]:not([hidden])')).not.toBeNull();
  await press("Escape");
  expect(closed).toBe(1);
  // Mockup mode stays on.
  expect(calls).toEqual([]);
});

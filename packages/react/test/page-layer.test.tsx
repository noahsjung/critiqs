import { afterEach, expect, test } from "bun:test";
import {
  directTransports,
  type ElementRef,
  type PageDisplay,
  type PageEvents,
  type PageMessage,
  type PageTransport,
  panelEndpoint,
  type TargetLocation,
} from "@critiqs/core";
import { act } from "react";
import { createPageLayer, type PageLayer } from "../src/page-layer/layer.tsx";
import { PageLink } from "../src/page-layer/link.ts";
import type { HostContext } from "../src/host.ts";
import { withNavigationApi } from "./navigation-api.ts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const CHANNEL = "test";
const NOTHING: PageDisplay = { hidden: false, exposedRight: null, watch: [], pins: [], selected: null, highlight: null, picking: null, picked: null };
const at = (purposeId: string): TargetLocation => ({
  screen: "settings",
  viewState: {},
  scope: "shared",
  target: { purposeId, recordKey: null, clues: { tagName: "button", role: null, label: null, path: "" } },
});
const originalUrl = window.location.href;

let layer: PageLayer | null = null;
let page: HTMLElement | null = null;
let host: HTMLElement | null = null;
afterEach(async () => {
  await act(async () => layer?.destroy());
  layer = null;
  page?.remove();
  host?.remove();
  setURL(originalUrl);
});

const setURL = (url: string) => (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(url);

/** A button the page shows, at a fixed place on screen. */
function button(purposeId: string) {
  const element = document.createElement("button");
  element.setAttribute("data-critiqs-id", purposeId);
  element.textContent = purposeId;
  element.getBoundingClientRect = () => new DOMRect(40, 80, 120, 30);
  element.getClientRects = () => [new DOMRect(40, 80, 120, 30)] as unknown as DOMRectList;
  (element as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true;
  return element;
}

/**
 * Messages delivered later and copied, as between two documents: nothing the
 * panel holds is an object of the page's, and nothing arrives in the same call.
 */
function apartTransports(): [PageTransport, PageTransport] {
  const [a, b] = directTransports();
  const apart = (end: PageTransport): PageTransport => ({
    ...end,
    send: (message) => {
      const copy = structuredClone(message) as PageMessage;
      setTimeout(() => end.send(copy));
    },
  });
  return [apart(a), apart(b)];
}

async function start({
  restoreContext,
  transports = directTransports(),
  getContext = () => ({ screen: "settings" }),
}: { restoreContext?: (request: { signal: AbortSignal }) => Promise<void>; transports?: [PageTransport, PageTransport]; getContext?: () => HostContext } = {}) {
  page = document.createElement("main");
  page.append(button("save"));
  document.body.append(page);
  host = document.createElement("critiqs-root");
  document.body.append(host);
  const container = document.createElement("div");
  host.attachShadow({ mode: "open" }).append(container);
  const [panelSide, pageSide] = transports;
  layer = createPageLayer({
    transport: pageSide,
    channel: CHANNEL,
    host,
    shadow: host.shadowRoot!,
    container,
    pageHost: { getContext, ...(restoreContext === undefined ? {} : { restoreContext }) },
  });
  const panel = panelEndpoint(panelSide, { channel: CHANNEL });
  const events: { [E in keyof PageEvents]?: PageEvents[E][] } = {};
  for (const name of ["picked", "pin", "state", "outsideClick"] as const) {
    panel.on(name, (data) => ((events[name] ??= [] as never) as unknown[]).push(data));
  }
  return { panel, events, shadow: host.shadowRoot! };
}

test("the page layer locates watched threads and draws pins only for those it finds", async () => {
  const { panel, events, shadow } = await start();
  const state = await act(async () =>
    panel.request("display", {
      ...NOTHING,
      watch: [
        { threadId: "shown", location: at("save") },
        { threadId: "gone", location: at("delete") },
        { threadId: "elsewhere", location: { ...at("save"), screen: "billing" } },
      ],
      pins: ["shown", "gone", "elsewhere"].map((threadId) => ({ threadId, authorName: "Dana Reviewer", unread: false, resolved: false, tickets: [] })),
    }),
  );
  expect(state.located.shown).toEqual({ status: "found", occurrences: [{ ref: expect.any(String), recordKey: null }] });
  expect(state.located.gone).toEqual({ status: "not-found" });
  expect(state.located.elsewhere).toBeNull();
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  const pins = shadow.querySelectorAll<HTMLButtonElement>(".pin");
  expect(pins).toHaveLength(1);
  // A pin's click names its thread and the occurrence, by the same handle the panel was given.
  await act(async () => pins[0]!.click());
  const found = state.located.shown!;
  expect(events.pin).toEqual([{ threadId: "shown", occurrence: found.status === "found" ? found.occurrences[0]! : (null as never) }]);
});

test("in Comment mode, a click on the page is kept from it and reported as a handle, the target, and the context", async () => {
  const { panel, events, shadow } = await start();
  const target = page!.querySelector("button")!;
  let pageSawClick = false;
  target.addEventListener("click", () => (pageSawClick = true));
  document.elementFromPoint = () => target;
  await act(async () => void (await panel.request("display", { ...NOTHING, picking: { hint: "Select an element", paused: false } })));
  expect(shadow.querySelector(".mode-hint")?.textContent).toBe("Select an element");
  await act(async () => void target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: 50, clientY: 90 })));
  expect(pageSawClick).toBe(false);
  expect(events.picked).toEqual([
    {
      occurrence: { ref: expect.any(String), recordKey: null },
      target: { purposeId: "save", recordKey: null, clues: expect.objectContaining({ tagName: "button" }) },
      context: { screen: "settings", viewState: {}, persona: null },
    },
  ]);
  // The handle measures the same element.
  const measured = await panel.request("measure", { ref: events.picked![0]!.occurrence.ref });
  expect(measured.marker).toEqual({ x: 40 + window.scrollX, y: 80 + window.scrollY, width: 120, height: 30 });
  // A handle the page layer never gave out points nowhere.
  expect((await panel.request("measure", { ref: "e999" as ElementRef })).marker).toBeNull();
});

test("taking a shared link out of the page's address keeps every other change to it", async () => {
  const link = (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM;
  link.setURL("https://prototype.example/settings?critiqs=t1.m1&tab=members");
  const { panel } = await start();
  // The page changed its address since the panel last heard, such as a checkout return being removed.
  window.history.replaceState(null, "", "/settings?critiqs=t1.m1&tab=billing");
  await panel.request("removeLink", {});
  expect(window.location.href).toBe("https://prototype.example/settings?tab=billing");
});

test("a panel that goes away leaves nothing on the page: no pins, and no Comment mode keeping clicks from it", async () => {
  const transports = directTransports();
  const { panel, shadow } = await start({ transports });
  const target = page!.querySelector("button")!;
  let pageSawClick = false;
  target.addEventListener("click", () => (pageSawClick = true));
  document.elementFromPoint = () => target;
  await act(async () =>
    void (await panel.request("display", {
      ...NOTHING,
      watch: [{ threadId: "shown", location: at("save") }],
      pins: [{ threadId: "shown", authorName: "Dana", unread: false, resolved: false, tickets: [] }],
      picking: { hint: "Select an element", paused: false },
    })),
  );
  expect(shadow.querySelector(".mode-hint")).not.toBeNull();
  await act(async () => transports[0].close());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(shadow.querySelector(".mode-hint")).toBeNull();
  expect(shadow.querySelectorAll(".pin")).toHaveLength(0);
  await act(async () => void target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
  expect(pageSawClick).toBe(true);
});

test("a long view state value from the host still picks, as installed Critiqs always did", async () => {
  const { panel, events } = await start({ getContext: () => ({ screen: "settings", viewState: { filter: "x".repeat(5000), count: Number.NaN } }) });
  const target = page!.querySelector("button")!;
  document.elementFromPoint = () => target;
  await act(async () => void (await panel.request("display", { ...NOTHING, picking: { hint: null, paused: false } })));
  await act(async () => void target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
  expect(events.picked).toHaveLength(1);
  expect(events.picked![0]!.context.viewState).toEqual({ filter: "x".repeat(5000), count: null });
});

test("a view state key named __proto__ is kept as the host's own key", async () => {
  const viewState = JSON.parse('{"__proto__": "admin", "tab": "members"}');
  const { panel } = await start({ getContext: () => ({ screen: "settings", viewState }) });
  const { context } = await panel.request("measure", { ref: null });
  expect(Object.hasOwn(context.viewState, "__proto__")).toBe(true);
  expect(context.viewState.__proto__ as unknown).toBe("admin");
  expect(context.viewState.tab).toBe("members");
});

test("cancelling a reveal stops the host's restore", async () => {
  let restoreSignal: AbortSignal | null = null;
  const { panel } = await start({
    restoreContext: ({ signal }) =>
      new Promise((resolve) => {
        restoreSignal = signal;
        signal.addEventListener("abort", () => resolve());
      }),
  });
  const controller = new AbortController();
  const revealing = panel.request("reveal", { threadId: "t", location: { ...at("save"), screen: "billing" }, chosen: null }, { signal: controller.signal }).catch((error: unknown) => error);
  await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  expect(restoreSignal).not.toBeNull();
  controller.abort();
  expect(await revealing).toMatchObject({ code: "cancelled" });
  expect(restoreSignal!.aborted).toBe(true);
});

test("what the page layer draws hides while a screenshot is taken from outside the page", async () => {
  const { panel, shadow } = await start();
  await act(async () => void (await panel.request("display", NOTHING)));
  const overlay = () => shadow.querySelector<HTMLElement>(".page-layer")!;
  expect(overlay().style.visibility).toBe("");
  await act(async () => void (await panel.request("conceal", { concealed: true })));
  expect(overlay().style.visibility).toBe("hidden");
  await act(async () => void (await panel.request("conceal", { concealed: false })));
  expect(overlay().style.visibility).toBe("");
});

test("a panel in another document follows the page, and starts again with a page layer that restarts", async () => {
  const transports = apartTransports();
  const { shadow } = await start({ transports });
  const link = new PageLink(panelEndpoint(transports[0], { channel: CHANNEL }));
  await link.connect();
  expect(link.overPage).toBe(false);
  expect(link.getState().context.screen).toBe("settings");
  link.display({ ...NOTHING, watch: [{ threadId: "shown", location: at("save") }], pins: [{ threadId: "shown", authorName: "Dana", unread: true, resolved: false, tickets: [] }] });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(link.getState().located.shown?.status).toBe("found");
  expect(shadow.querySelectorAll(".pin")).toHaveLength(1);

  // The frame loads another page: a new page layer starts with nothing drawn, and the panel sends it the display again.
  // A request the old page never answered fails, rather than leaving the panel waiting, such as on "Saving…".
  const stranded = link.request("measure", { ref: null }, {}).catch((error: unknown) => error);
  await act(async () => layer!.destroy());
  host!.remove();
  page!.remove();
  layer = null;
  const again = await start({ transports });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 80)));
  expect(again.shadow.querySelectorAll(".pin")).toHaveLength(1);
  expect(link.getState().located.shown?.status).toBe("found");
  expect(["cancelled", "gone"]).toContain(((await stranded) as { code: string }).code);
  link.close();
});

test("the page layer tells the panel about each new address as soon as the app changes it, not at its next check", async () => {
  setURL("https://shop.example/home");
  const leaveNavigationApi = withNavigationApi();
  try {
    const { events } = await start();
    const before = events.state?.length ?? 0;
    const addresses = () => (events.state ?? []).slice(before).map((state) => new URL(state.url).pathname);
    // pushState and replaceState fire no event of their own; the Navigation API reports them.
    window.history.replaceState(null, "", "/other");
    window.history.pushState(null, "", "/settings");
    expect(addresses()).toEqual(["/other", "/settings"]);
  } finally {
    leaveNavigationApi();
  }
});

test("a page whose own `navigation` isn't the browser's, such as a named element list or its own object, still gets Critiqs, by checking", async () => {
  setURL("https://shop.example/home");
  const named = document.createElement("div");
  named.id = "navigation";
  const fakes: unknown[] = [
    document.getElementsByTagName("div"),
    named,
    { addEventListener() { throw new Error("not this"); }, removeEventListener() { throw new Error("not this"); } },
  ];
  for (const fake of fakes) {
    Object.defineProperty(window, "navigation", { configurable: true, value: fake });
    try {
      const { events } = await start();
      const before = events.state?.length ?? 0;
      window.history.pushState(null, "", "/other");
      window.dispatchEvent(new Event("popstate"));
      expect((events.state ?? []).slice(before).map((state) => new URL(state.url).pathname)).toEqual(["/other"]);
      await act(async () => layer?.destroy());
      setURL("https://shop.example/home");
      layer = null;
    } finally {
      delete (window as { navigation?: unknown }).navigation;
    }
  }
});

test("without the Navigation API, going back or forward and a new fragment are still reported at once", async () => {
  setURL("https://shop.example/home");
  const { events } = await start();
  const before = events.state?.length ?? 0;
  const addresses = () => (events.state ?? []).slice(before).map((state) => new URL(state.url).pathname + new URL(state.url).hash);
  window.history.pushState(null, "", "/other");
  window.dispatchEvent(new Event("popstate"));
  window.history.pushState(null, "", "/other#reviews");
  window.dispatchEvent(new Event("hashchange"));
  expect(addresses()).toEqual(["/other", "/other#reviews"]);
});

test("page changes are noticed after a client router replaces <body>", async () => {
  const { panel, events } = await start();
  const initial = await act(async () =>
    panel.request("display", {
      ...NOTHING,
      watch: [{ threadId: "shown", location: at("save") }],
      pins: [{ threadId: "shown", authorName: "Dana", unread: false, resolved: false, tickets: [] }],
    }),
  );
  expect(initial.located.shown?.status).toBe("found");

  const swapped = document.createElement("body");
  document.documentElement.replaceChild(swapped, document.body);
  // Keep host attached in the new body, as Astro's persisted host does.
  swapped.append(host!);
  await act(async () => new Promise((resolve) => setTimeout(resolve, 40)));
  const afterSwap = events.state!.at(-1)!;
  expect(afterSwap.version).toBeGreaterThan(initial.version);
  expect(afterSwap.located.shown).toEqual({ status: "not-found" });

  // A watched element added to the new body is also observed.
  const replacement = button("save");
  swapped.append(replacement);
  await act(async () => new Promise((resolve) => setTimeout(resolve, 40)));
  const afterAdd = events.state!.at(-1)!;
  expect(afterAdd.version).toBeGreaterThan(afterSwap.version);
  expect(afterAdd.located.shown?.status).toBe("found");
});

test("unrelated DOM mutations keep PageLink state identity stable while still notifying activity listeners", async () => {
  const transports = directTransports();
  await start({ transports });
  const link = new PageLink(panelEndpoint(transports[0], { channel: CHANNEL }), { initial: layer!.state() });
  link.display({
    ...NOTHING,
    watch: [{ threadId: "shown", location: at("save") }],
    pins: [{ threadId: "shown", authorName: "Dana", unread: false, resolved: false, tickets: [] }],
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 40)));

  const beforeState = link.getState();
  let notifications = 0;
  const stop = link.subscribe(() => void notifications++);

  const noise = document.createElement("span");
  noise.textContent = "typing...";
  page!.append(noise);
  noise.textContent = "still typing...";
  await act(async () => new Promise((resolve) => setTimeout(resolve, 40)));

  // Subscribers (such as thumbnail settling) still hear page activity, while getState()
  // keeps its exact object identity so useSyncExternalStore consumers skip re-rendering.
  expect(notifications).toBeGreaterThan(0);
  expect(link.getState()).toBe(beforeState);
  stop();
  link.close();
});

test("replacing an anchor or trigger DOM node re-draws pins onto the new live node even when triggers boolean state is equal", async () => {
  const transports = directTransports();
  const { events, shadow } = await start({ transports });
  const link = new PageLink(panelEndpoint(transports[0], { channel: CHANNEL }), { initial: layer!.state() });
  const triggerBtn = button("trigger-btn");
  triggerBtn.setAttribute("aria-expanded", "false");
  triggerBtn.getBoundingClientRect = () => new DOMRect(40, 80, 120, 30);
  page!.append(triggerBtn);

  const trigger = {
    target: { purposeId: "trigger-btn", recordKey: null, clues: { tagName: "button", role: null, label: "trigger-btn", path: "" } },
    surface: "popover" as const,
    safeAutoOpen: true,
  };

  link.display({
    ...NOTHING,
    watch: [
      { threadId: "live", location: at("save") },
      { threadId: "hidden", location: at("inside-popover"), trigger },
    ],
    pins: [
      { threadId: "live", authorName: "Dana", unread: false, resolved: false, tickets: [] },
      { threadId: "hidden", authorName: "Sam", unread: false, resolved: false, tickets: [] },
    ],
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  const initial = link.getState();
  expect(initial.located.live?.status).toBe("found");
  expect(initial.located.hidden).toEqual({ status: "not-found" });
  expect(initial.triggers).toEqual({ hidden: true });

  // A pin is drawn again, then placed once the next frame has measured it.
  const pinAt = async (selector: string, left: string) => {
    for (let i = 0; i < 100 && shadow.querySelector<HTMLElement>(selector)?.style.left !== left; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  };

  // 1. Replace the trigger button with a new DOM node at a different position.
  //    state.triggers stays `{ hidden: true }` (equal measured state!), so PageLink keeps its
  //    state object identity, yet the hint pin MUST move to the new live trigger node.
  const freshTrigger = button("trigger-btn");
  freshTrigger.setAttribute("aria-expanded", "false");
  freshTrigger.getBoundingClientRect = () => new DOMRect(300, 220, 120, 30);
  triggerBtn.replaceWith(freshTrigger);
  await pinAt(".pin.hint", "420px");

  expect(link.getState()).toBe(initial);
  const hintPin = shadow.querySelector<HTMLButtonElement>(".pin.hint")!;
  expect(hintPin).not.toBeNull();
  expect(hintPin.style.left).toBe("420px");
  expect(hintPin.style.top).toBe("220px");
  await act(async () => hintPin.click());
  const clickedHint = events.pin!.at(-1)!;
  expect(clickedHint.threadId).toBe("hidden");
  expect(clickedHint.hint).toBe(true);
  expect(layer!.element(clickedHint.occurrence.ref) === freshTrigger).toBe(true);

  // 2. Replace the live anchor node with a new DOM node carrying the same data-critiqs-id.
  const oldAnchor = page!.querySelector('[data-critiqs-id="save"]')!;
  const freshAnchor = button("save");
  freshAnchor.getBoundingClientRect = () => new DOMRect(120, 160, 100, 30);
  oldAnchor.replaceWith(freshAnchor);
  await pinAt(".pin:not(.hint)", "220px");

  const livePin = shadow.querySelector<HTMLButtonElement>(".pin:not(.hint)")!;
  expect(livePin).not.toBeNull();
  expect(livePin.style.left).toBe("220px");
  expect(livePin.style.top).toBe("160px");
  await act(async () => livePin.click());
  const clickedLive = events.pin!.at(-1)!;
  expect(clickedLive.threadId).toBe("live");
  expect(layer!.element(clickedLive.occurrence.ref) === freshAnchor).toBe(true);
  link.close();
});

test("PageLink preserves located and context identity across URL changes while still notifying listeners", async () => {
  setURL("https://shop.example/settings");
  const transports = apartTransports();
  await start({ transports });
  const link = new PageLink(panelEndpoint(transports[0], { channel: CHANNEL }));
  await link.connect();
  link.display({
    ...NOTHING,
    watch: [{ threadId: "shown", location: at("save") }],
    pins: [],
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

  const before = link.getState();
  let notifications = 0;
  const stop = link.subscribe(() => void notifications++);

  window.history.pushState(null, "", "/settings?tab=billing");
  window.dispatchEvent(new Event("popstate"));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

  const after = link.getState();
  expect(notifications).toBeGreaterThan(0);
  expect(after.version).toBeGreaterThan(before.version);
  expect(after.url).toBe("https://shop.example/settings?tab=billing");
  expect(after.context).toBe(before.context);
  expect(after.located).toBe(before.located);
  stop();
  link.close();
});

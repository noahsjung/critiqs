import { afterEach, describe, expect, test } from "bun:test";
import type { Anchor, AnchorTrigger, ThreadDetail, ThreadSummary } from "@critiqs/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App } from "../src/App.tsx";
import type { CritiqsProps } from "../src/host.ts";
import { Session } from "../src/session.ts";
import { TransportContext } from "../src/transport.ts";
import { visibleRect } from "../src/ui/Pins.tsx";
import { commentField, typeInto } from "./comment-field.ts";
import { type FakeBackend, fakeTransport } from "./fake-transport.tsx";

const originalUrl = window.location.href;
const SIGN_IN = "https://auth.example";

let root: Root | null = null;
let host: HTMLElement | null = null;
let cleanupNodes: Element[] = [];
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  for (const node of cleanupNodes) node.remove();
  cleanupNodes = [];
  localStorage.clear();
  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(originalUrl);
});

function box(element: Element, rect: { x: number; y: number; width: number; height: number }) {
  element.getBoundingClientRect = () => new DOMRect(rect.x, rect.y, rect.width, rect.height);
  element.getClientRects = () => [new DOMRect(rect.x, rect.y, rect.width, rect.height)] as unknown as DOMRectList;
  (element as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true;
}

function makeAnchor(overrides: Partial<Anchor> = {}): Anchor {
  return {
    screen: "/items",
    viewState: {},
    scope: "shared",
    target: {
      purposeId: "missing-el",
      recordKey: null,
      clues: { tagName: "button", role: null, label: "Apply", path: "div:2/div:1/button:1" },
    },
    evidence: {
      url: "https://prototype.example/items",
      capturedAt: 1,
      revision: "v1",
      persona: null,
      viewport: { width: 1280, height: 800 },
      marker: { x: 40, y: 80, width: 100, height: 30 },
      userAgent: "Browser",
    },
    ...overrides,
  };
}

function makeSummary(id: string, body: string, anchor: Anchor): ThreadSummary {
  return {
    _id: id,
    status: "open",
    anchor,
    location: null,
    tags: [],
    createdAt: 1,
    lastMessageAt: 1,
    messageCount: 1,
    unread: false,
    preview: { body, authorName: "Dana", authorImageUrl: null },
  };
}

function makeDetail(summary: ThreadSummary): ThreadDetail {
  return {
    _id: summary._id,
    status: summary.status,
    anchor: summary.anchor,
    tags: summary.tags,
    capture: { status: "failed", failureReason: "Blocked by the browser." },
    createdAt: summary.createdAt,
    lastMessageAt: summary.lastMessageAt,
    messageCount: 1,
    projectId: "project",
    statusChangedByName: null,
    reattachedByName: null,
    readState: { lastReadAt: 1, manualUnread: false },
    messages: [
      {
        _id: `msg-${summary._id}`,
        body: summary.preview?.body ?? "Comment",
        createdAt: 1,
        editedAt: null,
        revision: "v1",
        author: { name: "Dana", imageUrl: null },
        isMine: false,
        reactions: [],
        mentions: [],
      },
    ],
  };
}

async function frames(count = 4) {
  for (let i = 0; i < count; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
}

async function mountApp(backend: FakeBackend, integration: Partial<CritiqsProps> = {}, url = "https://prototype.example/items") {
  (window as unknown as { happyDOM: { setURL(next: string): void } }).happyDOM.setURL(url);
  const payload = btoa(JSON.stringify({ sub: "dana", name: "Dana", email: "dana@example.com" }));
  localStorage.setItem(
    `critiqs:session:${SIGN_IN}`,
    JSON.stringify({ accessToken: `header.${payload}.signature`, refreshToken: "fixture-token", expiresAt: Date.now() + 900_000 }),
  );
  localStorage.setItem("critiqs:sidebar-open", JSON.stringify(true));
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
          props={{ projectId: "project", ...integration }}
          deployment={{
            backendUrl: "https://backend.convex.cloud",
            siteUrl: "https://backend.convex.site",
            signInUrl: SIGN_IN,
            transport: "convex",
            signIn: null,
            anchorTrigger: true,
          }}
          session={session}
          host={host!}
          shadow={host!.shadowRoot!}
        />
      </TransportContext.Provider>,
    ),
  );
  await frames();
  await act(async () => shadow.querySelector<HTMLButtonElement>('[aria-label="Comment mode"]')!.click());
  await frames();
  return shadow;
}

const section = (shadow: ShadowRoot, title: string) =>
  shadow.querySelector<HTMLElement>(`section[aria-label="${title}"]`);
const threadWindow = (shadow: ShadowRoot) => shadow.querySelector<HTMLElement>('section[aria-label="Comment thread"]');

describe("visibleRect with position: fixed", () => {
  test("does not clip a position: fixed target against an overflow: hidden ancestor without transform", () => {
    const shell = document.createElement("div");
    shell.style.overflow = "hidden";
    box(shell, { x: 0, y: 0, width: 300, height: 100 });
    const fixed = document.createElement("div");
    fixed.style.position = "fixed";
    box(fixed, { x: 100, y: 240, width: 200, height: 80 });
    shell.append(fixed);
    document.body.append(shell);
    cleanupNodes.push(shell);

    const rect = visibleRect(fixed, 1280);
    expect(rect).not.toBeNull();
    expect({ x: rect!.x, y: rect!.y, width: rect!.width, height: rect!.height }).toEqual({ x: 100, y: 240, width: 200, height: 80 });
  });

  test("does not clip a child inside a position: fixed dialog against an outer overflow: hidden shell", () => {
    const shell = document.createElement("div");
    shell.style.overflow = "hidden";
    box(shell, { x: 0, y: 0, width: 300, height: 100 });
    const dialog = document.createElement("div");
    dialog.style.position = "fixed";
    box(dialog, { x: 80, y: 220, width: 260, height: 140 });
    const button = document.createElement("button");
    box(button, { x: 100, y: 260, width: 100, height: 32 });
    dialog.append(button);
    shell.append(dialog);
    document.body.append(shell);
    cleanupNodes.push(shell);

    const rect = visibleRect(button, 1280);
    expect(rect).not.toBeNull();
    expect({ x: rect!.x, y: rect!.y, width: rect!.width, height: rect!.height }).toEqual({ x: 100, y: 260, width: 100, height: 32 });
  });

  test("still clips a position: fixed target when an ancestor establishes a fixed containing block via transform", () => {
    const transformed = document.createElement("div");
    transformed.style.overflow = "hidden";
    transformed.style.transform = "translateZ(0)";
    box(transformed, { x: 0, y: 0, width: 300, height: 100 });
    const fixed = document.createElement("div");
    fixed.style.position = "fixed";
    box(fixed, { x: 100, y: 240, width: 200, height: 80 });
    transformed.append(fixed);
    document.body.append(transformed);
    cleanupNodes.push(transformed);

    expect(visibleRect(fixed, 1280)).toBeNull();
  });

  test("clips a position: fixed target when an ancestor establishes a fixed containing block via translate or container-type", () => {
    for (const setup of [
      (el: HTMLElement) => el.style.setProperty("translate", "10px 0"),
      (el: HTMLElement) => el.style.setProperty("container-type", "inline-size"),
    ]) {
      const container = document.createElement("div");
      container.style.overflow = "hidden";
      setup(container);
      box(container, { x: 0, y: 0, width: 300, height: 100 });
      const fixed = document.createElement("div");
      fixed.style.position = "fixed";
      box(fixed, { x: 100, y: 240, width: 200, height: 80 });
      container.append(fixed);
      document.body.append(container);
      cleanupNodes.push(container);

      expect(visibleRect(fixed, 1280)).toBeNull();
    }
  });
});

describe("calmer Hidden on this page sidebar rows", () => {
  test("renders Hidden on this page header, compact muted metadata, no amber warning rows, and no thumbnails", async () => {
    const trigger = (label: string, surface: AnchorTrigger["surface"]): AnchorTrigger => ({
      target: { purposeId: null, recordKey: null, clues: { tagName: "button", role: null, label, path: "main:1/button:1" } },
      surface,
      safeAutoOpen: true,
    });
    const tPopover = makeSummary("t-pop", "Popover item copy", makeAnchor({ trigger: trigger("Quick filters", "popover") }));
    const tNoTrigger = makeSummary("t-plain", "Removed badge", makeAnchor());
    const tView = makeSummary("t-view", "Billing tab copy", makeAnchor({ viewState: { tab: "Billing" } }));
    const tScreen = makeSummary(
      "t-screen",
      "Billing screen spacing",
      makeAnchor({
        screen: "/settings/billing",
        evidence: { ...makeAnchor().evidence, url: "https://prototype.example/settings/billing" },
      }),
    );

    const backend: FakeBackend = {
      project: { _id: "project", name: "Pilot", tags: [], createdAt: 1, reviewUrl: null, isOwner: true },
      threads: [tPopover, tNoTrigger, tView, tScreen],
      threadDetails: {
        "t-pop": makeDetail(tPopover),
        "t-plain": makeDetail(tNoTrigger),
        "t-view": makeDetail(tView),
        "t-screen": makeDetail(tScreen),
      },
    };

    const shadow = await mountApp(backend);
    expect(section(shadow, "Other views on this screen")).toBeNull();

    const hiddenSection = section(shadow, "Hidden on this page")!;
    expect(hiddenSection).not.toBeNull();
    // Strictly text-only rows: no thumbnail images inside sidebar entries.
    expect(hiddenSection.querySelectorAll(".entry img").length).toBe(0);

    const entries = Array.from(hiddenSection.querySelectorAll<HTMLButtonElement>(".entry"));
    const byText = (snippet: string) => entries.find((e) => e.textContent?.includes(snippet))!;
    expect(byText("Popover item copy").querySelector(".status-tag")?.textContent).toBe("In popover · Quick filters");
    expect(byText("Removed badge").querySelector(".status-tag")).toBeNull();
    expect(byText("Billing tab copy").querySelector(".status-tag")?.textContent).toBe("tab: Billing");
    expect(hiddenSection.textContent).not.toContain("Not shown in this view; it may be hidden");

    const otherScreens = section(shadow, "Other screens")!;
    expect(otherScreens).not.toBeNull();
    expect(otherScreens.querySelector(".status-tag")?.textContent).toBe("/settings/billing");

    // Full details stay inside the open thread card when selected, plus 1-click Go to /settings/billing.
    await act(async () => byText("Removed badge").click());
    await frames();
    expect(threadWindow(shadow)!.textContent).toContain("Not shown in this view; it may be hidden, changed, or removed");

    await act(async () => otherScreens.querySelector<HTMLButtonElement>(".entry")!.click());
    await frames();
    const goTo = threadWindow(shadow)!.querySelector<HTMLAnchorElement>('a.btn[href*="settings/billing"]')!;
    expect(goTo).not.toBeNull();
    expect(goTo.textContent?.trim()).toBe("Go to /settings/billing");
    expect(goTo.getAttribute("href")).toBe("https://prototype.example/settings/billing?critiqs=t-screen");
  });
});

describe("subtle trigger hint pins, hybrid safe auto-open, plain button fallback, and auto-snap", () => {
  test("shows dashed hint pin when closed, auto-opens verified ARIA trigger on click, re-attaches after portal shift, and snaps ThreadWindow", async () => {
    const appMain = document.createElement("main");
    const triggerBtn = document.createElement("button");
    triggerBtn.type = "button";
    triggerBtn.setAttribute("aria-expanded", "false");
    triggerBtn.setAttribute("aria-haspopup", "dialog");
    triggerBtn.setAttribute("aria-controls", "filters-dialog");
    triggerBtn.textContent = "Quick filters";
    box(triggerBtn, { x: 80, y: 60, width: 120, height: 32 });
    appMain.append(triggerBtn);
    document.body.append(appMain);
    cleanupNodes.push(appMain);

    let openClicks = 0;
    let portalEl: HTMLElement | null = null;
    triggerBtn.addEventListener("click", () => {
      openClicks++;
      triggerBtn.setAttribute("aria-expanded", "true");
      // Insert a toast sibling BEFORE the portal to shift sibling indices under <body>.
      const toast = document.createElement("div");
      toast.className = "toast-banner";
      toast.textContent = "Synced";
      document.body.append(toast);
      cleanupNodes.push(toast);

      portalEl = document.createElement("div");
      portalEl.setAttribute("data-radix-popper-content-wrapper", "");
      const dialog = document.createElement("div");
      dialog.id = "filters-dialog";
      dialog.setAttribute("role", "dialog");
      const itemBtn = document.createElement("button");
      itemBtn.type = "button";
      itemBtn.textContent = "Apply filters";
      box(itemBtn, { x: 100, y: 120, width: 120, height: 32 });
      dialog.append(itemBtn);
      portalEl.append(dialog);
      document.body.append(portalEl);
      cleanupNodes.push(portalEl);
    });

    // Anchor saved BEFORE the toast existed: portal was at div:1/div:1/button:1 (with critiqs-root as non-div).
    const thread = makeSummary(
      "t-aria",
      "Check Apply filters contrast",
      makeAnchor({
        target: {
          purposeId: null,
          recordKey: null,
          clues: { tagName: "button", role: null, label: "Apply filters", path: "div:1/div:1/button:1", portalDepth: 2 },
        },
        trigger: {
          target: {
            purposeId: null,
            recordKey: null,
            clues: { tagName: "button", role: null, label: "Quick filters", path: "main:1/button:1" },
          },
          surface: "popover",
          safeAutoOpen: true,
        },
      }),
    );

    const backend: FakeBackend = {
      project: { _id: "project", name: "Pilot", tags: [], createdAt: 1, reviewUrl: null, isOwner: true },
      threads: [thread],
      threadDetails: { "t-aria": makeDetail(thread) },
    };

    const shadow = await mountApp(backend);
    // Hint pin renders on the closed trigger button.
    const hintPins = Array.from(shadow.querySelectorAll<HTMLButtonElement>(".pin.hint"));
    expect(hintPins.length).toBe(1);
    expect(hintPins[0]!.getAttribute("aria-label")).toContain("Open hidden comment by Dana");

    // Clicking the thread in Hidden on this page auto-clicks the safe ARIA trigger once,
    // re-attaches inside the shifted portal, and opens ThreadWindow snapped beside the live pin.
    const entry = section(shadow, "Hidden on this page")!.querySelector<HTMLButtonElement>(".entry")!;
    await act(async () => entry.click());
    await frames(6);

    expect(openClicks).toBe(1);
    expect(shadow.querySelectorAll(".pin.hint").length).toBe(0);
    expect(shadow.querySelectorAll(".pin:not(.hint)").length).toBe(1);
    expect(threadWindow(shadow)).not.toBeNull();
    expect(threadWindow(shadow)!.classList.contains("docked")).toBe(false);
  });

  test("plain button without ARIA never auto-clicks: highlights trigger, offers 1-click Open button, and auto-snaps on open", async () => {
    const appMain = document.createElement("main");
    const plainBtn = document.createElement("button");
    plainBtn.type = "button";
    plainBtn.textContent = "More options";
    box(plainBtn, { x: 80, y: 60, width: 120, height: 32 });
    let scrolledToTrigger = false;
    plainBtn.scrollIntoView = () => {
      scrolledToTrigger = true;
    };
    appMain.append(plainBtn);
    document.body.append(appMain);
    cleanupNodes.push(appMain);

    let clicks = 0;
    plainBtn.addEventListener("click", () => {
      clicks++;
      const popover = document.createElement("div");
      popover.setAttribute("role", "menu");
      const item = document.createElement("button");
      item.type = "button";
      item.setAttribute("data-critiqs-id", "plain-popover-item");
      item.textContent = "Export CSV";
      box(item, { x: 100, y: 120, width: 120, height: 32 });
      popover.append(item);
      document.body.append(popover);
      cleanupNodes.push(popover);
    });

    const thread = makeSummary(
      "t-plain-btn",
      "Rename Export CSV",
      makeAnchor({
        target: {
          purposeId: "plain-popover-item",
          recordKey: null,
          clues: { tagName: "button", role: null, label: "Export CSV", path: "div:1/button:1" },
        },
        trigger: {
          target: {
            purposeId: null,
            recordKey: null,
            clues: { tagName: "button", role: null, label: "More options", path: "main:1/button:1" },
          },
          surface: "popover",
          safeAutoOpen: false,
        },
      }),
    );

    const backend: FakeBackend = {
      project: { _id: "project", name: "Pilot", tags: [], createdAt: 1, reviewUrl: null, isOwner: true },
      threads: [thread],
      threadDetails: { "t-plain-btn": makeDetail(thread) },
    };

    const shadow = await mountApp(backend);
    expect(shadow.querySelectorAll(".pin.hint").length).toBe(1);

    // Click hidden thread in sidebar -> must NOT auto-click plain button.
    const entry = section(shadow, "Hidden on this page")!.querySelector<HTMLButtonElement>(".entry")!;
    await act(async () => entry.click());
    await frames(5);

    expect(clicks).toBe(0);
    expect(scrolledToTrigger).toBe(true);
    expect(shadow.querySelector(".highlight")).not.toBeNull();
    expect(threadWindow(shadow)!.classList.contains("docked")).toBe(true);

    const openBtn = Array.from(threadWindow(shadow)!.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.trim() === "Open More options",
    )!;
    expect(openBtn).not.toBeNull();

    // 1-click Open More options opens the popover and snaps ThreadWindow onto the newly visible pin.
    await act(async () => openBtn.click());
    await frames(6);

    expect(clicks).toBe(1);
    expect(shadow.querySelectorAll(".pin.hint").length).toBe(0);
    expect(shadow.querySelectorAll(".pin:not(.hint)").length).toBe(1);
    expect(threadWindow(shadow)!.classList.contains("docked")).toBe(false);
  });

  test("docked ThreadWindow stays open when clicking the page to manually open a popover and auto-snaps onto the new pin", async () => {
    const appMain = document.createElement("main");
    const openDrawerBtn = document.createElement("button");
    openDrawerBtn.type = "button";
    openDrawerBtn.textContent = "Inspect details";
    box(openDrawerBtn, { x: 80, y: 60, width: 130, height: 32 });
    appMain.append(openDrawerBtn);
    document.body.append(appMain);
    cleanupNodes.push(appMain);

    openDrawerBtn.addEventListener("click", () => {
      const drawer = document.createElement("div");
      drawer.setAttribute("role", "dialog");
      const target = document.createElement("button");
      target.type = "button";
      target.setAttribute("data-critiqs-id", "drawer-cta");
      target.textContent = "Copy token";
      box(target, { x: 160, y: 140, width: 110, height: 32 });
      drawer.append(target);
      document.body.append(drawer);
      cleanupNodes.push(drawer);
    });

    const thread = makeSummary(
      "t-manual",
      "Shorten Copy token",
      makeAnchor({
        target: {
          purposeId: "drawer-cta",
          recordKey: null,
          clues: { tagName: "button", role: null, label: "Copy token", path: "div:1/button:1" },
        },
      }),
    );

    const backend: FakeBackend = {
      project: { _id: "project", name: "Pilot", tags: [], createdAt: 1, reviewUrl: null, isOwner: true },
      threads: [thread],
      threadDetails: { "t-manual": makeDetail(thread) },
    };

    const shadow = await mountApp(backend);
    const entry = section(shadow, "Hidden on this page")!.querySelector<HTMLButtonElement>(".entry")!;
    await act(async () => entry.click());
    await frames(4);
    expect(threadWindow(shadow)!.classList.contains("docked")).toBe(true);

    // Switch to Browse mode and click the drawer trigger directly on the page.
    await act(async () => shadow.querySelector<HTMLButtonElement>('[aria-label="Browse mode"]')!.click());
    await act(async () => {
      openDrawerBtn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true }));
      openDrawerBtn.click();
    });
    await frames(6);

    // Docked ThreadWindow stayed open and automatically snapped onto the newly visible pin.
    expect(threadWindow(shadow)).not.toBeNull();
    expect(threadWindow(shadow)!.classList.contains("docked")).toBe(false);
    expect(shadow.querySelectorAll(".pin:not(.hint)").length).toBe(1);
  });

  test("passively captures ARIA and plain-button triggers when picking inside an ephemeral surface", async () => {
    const appMain = document.createElement("main");
    const plainBtn = document.createElement("button");
    plainBtn.type = "button";
    plainBtn.textContent = "More options";
    box(plainBtn, { x: 80, y: 60, width: 120, height: 32 });
    appMain.append(plainBtn);
    document.body.append(appMain);
    cleanupNodes.push(appMain);

    let popoverItem: HTMLButtonElement | null = null;
    plainBtn.addEventListener("click", () => {
      const pop = document.createElement("div");
      pop.className = "plain-popover";
      pop.style.position = "fixed";
      popoverItem = document.createElement("button");
      popoverItem.type = "button";
      popoverItem.textContent = "Export CSV";
      box(popoverItem, { x: 100, y: 120, width: 120, height: 32 });
      pop.append(popoverItem);
      document.body.append(pop);
      cleanupNodes.push(pop);
    });

    const calls: { name: string; args: unknown }[] = [];
    const backend: FakeBackend = {
      project: { _id: "project", name: "Pilot", tags: [], createdAt: 1, reviewUrl: null, isOwner: true },
      threads: [],
      calls,
    };

    const shadow = await mountApp(backend);
    // Switch to Browse mode, click plain trigger button so the popover mounts.
    await act(async () => shadow.querySelector<HTMLButtonElement>('[aria-label="Browse mode"]')!.click());
    await frames();
    await act(async () => {
      plainBtn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true, button: 0 }));
      plainBtn.click();
    });
    await frames();
    expect(popoverItem).not.toBeNull();

    // Enter Comment mode and pick the element inside the mounted popover.
    await act(async () => shadow.querySelector<HTMLButtonElement>('[aria-label="Comment mode"]')!.click());
    await frames();
    const originalElementFromPoint = document.elementFromPoint;
    document.elementFromPoint = () => popoverItem;
    try {
      await act(async () => {
        popoverItem!.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true, clientX: 120, clientY: 130 }));
      });
    } finally {
      document.elementFromPoint = originalElementFromPoint;
    }
    await frames(4);

    // Type and submit comment.
    const form = shadow.querySelector<HTMLFormElement>("form.popover")!;
    expect(form).not.toBeNull();
    await typeInto(commentField(form, "Comment")!, "Needs icon");
    await frames();
    const submitBtn = Array.from(form.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.trim() === "Comment",
    )!;
    await act(async () => submitBtn.click());
    await frames(5);

    const created = calls.find((call) => call.name === "createThread")?.args as { anchor: Anchor } | undefined;
    expect(created).toBeDefined();
    expect(created!.anchor.trigger).toEqual({
      target: {
        purposeId: null,
        recordKey: null,
        clues: { tagName: "button", role: null, label: "More options", path: "main:1/button:1" },
      },
      surface: "popover",
      safeAutoOpen: false,
    });
  });

  test("never renders a hint pin, offers Open, or clicks a submit or link trigger", async () => {
    const appMain = document.createElement("main");
    const form = document.createElement("form");
    const submitBtn = document.createElement("button");
    submitBtn.setAttribute("type", "foo"); // invalid type inside <form> submits
    submitBtn.setAttribute("aria-expanded", "false");
    submitBtn.textContent = "Quick filters";
    box(submitBtn, { x: 80, y: 60, width: 120, height: 32 });
    form.append(submitBtn);
    appMain.append(form);
    document.body.append(appMain);
    cleanupNodes.push(appMain);

    let clicks = 0;
    submitBtn.addEventListener("click", (e) => {
      e.preventDefault();
      clicks++;
    });

    const thread = makeSummary(
      "t-unsafe",
      "Unsafe trigger thread",
      makeAnchor({
        trigger: {
          target: {
            purposeId: null,
            recordKey: null,
            clues: { tagName: "button", role: null, label: "Quick filters", path: "main:1/form:1/button:1" },
          },
          surface: "popover",
          safeAutoOpen: true,
        },
      }),
    );

    const backend: FakeBackend = {
      project: { _id: "project", name: "Pilot", tags: [], createdAt: 1, reviewUrl: null, isOwner: true },
      threads: [thread],
      threadDetails: { "t-unsafe": makeDetail(thread) },
    };

    const shadow = await mountApp(backend);
    expect(shadow.querySelectorAll(".pin.hint").length).toBe(0);

    const entry = section(shadow, "Hidden on this page")!.querySelector<HTMLButtonElement>(".entry")!;
    await act(async () => entry.click());
    await frames(5);

    expect(clicks).toBe(0);
    const openBtn = Array.from(threadWindow(shadow)!.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.trim() === "Open Quick filters",
    );
    expect(openBtn).toBeUndefined();
  });

  test("auto-opens a Radix-style pointerdown-only ARIA trigger cleanly", async () => {
    const appMain = document.createElement("main");
    const triggerBtn = document.createElement("button");
    triggerBtn.type = "button";
    triggerBtn.setAttribute("aria-expanded", "false");
    triggerBtn.setAttribute("aria-haspopup", "menu");
    triggerBtn.textContent = "Row menu";
    box(triggerBtn, { x: 80, y: 60, width: 120, height: 32 });
    appMain.append(triggerBtn);
    document.body.append(appMain);
    cleanupNodes.push(appMain);

    let pointerDowns = 0;
    let clicks = 0;
    triggerBtn.addEventListener("pointerdown", () => {
      pointerDowns++;
      triggerBtn.setAttribute("aria-expanded", "true");
      const menu = document.createElement("div");
      menu.setAttribute("role", "menu");
      const item = document.createElement("button");
      item.type = "button";
      item.setAttribute("data-critiqs-id", "radix-menu-item");
      item.textContent = "Duplicate";
      box(item, { x: 100, y: 120, width: 120, height: 32 });
      menu.append(item);
      document.body.append(menu);
      cleanupNodes.push(menu);
    });
    triggerBtn.addEventListener("click", () => {
      clicks++;
    });

    const thread = makeSummary(
      "t-radix",
      "Add shortcut hint",
      makeAnchor({
        target: {
          purposeId: "radix-menu-item",
          recordKey: null,
          clues: { tagName: "button", role: null, label: "Duplicate", path: "div:1/button:1", portalDepth: 1 },
        },
        trigger: {
          target: {
            purposeId: null,
            recordKey: null,
            clues: { tagName: "button", role: null, label: "Row menu", path: "main:1/button:1" },
          },
          surface: "popover",
          safeAutoOpen: true,
        },
      }),
    );

    const backend: FakeBackend = {
      project: { _id: "project", name: "Pilot", tags: [], createdAt: 1, reviewUrl: null, isOwner: true },
      threads: [thread],
      threadDetails: { "t-radix": makeDetail(thread) },
    };

    const shadow = await mountApp(backend);
    const entry = section(shadow, "Hidden on this page")!.querySelector<HTMLButtonElement>(".entry")!;
    await act(async () => entry.click());
    await frames(6);

    expect(pointerDowns).toBe(1);
    expect(clicks).toBe(0); // Did not double-toggle after pointerdown already opened it.
    expect(threadWindow(shadow)!.classList.contains("docked")).toBe(false);
    expect(shadow.querySelectorAll(".pin:not(.hint)").length).toBe(1);
  });
});

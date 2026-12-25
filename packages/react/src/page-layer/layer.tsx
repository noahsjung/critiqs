import {
  type AnchorTrigger,
  buildPurposeIndex,
  describeExactTarget,
  type ElementRef,
  findAnchorTrigger,
  isAllowedManualTrigger,
  isSafeAutoOpenTrigger,
  isTriggerCurrentlyOpen,
  type Located,
  type LocateResult,
  locateTarget,
  type Occurrence,
  PAGE_PROTOCOL,
  type PageContext,
  type PageDisplay,
  type PageHandlers,
  type PageLayerEndpoint,
  pageLayerEndpoint,
  type PageState,
  type PageTransport,
  type RecentClickRecord,
  type Rect,
  recordKeyOf,
  removeLink,
  type RevealResult,
  sameScreen,
  type Target,
  type TargetLocation,
  type ViewState,
  waitForTarget,
} from "@critiqs/core";
import { useCallback, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { captureView } from "../capture.ts";
import { hasMasks, markSuppliedCapture } from "../capture-supplied.ts";
import type { CritiqsProps, HostContext } from "../host.ts";
import { readContext } from "../host.ts";
import { CritiqsRootContext, madeUp } from "../root.ts";
import { freezePage, pageRecordKey } from "../mockup/freeze.ts";
import { isShown, locateShown, triggerLabelOf } from "../model.ts";
import { waitForViewMotion } from "../motion.ts";
import { Highlight, Pins, type PinTarget } from "../ui/Pins.tsx";
import { type PickedTarget, Picker, useElementRect } from "../ui/Picker.tsx";
import { activeViewportPushWidth } from "../ui/viewport-push.ts";
import { notRestoredReason, RESTORE_TIMEOUT_MS, sameViewState, wrongViewReason } from "./view.ts";
import { sameLocatedRecord, samePageContext, sameTriggersRecord } from "./state.ts";

/** The host app's functions the page layer calls. Changing them is a page-side setting, never a message. */
export interface PageHost {
  getContext?: (() => HostContext) | undefined;
  restoreContext?: CritiqsProps["restoreContext"];
}

/** A running page layer, as the page side sees it. */
export interface PageLayer {
  /** Replaces the host's functions; the panel hears the context they report. */
  setHost(host: PageHost): void;
  /** The page as the panel would see it now. */
  state(): PageState;
  /** The element a handle stands for, while it exists; for a panel in the same document only. */
  element(ref: ElementRef): Element | null;
  /** A handle for an element of the page, as a click on it gives, such as for a comment kept while the panel was drawn anew. */
  occurrence(element: Element): Occurrence;
  /** Stops answering, removes what it drew, and stops watching the page. */
  destroy(): void;
}

const NO_DISPLAY: PageDisplay = {
  hidden: false,
  exposedRight: null,
  watch: [],
  pins: [],
  selected: null,
  highlight: null,
  picking: null,
  picked: null,
};

/**
 * Starts the page layer on this page: it watches the page, draws pins,
 * highlights, and Comment mode's selection into `container` (a `.layer`
 * inside a Critiqs shadow root), and answers the panel over `transport`.
 * `host` is the Critiqs element on the page; its contents are never picked,
 * captured, or copied. `shadow` is its shadow root, which holds `container`.
 */
export function createPageLayer({
  transport,
  channel,
  host,
  shadow,
  container,
  pageHost = {},
  trustedEventsOnly = false,
}: {
  transport: PageTransport;
  channel: string;
  host: HTMLElement;
  shadow: ShadowRoot;
  container: HTMLElement;
  pageHost?: PageHost;
  /** Pointer events the page's own scripts make up don't pick elements, as where Critiqs runs inside a page it doesn't trust. */
  trustedEventsOnly?: boolean;
}): PageLayer {
  let current = pageHost;
  /** Names this page layer for the panel; a new document gets a new one. */
  const documentId = typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
  /**
   * The view when the pins were hidden for a screenshot from outside the page,
   * how many times the page had scrolled or resized, and where the element
   * being commented on was.
   */
  let shot: { view: ViewShot; moves: number; target: string | null } | null = null;
  /** Counts every scroll anywhere in the page and every resize, as they happen. */
  let moves = 0;
  const noteMove = () => void moves++;
  let display = NO_DISPLAY;
  let concealed = false;
  let version = 0;
  let destroyed = false;
  /** Where each watched thread's target is, with the elements kept here. */
  let located = new Map<string, LocateResult | null>();
  /** Unambiguously visible trigger elements for currently hidden watched threads. */
  let triggerElements = new Map<string, { element: Element; trigger: AnchorTrigger }>();
  let state: PageState;

  // Passively track the last 3 non-Critiqs interactions on the current page path
  // so picking inside an ephemeral surface can attribute its trigger control.
  const MAX_RECENT_CLICKS = 3;
  const MOUNT_WINDOW_MS = 1000;
  const MAX_MOUNTED_PER_CLICK = 24;
  interface TrackedClick {
    element: WeakRef<Element>;
    target: Target;
    at: number;
    mounted: WeakRef<Element>[];
  }
  let recentClicks: TrackedClick[] = [];
  let trackedPathname = window.location.pathname;
  /** Lets Critiqs's own synchronous trigger-open click pass through Comment mode's Picker click blocker. */
  const allowedTriggerClickRef = { current: null as Element | null };
  const recordInteraction = (event: Event) => {
    if (destroyed || display.picking !== null || allowedTriggerClickRef.current !== null) return;
    if (madeUp(event, trustedEventsOnly)) return;
    if (event.composedPath().includes(host)) return;
    if (event instanceof PointerEvent && event.button !== 0) return;
    const raw = event.target instanceof Element ? event.target : null;
    if (raw === null || raw === document.documentElement || raw === document.body) return;
    const triggerEl =
      raw.closest('button, summary, [role="button"], [role="tab"], [role="menuitem"], [aria-controls], [aria-expanded], [aria-haspopup], [popovertarget], a[href]') ??
      raw;
    if (!triggerEl.isConnected || triggerEl === host || host.contains(triggerEl)) return;
    const now = Date.now();
    const last = recentClicks[recentClicks.length - 1];
    // Deduplicate pointerdown + click on the same control so mounted nodes stay attached.
    if (last !== undefined && last.element.deref() === triggerEl && now - last.at < 500) {
      last.at = now;
      return;
    }
    const target = describeExactTarget(triggerEl, document.body);
    recentClicks.push({ element: new WeakRef(triggerEl), target, at: now, mounted: [] });
    if (recentClicks.length > MAX_RECENT_CLICKS) recentClicks.shift();
  };
  const liveRecentClicks = (): RecentClickRecord[] =>
    recentClicks.flatMap((entry) => {
      const element = entry.element.deref();
      if (element === undefined || !element.isConnected) return [];
      const mounted = entry.mounted.flatMap((weak) => {
        const node = weak.deref();
        return node !== undefined && node.isConnected ? [node] : [];
      });
      return [{ element, target: entry.target, at: entry.at, mounted }];
    });
  const noteMutationsForRecentClick = (mutations: MutationRecord[]) => {
    if (display.picking !== null || recentClicks.length === 0) return;
    const last = recentClicks[recentClicks.length - 1]!;
    if (Date.now() - last.at > MOUNT_WINDOW_MS || last.mounted.length >= MAX_MOUNTED_PER_CLICK) return;
    const seen = new Set(last.mounted.map((weak) => weak.deref()).filter((node): node is Element => node !== undefined));
    const addNode = (node: Element) => {
      if (last.mounted.length >= MAX_MOUNTED_PER_CLICK) return;
      if (node === host || host.contains(node) || node === document.body || node === document.documentElement) return;
      if (seen.has(node)) return;
      seen.add(node);
      last.mounted.push(new WeakRef(node));
    };
    for (const mutation of mutations) {
      if (mutation.type === "childList") {
        for (const added of mutation.addedNodes) {
          if (added instanceof Element) addNode(added);
        }
      } else if (
        mutation.type === "attributes" &&
        mutation.target instanceof Element &&
        (mutation.attributeName === "hidden" ||
          mutation.attributeName === "style" ||
          mutation.attributeName === "class" ||
          mutation.attributeName === "open" ||
          mutation.attributeName === "data-state" ||
          mutation.attributeName === "aria-hidden") &&
        isShown(mutation.target)
      ) {
        addNode(mutation.target);
      }
    }
  };

  // Elements become handles the panel can hold; a handle never keeps its element alive.
  let nextRef = 0;
  const refs = new WeakMap<Element, ElementRef>();
  const elements = new Map<ElementRef, WeakRef<Element>>();
  const refOf = (element: Element): ElementRef => {
    let ref = refs.get(element);
    if (ref === undefined) {
      ref = `e${++nextRef}` as ElementRef;
      refs.set(element, ref);
      elements.set(ref, new WeakRef(element));
    }
    return ref;
  };
  const elementOf = (ref: ElementRef | null): Element | null => {
    if (ref === null) return null;
    const element = elements.get(ref)?.deref() ?? null;
    if (element === null) elements.delete(ref);
    return element;
  };
  const occurrenceOf = (element: Element): Occurrence => ({ ref: refOf(element), recordKey: recordKeyOf(element) });
  /** Where the element being commented on is drawn, or null when there is none. */
  const targetPlace = (): string | null => {
    const element = elementOf(display.picked);
    if (element === null) return null;
    const { x, y, width, height } = element.getBoundingClientRect();
    return JSON.stringify([x, y, width, height].map((value) => Math.round(value)));
  };
  const prune = () => {
    if (elements.size < 1000) return;
    for (const [ref, weak] of elements) if (weak.deref() === undefined) elements.delete(ref);
  };

  const context = (): PageContext => cleanContext(readContext(current.getContext));

  /** Locates every watched thread and remembers the page as the panel will see it. */
  const measure = (): { stateChanged: boolean; targetsChanged: boolean } => {
    const now = context();
    const purposeIndex = document.body === null ? undefined : buildPurposeIndex(document.body);
    const shownCache = new Map<Element, boolean>();
    const isShownCached = (element: Element): boolean => {
      let visible = shownCache.get(element);
      if (visible === undefined) {
        visible = isShown(element);
        shownCache.set(element, visible);
      }
      return visible;
    };
    const nextLocated = new Map(
      display.watch.map(({ threadId, location }) => [
        threadId,
        sameScreen(location.screen, now.screen) ? locateShown(location, purposeIndex, isShownCached) : null,
      ]),
    );
    const nextTriggerElements = new Map<string, { element: Element; trigger: AnchorTrigger }>();
    const nextTriggers: Record<string, boolean> = {};
    for (const { threadId, location, trigger } of display.watch) {
      if (trigger === undefined || !sameScreen(location.screen, now.screen)) continue;
      if (nextLocated.get(threadId)?.status !== "not-found") continue;
      const foundTrigger = locateTarget(trigger.target, "shared", document.body, isShownCached, purposeIndex);
      if (foundTrigger.status === "found" && foundTrigger.elements.length === 1) {
        const triggerEl = foundTrigger.elements[0]!;
        if (isAllowedManualTrigger(triggerEl)) {
          nextTriggerElements.set(threadId, { element: triggerEl, trigger });
          nextTriggers[threadId] = true;
        }
      }
    }
    prune();
    const shown: Record<string, Located | null> = {};
    for (const [threadId, result] of nextLocated) shown[threadId] = result === null ? null : toLocated(result);

    const targetsChanged =
      !sameLocatedElements(located, nextLocated) || !sameTriggerElements(triggerElements, nextTriggerElements);
    located = nextLocated;
    triggerElements = nextTriggerElements;

    const url = window.location.href;
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const restores = current.restoreContext !== undefined;
    const triggers = Object.keys(nextTriggers).length === 0 ? undefined : nextTriggers;

    const contextChanged = state === undefined || !samePageContext(state.context, now);
    const locatedChanged = state === undefined || !sameLocatedRecord(state.located, shown);
    const triggersChanged = state === undefined || !sameTriggersRecord(state.triggers, triggers);
    const viewportChanged = state === undefined || state.viewport.width !== viewport.width || state.viewport.height !== viewport.height;
    const stateChanged =
      state === undefined ||
      state.url !== url ||
      state.restores !== restores ||
      viewportChanged ||
      contextChanged ||
      locatedChanged ||
      triggersChanged;

    if (stateChanged) {
      const nextTriggersRecord = triggersChanged ? triggers : state.triggers;
      state = {
        document: documentId,
        version: ++version,
        url,
        context: contextChanged ? now : state.context,
        viewport: viewportChanged ? viewport : state.viewport,
        restores,
        located: locatedChanged ? shown : state.located,
        ...(nextTriggersRecord === undefined ? {} : { triggers: nextTriggersRecord }),
      };
    }
    return { stateChanged, targetsChanged };
  };
  const toLocated = (result: LocateResult): Located =>
    result.status === "found" ? { status: "found", occurrences: result.elements.map(occurrenceOf) } : result;

  // ---------------------------------------------------------------------------
  // Drawing

  const root: Root = createRoot(container);
  // Its own React root: Critiqs's shadow root reaches it here, not through the panel's tree.
  const inRoot = { shadow, trustedEventsOnly };
  const draw = () => {
    if (destroyed) return;
    const pins: PinTarget[] = display.pins.flatMap((pin) => {
      const result = located.get(pin.threadId);
      if (result?.status === "found") return [{ ...pin, elements: result.elements }];
      const hint = triggerElements.get(pin.threadId);
      if (hint !== undefined) {
        return [
          {
            ...pin,
            elements: [hint.element],
            hint: true,
            triggerSurface: hint.trigger.surface,
            triggerLabel: triggerLabelOf(hint.trigger),
          },
        ];
      }
      return [];
    });
    root.render(
      <CritiqsRootContext.Provider value={inRoot}>
      <Overlay
        host={host}
        display={display}
        concealed={concealed}
        pins={pins}
        selectedElement={elementOf(display.selected?.ref ?? null)}
        picked={elementOf(display.picked)}
        allowedClickRef={allowedTriggerClickRef}
        onPin={(threadId, element, hint) =>
          endpoint.emit("pin", { threadId, occurrence: occurrenceOf(element), ...(hint ? { hint: true } : {}) })
        }
        onPick={(picked) => {
          const trigger = findAnchorTrigger(picked.element, liveRecentClicks(), document.body, isShown);
          endpoint.emit("picked", {
            occurrence: occurrenceOf(picked.element),
            target: picked.target,
            context: context(),
            ...(trigger === null ? {} : { trigger }),
          });
        }}
        onOutsideClick={() => endpoint.emit("outsideClick", {})}
      />
      </CritiqsRootContext.Provider>,
    );
  };

  /** The page changed: tell the panel and move what's drawn with it. */
  const changed = (forceDraw = false) => {
    if (destroyed) return;
    const { stateChanged, targetsChanged } = measure();
    if (stateChanged) endpoint.emit("state", state);
    if (forceDraw || stateChanged || targetsChanged) draw();
  };

  // ---------------------------------------------------------------------------
  // Requests

  const handlers: PageHandlers = {
    connect: () => ({ protocol: PAGE_PROTOCOL, state }),
    display(next) {
      display = next;
      changed(true);
      return state;
    },
    reveal: ({ threadId, location, chosen, trigger, openTrigger }, signal) =>
      reveal(threadId, location, chosen, signal, trigger, openTrigger === true),
    showPage: async ({ threadId, screen, viewState, recordKey }, signal) => {
      const { restoreContext } = current;
      if (restoreContext === undefined) return { shown: false };
      const shown = await restoreContext({ threadId, screen, viewState, recordKey, scope: recordKey === null ? "shared" : "record", signal });
      if (shown === false) return { shown: false };
      const deadline = Date.now() + RESTORE_TIMEOUT_MS;
      for (;;) {
        const now = context();
        const shownRecord = recordKey === null || pageRecordKey(document.body) === recordKey;
        if (sameScreen(now.screen, screen) && sameViewState(viewState, now.viewState, { restored: true }) && shownRecord) return { shown: true };
        if (signal.aborted || Date.now() > deadline) return { shown: false };
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    },
    measure({ ref }) {
      const element = elementOf(ref);
      const box = element?.isConnected ? element.getBoundingClientRect() : null;
      const marker: Rect | null = box === null ? null : { x: box.x + window.scrollX, y: box.y + window.scrollY, width: box.width, height: box.height };
      const contentWidth = Math.max(1, window.innerWidth - activeViewportPushWidth());
      return {
        context: context(),
        url: window.location.href,
        viewport: { width: contentWidth, height: window.innerHeight },
        marker,
        userAgent: navigator.userAgent,
      };
    },
    async capture({ marker, image }) {
      // A screenshot from outside the page is used only when the page has
      // nothing masked, then or now: it would show masked content, and what
      // overflows it, wherever it was at that instant. And only when the page
      // didn't scroll or resize and the element commented on didn't move since
      // the pins were hidden, so the marker is where the target was. Changes
      // elsewhere on the page, such as an animation, don't matter. Otherwise
      // the page's own capture, which leaves masked content out.
      const before = shot;
      shot = null;
      const still = before !== null && before.moves === moves && !hasMasks(document) && sameShot(before.view, viewShot()) && before.target === targetPlace();
      if (image === null || !still) return await captureView(host, marker);
      return await markSuppliedCapture(image, { marker, ...before.view });
    },
    async conceal({ concealed: next }) {
      concealed = next;
      draw();
      if (!next) return null;
      // The view as the screenshot is about to be taken, once the hidden pins are painted.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      shot = hasMasks(document) ? null : { view: viewShot(), moves, target: targetPlace() };
      return null;
    },
    async copyPage() {
      const now = context();
      const url = window.location.href;
      const recordKey = pageRecordKey(document.body);
      const page = await freezePage();
      return { ...page, url, context: now, recordKey };
    },
    removeLink() {
      // From the address as it is now, so another change to it, such as a checkout return being removed, stays.
      const next = removeLink(window.location.href);
      if (next !== window.location.href) window.history.replaceState(window.history.state, "", next);
      return null;
    },
  };

  /**
   * Shows a thread's target where it was left: its saved screen and view
   * state, then the target itself. A matching element in another view doesn't
   * count, so the host restores the view unless it is already shown.
   */
  async function reveal(
    _threadId: string,
    location: TargetLocation,
    chosen: Occurrence | null,
    signal: AbortSignal,
    trigger?: AnchorTrigger,
    openTrigger = false,
  ): Promise<RevealResult> {
    const inSavedView = ({ restored = false }: { restored?: boolean } = {}) => {
      const now = context();
      return sameScreen(now.screen, location.screen) && sameViewState(location.viewState, now.viewState, { restored });
    };
    const inRestoredView = () => inSavedView({ restored: true });
    const fail = (reason: string, keepOccurrence: boolean, triggerHighlighted?: boolean): RevealResult => ({
      status: "failed",
      reason,
      keepOccurrence,
      ...(triggerHighlighted === true ? { triggerHighlighted: true } : {}),
    });
    const aborted = (): RevealResult => fail("The reviewer moved on.", true);
    const locateUniqueTrigger = (): Element | null => {
      if (trigger === undefined) return null;
      const found = locateTarget(trigger.target, "shared", document.body, isShown);
      return found.status === "found" && found.elements.length === 1 ? found.elements[0]! : null;
    };
    const highlightTrigger = (triggerEl: Element): RevealResult => {
      triggerEl.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
      const surface = trigger?.surface ?? "popover";
      const label = trigger === undefined ? null : triggerLabelOf(trigger);
      const reason =
        label === null
          ? `Open this ${surface} to see the element on the page.`
          : `Click “${label}” to open this ${surface}, or use Open ${label} below.`;
      return fail(reason, false, true);
    };
    const clickTriggerAndWait = async (triggerEl: Element): Promise<LocateResult> => {
      if (triggerEl instanceof HTMLElement) {
        allowedTriggerClickRef.current = triggerEl;
        try {
          // Radix DropdownMenu/Select/Tabs open on pointerdown/mousedown; plain buttons and popovertarget open on click.
          if (typeof PointerEvent === "function") {
            triggerEl.dispatchEvent(
              new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerType: "mouse", isPrimary: true }),
            );
          }
          triggerEl.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
          if (!isTriggerCurrentlyOpen(triggerEl) && locateShown(location).status !== "found") {
            triggerEl.click();
          }
        } finally {
          allowedTriggerClickRef.current = null;
        }
      }
      return await waitForTarget(location.target, location.scope, document.body, {
        timeoutMs: RESTORE_TIMEOUT_MS,
        signal,
        isCandidate: isShown,
        ready: inRestoredView,
      });
    };

    let result: LocateResult = inSavedView() ? locateShown(location) : { status: "not-found" };
    if (result.status === "not-found" && inSavedView() && trigger !== undefined) {
      const triggerEl = locateUniqueTrigger();
      if (triggerEl !== null && isAllowedManualTrigger(triggerEl)) {
        const shouldClick = openTrigger || (trigger.safeAutoOpen && isSafeAutoOpenTrigger(triggerEl));
        if (shouldClick) {
          result = await clickTriggerAndWait(triggerEl);
          if (signal.aborted) return aborted();
          if (result.status !== "found" && current.restoreContext === undefined) {
            return highlightTrigger(triggerEl);
          }
        } else if (current.restoreContext === undefined) {
          return highlightTrigger(triggerEl);
        }
      }
    }

    if (result.status !== "found") {
      const { restoreContext } = current;
      if (restoreContext === undefined) return fail(notRestoredReason(location, context()), true);
      try {
        const shown = await restoreContext({
          threadId: _threadId,
          screen: location.screen,
          viewState: location.viewState,
          recordKey: location.target.recordKey,
          scope: location.scope,
          signal,
        });
        if (signal.aborted) return aborted();
        if (shown === false) return fail("The prototype couldn't show this view right now.", true);
      } catch (error) {
        if (signal.aborted) return aborted();
        return fail(`The prototype couldn't show this view${error instanceof Error ? `: ${error.message}` : "."}`, true);
      }
      // Wait for the app to report the saved view and for its content to render.
      result = await waitForTarget(location.target, location.scope, document.body, {
        timeoutMs: RESTORE_TIMEOUT_MS,
        signal,
        isCandidate: isShown,
        ready: inRestoredView,
      });
      if (signal.aborted) return aborted();
      if (!inRestoredView()) return fail(wrongViewReason(location, context()), false);
      if (result.status === "not-found" && trigger !== undefined) {
        const triggerEl = locateUniqueTrigger();
        if (triggerEl !== null && isAllowedManualTrigger(triggerEl)) {
          const shouldClick = openTrigger || (trigger.safeAutoOpen && isSafeAutoOpenTrigger(triggerEl));
          if (shouldClick) {
            result = await clickTriggerAndWait(triggerEl);
            if (signal.aborted) return aborted();
            if (result.status !== "found") return highlightTrigger(triggerEl);
          } else {
            return highlightTrigger(triggerEl);
          }
        }
      }
    }

    if (result.status === "found") {
      // Keep the occurrence the reviewer chose, such as a clicked pin, while it still matches.
      const chosenElement = chosen === null ? null : { element: elementOf(chosen.ref), recordKey: chosen.recordKey };
      const getCurrent = () => {
        const now = locateShown(location);
        return now.status === "found" ? (follow(chosenElement, now.elements) ?? now.elements[0]!) : null;
      };
      const element = await waitForViewMotion(getCurrent, signal, RESTORE_TIMEOUT_MS);
      if (signal.aborted) return aborted();
      if (element === null || !inRestoredView() || getCurrent() !== element) {
        return fail("The prototype is still changing its view. Try showing this comment again once it has settled.", false);
      }
      element.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
      const { x, y, width, height } = element.getBoundingClientRect();
      return { status: "shown", occurrence: occurrenceOf(element), rect: { x, y, width, height } };
    }
    return fail(
      {
        "not-found": "The element couldn't be found after restoring the view. It may have changed or been removed.",
        "wrong-record": `This comment is about record ${location.target.recordKey}, which isn't shown.`,
        ambiguous: "Several elements match, so Critiqs won't guess which one.",
      }[result.status],
      false,
    );
  }

  const endpoint: PageLayerEndpoint = pageLayerEndpoint(transport, { channel, handlers, document: documentId });
  // A panel that went away, such as a closed side panel, leaves nothing behind
  // on the page: no pins, and no Comment mode keeping clicks from the page.
  const stopClosing = transport.onClose(() => {
    display = NO_DISPLAY;
    concealed = false;
    shot = null;
    draw();
  });
  measure();
  draw();

  // ---------------------------------------------------------------------------
  // Watching the page: elements added or removed, attributes, the URL, and
  // resizing, combined per frame. Critiqs's own shadow roots aren't observed.

  let frame = 0;
  const bump = () => {
    if (frame !== 0 || destroyed) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      changed();
    });
  };
  const observer = new MutationObserver((mutations) => {
    noteMutationsForRecentClick(mutations);
    bump();
  });
  // The whole document, not today's <body>: client routers such as Astro's replace the body on navigation.
  observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
  /**
   * A new address is reported at once, not in the next frame, so the panel
   * sees even a moment on another page, as a thumbnail's capture must; then
   * again once the app has drawn it, so its context follows.
   */
  const addressChanged = () => {
    if (destroyed) return;
    if (window.location.pathname !== trackedPathname) {
      trackedPathname = window.location.pathname;
      recentClicks = [];
    }
    if (window.location.href !== state.url) changed();
    bump();
  };
  // Passively capture recent non-Critiqs clicks/pointerdowns on this page so
  // picking inside an ephemeral surface can attribute the trigger that opened it.
  window.addEventListener("pointerdown", recordInteraction, true);
  window.addEventListener("click", recordInteraction, true);
  // pushState and replaceState fire no event of their own. The Navigation API reports them as they happen, and
  // reaches the extension's content script, whose world shares no `history` methods with the page's scripts. Where
  // a browser lacks it, they are noticed by checking.
  const navigation = navigationApi();
  try {
    navigation?.addEventListener("currententrychange", addressChanged);
  } catch {
    // Something the page put there, after all: checking still notices its changes.
  }
  window.addEventListener("popstate", addressChanged);
  window.addEventListener("hashchange", addressChanged);
  window.addEventListener("resize", bump);
  // Scrolling moves masked content without changing the page; scroll events from any element reach here while capturing.
  window.addEventListener("scroll", noteMove, true);
  window.addEventListener("resize", noteMove);
  const poll = setInterval(() => {
    if (window.location.href !== state.url) addressChanged();
  }, 500);

  endpoint.emit("ready", { protocol: PAGE_PROTOCOL });

  return {
    setHost(next) {
      current = next;
      changed();
    },
    state: () => state,
    element: (ref) => elementOf(ref),
    occurrence: (element) => occurrenceOf(element),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      stopClosing();
      endpoint.close();
      clearInterval(poll);
      cancelAnimationFrame(frame);
      observer.disconnect();
      try {
        navigation?.removeEventListener("currententrychange", addressChanged);
      } catch {
        // As above.
      }
      window.removeEventListener("popstate", addressChanged);
      window.removeEventListener("hashchange", addressChanged);
      window.removeEventListener("resize", bump);
      window.removeEventListener("scroll", noteMove, true);
      window.removeEventListener("resize", noteMove);
      window.removeEventListener("pointerdown", recordInteraction, true);
      window.removeEventListener("click", recordInteraction, true);
      // Right after the panel's own change finishes: a root can't be unmounted
      // while another is rendering, and Comment mode's listeners on the page
      // must be gone before anything else happens there.
      queueMicrotask(() => root.unmount());
    },
  };
}

/** The view's scroll and size. */
interface ViewShot {
  scroll: { x: number; y: number };
  viewport: { width: number; height: number };
}

function viewShot(): ViewShot {
  return {
    scroll: { x: window.scrollX, y: window.scrollY },
    viewport: { width: window.innerWidth, height: window.innerHeight },
  };
}

function sameShot(a: ViewShot, b: ViewShot): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The host's context as the protocol carries it: view state values a host may
 * report by mistake, such as NaN, become null rather than a message the panel
 * would refuse.
 */
function cleanContext(context: PageContext): PageContext {
  // Built from entries, so every key the host reports is kept as its own, `__proto__` included.
  const viewState: ViewState = Object.fromEntries(
    Object.entries(context.viewState ?? {}).map(([key, value]) => [
      key,
      value === null || typeof value === "string" || typeof value === "boolean" ? value : typeof value === "number" && Number.isFinite(value) ? value : null,
    ]),
  );
  return {
    screen: String(context.screen),
    viewState,
    persona: typeof context.persona === "string" ? context.persona : null,
  };
}

/**
 * Compares live DOM element lists per watched thread so `draw()` always runs
 * when a host re-render replaces an anchor node.
 */
function sameLocatedElements(
  a: ReadonlyMap<string, LocateResult | null>,
  b: ReadonlyMap<string, LocateResult | null>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [threadId, resA] of a) {
    if (!b.has(threadId)) return false;
    const resB = b.get(threadId) ?? null;
    if (resA === resB) continue;
    if (resA === null || resB === null || resA.status !== resB.status) return false;
    if (resA.status === "found" && resB.status === "found") {
      if (
        resA.elements.length !== resB.elements.length ||
        !resA.elements.every((element, index) => element === resB.elements[index])
      ) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Compares live trigger DOM nodes and hint metadata per watched thread.
 * `PageState.triggers` only tracks booleans, so equal emitted state does not
 * guarantee the trigger element reference is unchanged.
 */
function sameTriggerElements(
  a: ReadonlyMap<string, { element: Element; trigger: AnchorTrigger }>,
  b: ReadonlyMap<string, { element: Element; trigger: AnchorTrigger }>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [threadId, entryA] of a) {
    const entryB = b.get(threadId);
    if (entryB === undefined) return false;
    if (entryA.element !== entryB.element) return false;
    if (entryA.trigger.surface !== entryB.trigger.surface || triggerLabelOf(entryA.trigger) !== triggerLabelOf(entryB.trigger)) {
      return false;
    }
  }
  return true;
}

/**
 * The occurrence to stay with after the prototype re-renders: the chosen
 * element while it still matches, else the match on the same record.
 */
function follow(chosen: { element: Element | null; recordKey: string | null } | null, elements: Element[]): Element | null {
  if (chosen === null) return elements[0] ?? null;
  if (chosen.element !== null && elements.includes(chosen.element)) return chosen.element;
  return elements.find((element) => recordKeyOf(element) === chosen.recordKey) ?? null;
}

/** What the page layer draws over the page. */
function Overlay({
  host,
  display,
  concealed,
  pins,
  selectedElement,
  picked,
  allowedClickRef,
  onPin,
  onPick,
  onOutsideClick,
}: {
  host: HTMLElement;
  display: PageDisplay;
  concealed: boolean;
  pins: PinTarget[];
  selectedElement: Element | null;
  picked: Element | null;
  allowedClickRef: { current: Element | null };
  onPin: (threadId: string, element: Element, hint: boolean) => void;
  onPick: (picked: PickedTarget) => void;
  onOutsideClick: () => void;
}) {
  const highlight = useStableHighlight(display.highlight);
  const width = display.exposedRight;
  const hidden = display.hidden || concealed;
  return (
    <div className="layer page-layer" aria-hidden={hidden || undefined} style={hidden ? { visibility: "hidden" } : undefined}>
      <Pins
        targets={pins}
        hidden={hidden}
        selectedThreadId={display.selected?.threadId ?? null}
        selectedElement={selectedElement}
        exposedRight={width ?? window.innerWidth}
        onSelect={onPin}
      />
      {highlight !== null && <Highlight key={highlight.id} location={highlight.location} hidden={hidden} onDone={highlight.done} />}
      {display.picking !== null && (
        <Picker
          host={host}
          exposedRight={width ?? undefined}
          hint={display.picking.hint}
          paused={display.picking.paused}
          allowedClickRef={allowedClickRef}
          onPick={onPick}
          onOutsideClick={onOutsideClick}
        />
      )}
      {picked !== null && <PickedBox element={picked} />}
    </div>
  );
}

/** The outline around the element a new comment is about, when the panel isn't drawn over the page to show it. */
function PickedBox({ element }: { element: Element }) {
  const rect = useElementRect(element);
  if (rect === null) return null;
  return <div className="target-box passive" style={{ left: rect.x - 2, top: rect.y - 2, width: rect.width + 4, height: rect.height + 4 }} />;
}

/**
 * The highlight to draw, kept as the same object while its `id` stays the
 * same, so a new display with the same highlight doesn't restart it, and
 * dropped once it has finished.
 */
function useStableHighlight(highlight: PageDisplay["highlight"]): { id: number; location: TargetLocation; done: () => void } | null {
  const [kept, setKept] = useState<{ id: number; location: TargetLocation } | null>(null);
  const [finished, setFinished] = useState<number | null>(null);
  if (highlight === null && kept !== null) setKept(null);
  if (highlight !== null && kept?.id !== highlight.id) setKept(highlight);
  const id = kept?.id ?? null;
  const done = useCallback(() => setFinished(id), [id]);
  if (kept === null || finished === kept.id) return null;
  return { id: kept.id, location: kept.location, done };
}

/**
 * The browser's Navigation API, or null. `window.navigation` can also be the page's own: a global of its app, or,
 * where the browser has no such API, an element named `navigation` or a list of them. Only the browser's own (a
 * `Navigation`, where the browser defines one, or else one that has a current entry and takes listeners) is used.
 */
function navigationApi(): EventTarget | null {
  try {
    const candidate = (window as { navigation?: unknown }).navigation;
    if (typeof candidate !== "object" || candidate === null) return null;
    const Navigation = (globalThis as { Navigation?: unknown }).Navigation;
    if (typeof Navigation === "function") return candidate instanceof Navigation ? (candidate as EventTarget) : null;
    const target = candidate as Partial<EventTarget>;
    return "currentEntry" in candidate && typeof target.addEventListener === "function" && typeof target.removeEventListener === "function"
      ? (candidate as unknown as EventTarget)
      : null;
  } catch {
    return null;
  }
}

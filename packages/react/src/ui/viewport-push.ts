import { useEffect, useLayoutEffect, useRef, useState } from "react";

/** Minimum viewport width (px) to push the host page beside the sidebar. */
export const PUSH_MIN_VIEWPORT_WIDTH = 1024;
/** Minimum host content width (px) left beside the sidebar; below this, fall back to overlay. */
export const PUSH_MIN_HOST_WIDTH = 640;
/** Shared slide duration (ms) for both the page push (`<html>`) and the sidebar panel. */
export const SIDEBAR_MOTION_MS = 180;
/** Shared easing curve so the host edge and sidebar edge move in lockstep. */
export const SIDEBAR_MOTION_EASING = "ease-out";
/** CSS custom property exposed on `<html>` (`<width>px` when pushing, `0px` otherwise). */
export const SIDEBAR_WIDTH_VAR = "--critiqs-sidebar-width";
/** Attribute set on `<html>` while viewport push is active. */
export const SIDEBAR_OPEN_ATTR = "data-critiqs-sidebar-open";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

interface SavedStyle {
  value: string;
  priority: string;
}

interface ManagedSnapshot {
  sidebarWidthVar: SavedStyle;
  hadOpenAttr: boolean;
  openAttrValue: string | null;
}

interface PushSnapshot {
  paddingRight: SavedStyle;
  boxSizing: SavedStyle;
  transition: SavedStyle;
  basePaddingRightPx: number;
  inlinePaddingExpr: string | null;
  baseTransition: string;
}

/** Live pushed sidebar width in pixels (`0` when not pushing). Read by capture and page-layer measurement. */
let currentPushWidth = 0;

/**
 * Whether the current viewport and sidebar width allow pushing the host page
 * without squishing it below `PUSH_MIN_HOST_WIDTH`.
 */
export function shouldPushViewport(windowWidth: number, sidebarWidth: number): boolean {
  return windowWidth >= PUSH_MIN_VIEWPORT_WIDTH && windowWidth - sidebarWidth >= PUSH_MIN_HOST_WIDTH;
}

/**
 * The horizontal space (px) currently reserved on `<html>` by Critiqs's desktop
 * viewport push, or `0` when the sidebar is closed, overlaying, or inactive.
 */
export function activeViewportPushWidth(): number {
  if (currentPushWidth > 0) return currentPushWidth;
  if (typeof document === "undefined") return 0;
  const root = document.documentElement;
  if (root === null || !root.hasAttribute(SIDEBAR_OPEN_ATTR)) return 0;
  return parsePx(root.style.getPropertyValue(SIDEBAR_WIDTH_VAR));
}

/** Whether the user prefers reduced motion right now. */
export function prefersReducedMotion(): boolean {
  try {
    return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(REDUCED_MOTION_QUERY).matches;
  } catch {
    return false;
  }
}

/** Tracks `(prefers-reduced-motion: reduce)` reactively. */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(prefersReducedMotion);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    let query: MediaQueryList;
    try {
      query = window.matchMedia(REDUCED_MOTION_QUERY);
    } catch {
      return;
    }
    const update = () => setReduced(query.matches);
    update();
    if (typeof query.addEventListener === "function") {
      query.addEventListener("change", update);
      return () => query.removeEventListener("change", update);
    }
    if (typeof query.addListener === "function") {
      query.addListener(update);
      return () => query.removeListener(update);
    }
  }, []);
  return reduced;
}

export interface ViewportPushOptions {
  /**
   * True only for an active in-page mount (`page.overPage && reviewPanel === null`
   * and not unavailable). Excluded surfaces leave `<html>` untouched.
   */
  managed: boolean;
  /** True when the sidebar is open, in push mode, not hidden/mockup, and above desktop thresholds. */
  active: boolean;
  /** Current sidebar width in pixels. */
  width: number;
  /** True while the user is actively dragging `SidebarResizer` (disables transition for 1:1 tracking). */
  dragging: boolean;
  /** True when teardown must happen immediately without animating (e.g. hidden or Mockup mode). */
  immediate: boolean;
}

/**
 * Coordinates pushing `document.documentElement` (`<html>`) beside the open
 * Critiqs sidebar on wide viewports, exposing `--critiqs-sidebar-width` and
 * `data-critiqs-sidebar-open`, animating open/close cleanly, and restoring any
 * pre-existing inline `<html>` styles on close or teardown.
 */
export function useViewportPush({ managed, active, width, dragging, immediate }: ViewportPushOptions): void {
  const reducedMotion = usePrefersReducedMotion();
  const managedSnapshot = useRef<ManagedSnapshot | null>(null);
  const pushSnapshot = useRef<PushSnapshot | null>(null);
  const cancelCloseWatch = useRef<(() => void) | null>(null);
  const closingAnimations = useRef<readonly Animation[]>([]);
  const wasImmediate = useRef(true);

  const stopCloseWatch = () => {
    cancelCloseWatch.current?.();
    cancelCloseWatch.current = null;
    closingAnimations.current = [];
  };

  const restorePushStyles = (root: HTMLElement) => {
    const tracked = closingAnimations.current;
    stopCloseWatch();
    const saved = pushSnapshot.current;
    if (saved === null) return;
    cancelRunningTransitions(new Set<Animation>([...tracked, ...runningTransitions(root, "padding-right")]));
    restoreInline(root.style, "padding-right", saved.paddingRight);
    restoreInline(root.style, "box-sizing", saved.boxSizing);
    restoreInline(root.style, "transition", saved.transition);
    pushSnapshot.current = null;
  };

  const restoreManagedAttrs = (root: HTMLElement) => {
    const saved = managedSnapshot.current;
    if (saved === null) return;
    restoreInline(root.style, SIDEBAR_WIDTH_VAR, saved.sidebarWidthVar);
    if (saved.hadOpenAttr) root.setAttribute(SIDEBAR_OPEN_ATTR, saved.openAttrValue ?? "");
    else root.removeAttribute(SIDEBAR_OPEN_ATTR);
    managedSnapshot.current = null;
  };

  useLayoutEffect(() => {
    const root = document.documentElement;
    if (root === null) return;

    if (!managed) {
      wasImmediate.current = true;
      currentPushWidth = 0;
      restorePushStyles(root);
      restoreManagedAttrs(root);
      return;
    }

    if (managedSnapshot.current === null) {
      managedSnapshot.current = {
        sidebarWidthVar: readInline(root.style, SIDEBAR_WIDTH_VAR),
        hadOpenAttr: root.hasAttribute(SIDEBAR_OPEN_ATTR),
        openAttrValue: root.getAttribute(SIDEBAR_OPEN_ATTR),
      };
    }

    if (active) {
      stopCloseWatch();
      const rounded = Math.max(0, Math.round(width));
      currentPushWidth = rounded;

      if (pushSnapshot.current === null) {
        const paddingRight = readInline(root.style, "padding-right");
        const boxSizing = readInline(root.style, "box-sizing");
        const transition = readInline(root.style, "transition");
        const computed = getComputedStyle(root);
        const inlineExpr = isPlainPx(paddingRight.value) ? null : paddingRight.value.trim();
        const basePaddingRightPx = paddingRight.value !== "" && inlineExpr === null ? parsePx(paddingRight.value) : parsePx(computed.paddingRight);
        const baseTransition = readBaseTransition(transition.value, computed);
        pushSnapshot.current = { paddingRight, boxSizing, transition, basePaddingRightPx, inlinePaddingExpr: inlineExpr, baseTransition };
      }

      const saved = pushSnapshot.current;
      const snapWithoutMotion = wasImmediate.current;
      wasImmediate.current = immediate;
      root.style.setProperty("box-sizing", "border-box", saved.boxSizing.priority);
      const pushedPadding = saved.inlinePaddingExpr !== null ? `calc(${saved.inlinePaddingExpr} + ${rounded}px)` : `${saved.basePaddingRightPx + rounded}px`;
      if (snapWithoutMotion && !dragging && !reducedMotion) {
        // Initial mount or returning from hidden/Mockup while the sidebar is already visible:
        // apply padding without sliding so the page matches the instant sidebar, then arm the transition.
        applyPushTransition(root, saved, { animate: false, dragging: true });
        root.style.setProperty("padding-right", pushedPadding, saved.paddingRight.priority);
        root.getBoundingClientRect();
        applyPushTransition(root, saved, { animate: true, dragging: false });
      } else {
        applyPushTransition(root, saved, { animate: !dragging && !reducedMotion, dragging });
        root.style.setProperty("padding-right", pushedPadding, saved.paddingRight.priority);
      }
      root.style.setProperty(SIDEBAR_WIDTH_VAR, `${rounded}px`);
      root.setAttribute(SIDEBAR_OPEN_ATTR, "");
      return;
    }

    wasImmediate.current = immediate;
    currentPushWidth = 0;
    root.style.setProperty(SIDEBAR_WIDTH_VAR, "0px");
    root.removeAttribute(SIDEBAR_OPEN_ATTR);

    const saved = pushSnapshot.current;
    if (saved === null) return;

    if (immediate || dragging || reducedMotion) {
      restorePushStyles(root);
      return;
    }

    // Animated close: keep transition and border-box while `padding-right` slides back to base,
    // then restore original inline `box-sizing` and `transition` once the CSS transition settles.
    stopCloseWatch();
    root.style.setProperty("box-sizing", "border-box", saved.boxSizing.priority);
    applyPushTransition(root, saved, { animate: true, dragging: false });
    restoreInline(root.style, "padding-right", saved.paddingRight);
    root.getBoundingClientRect();

    const running = runningTransitions(root, "padding-right");
    if (running.length === 0) {
      restoreInline(root.style, "box-sizing", saved.boxSizing);
      restoreInline(root.style, "transition", saved.transition);
      pushSnapshot.current = null;
      return;
    }

    let cancelled = false;
    closingAnimations.current = running;
    const finish = () => {
      if (cancelled) return;
      cancelled = true;
      clearTimeout(timer);
      cancelCloseWatch.current = null;
      closingAnimations.current = [];
      if (pushSnapshot.current !== saved) return;
      cancelRunningTransitions(running);
      restoreInline(root.style, "box-sizing", saved.boxSizing);
      restoreInline(root.style, "transition", saved.transition);
      pushSnapshot.current = null;
    };
    const timer = setTimeout(finish, SIDEBAR_MOTION_MS + 320);
    cancelCloseWatch.current = () => {
      cancelled = true;
      clearTimeout(timer);
    };
    void Promise.allSettled(running.map((animation) => animation.finished)).then(finish);
  }, [managed, active, width, dragging, immediate, reducedMotion]);

  useLayoutEffect(
    () => () => {
      currentPushWidth = 0;
      const root = document.documentElement;
      if (root === null) return;
      restorePushStyles(root);
      restoreManagedAttrs(root);
    },
    [],
  );
}

/** Returns running CSS transitions for `property` on `element` (empty in environments without an animation engine). */
export function runningTransitions(element: Element, property: string): Animation[] {
  const animations = element.getAnimations?.() ?? [];
  return animations.filter((animation) => {
    if (animation.playState !== "running") return false;
    const transitionProperty = (animation as { transitionProperty?: string }).transitionProperty;
    return transitionProperty === property;
  });
}

function cancelRunningTransitions(animations: Iterable<Animation>): void {
  for (const animation of animations) {
    if (animation.playState === "running") {
      try {
        animation.cancel?.();
      } catch {}
    }
  }
}

function applyPushTransition(root: HTMLElement, saved: PushSnapshot, { animate, dragging }: { animate: boolean; dragging: boolean }): void {
  if (animate) {
    const pushTransition = `padding-right ${SIDEBAR_MOTION_MS}ms ${SIDEBAR_MOTION_EASING}`;
    const merged = saved.baseTransition === "" ? pushTransition : `${saved.baseTransition}, ${pushTransition}`;
    root.style.setProperty("transition", merged, saved.transition.priority);
    return;
  }
  if (dragging && transitionTouchesPadding(saved.baseTransition)) {
    root.style.setProperty("transition", `${saved.baseTransition}, padding-right 0s`, saved.transition.priority);
    return;
  }
  restoreInline(root.style, "transition", saved.transition);
}

function readInline(style: CSSStyleDeclaration, property: string): SavedStyle {
  return { value: style.getPropertyValue(property), priority: style.getPropertyPriority(property) };
}

function restoreInline(style: CSSStyleDeclaration, property: string, saved: SavedStyle): void {
  if (saved.value === "") style.removeProperty(property);
  else style.setProperty(property, saved.value, saved.priority);
}

function parsePx(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function isPlainPx(value: string): boolean {
  const trimmed = value.trim();
  return trimmed === "" || /^0+(?:\.0+)?$/.test(trimmed) || /^-?\d+(?:\.\d+)?px$/i.test(trimmed);
}

function isDefaultTransition(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return (
    normalized === "" ||
    normalized === "none" ||
    normalized === "all" ||
    normalized === "all 0s ease 0s" ||
    normalized === "none 0s ease 0s" ||
    normalized === "all 0s"
  );
}

function hasActiveComputedTransition(computed: CSSStyleDeclaration): boolean {
  const durationList = computed.transitionDuration || "";
  const delayList = computed.transitionDelay || "";
  if (durationList === "" && delayList === "") return !isDefaultTransition(computed.transition || "");
  const durations = durationList.split(",").map((part) => Number.parseFloat(part) || 0);
  const delays = delayList.split(",").map((part) => Number.parseFloat(part) || 0);
  return durations.some((duration, index) => duration > 0 || (delays[index] ?? 0) > 0);
}

function readBaseTransition(inline: string, computed: CSSStyleDeclaration): string {
  if (!isDefaultTransition(inline)) return inline.trim();
  const computedTransition = computed.transition || "";
  if (!isDefaultTransition(computedTransition) && hasActiveComputedTransition(computed)) return computedTransition.trim();
  return "";
}

function transitionTouchesPadding(value: string): boolean {
  if (value === "") return false;
  return /(?:^|,)\s*(all|padding|padding-right)\b/i.test(value);
}

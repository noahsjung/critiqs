import { useCallback, useEffect, useState } from "react";
import type { Rect, TargetLocation, TicketBadge, TriggerSurface } from "@critiqs/core";
import { locateShown } from "../model.ts";
import { useFrameValue } from "../hooks.ts";
import { initials } from "./format.ts";
import { TicketIcon } from "./icons.tsx";
import { ticketText, trackerLabel } from "./Tickets.tsx";

export interface PinTarget {
  threadId: string;
  elements: Element[];
  authorName: string;
  unread: boolean;
  resolved: boolean;
  /** Linked tickets, shown as a small mark with their keys and status in the pin's name. */
  tickets?: TicketBadge[];
  /** Shown on the pin when the comment came from another site (QA, staging, etc.). */
  site?: string;
  /** Subtle hint pin placed on a closed surface's trigger while the real target is hidden. */
  hint?: boolean;
  /** Surface kind and label for the hint pin's accessible tooltip. */
  triggerSurface?: TriggerSurface;
  triggerLabel?: string | null;
}

const PIN_SPACING = 22;
/** Vertical step when stacking pills on the same element so host badges never overlap horizontally. */
const CROSS_SITE_ROW_SPACING = 30;
/** Matches `.pin.cross-site` max-width in styles.ts. */
const CROSS_SITE_MAX_WIDTH = 176;

/** Conservative rendered width of a cross-site pill pin, used to keep its left edge inside the viewport. */
function crossSiteWidth(site: string): number {
  return Math.min(CROSS_SITE_MAX_WIDTH, 38 + site.length * 7);
}

interface PlacedPin {
  key: string;
  threadId: string;
  /** The occurrence this pin marks; a shared thread can have several. */
  element: Element;
  x: number;
  y: number;
}

const EMPTY_PINS: PlacedPin[] = [];

/**
 * Pins beside targets that can currently be located. They follow layout
 * changes and scrolling. Seeing a pin does not mark its thread read.
 */
export function Pins({
  targets,
  hidden = false,
  selectedThreadId,
  selectedElement,
  exposedRight,
  onSelect,
}: {
  targets: PinTarget[];
  /** While hidden, pin measurement pauses and resumes immediately when shown again. */
  hidden?: boolean;
  /** The right edge of the page not covered by Critiqs, such as the open sidebar; pins stay left of it. */
  exposedRight: number;
  selectedThreadId: string | null;
  /** The occurrence whose thread window is open, among a shared thread's pins. */
  selectedElement: Element | null;
  onSelect: (threadId: string, element: Element, hint: boolean) => void;
}) {
  const read = useCallback(() => {
    const placed: PlacedPin[] = [];
    const frame = createFrameMetrics();
    // Elements that carry any cross-site pill pin stack vertically so host badges stay readable.
    const hasCrossSite = new Set<Element>();
    for (const target of targets) {
      if (target.site === undefined || target.hint === true) continue;
      for (const element of target.elements) hasCrossSite.add(element);
    }
    // Several threads on one element are fanned out so each pin stays clickable.
    const stacked = new Map<Element, number>();
    for (const target of targets) {
      target.elements.forEach((element, index) => {
        let rect = frame.visibleRects.get(element);
        if (rect === undefined) {
          rect = visibleRectInFrame(element, exposedRight, frame);
          frame.visibleRects.set(element, rect);
        }
        if (rect === null) return;
        const position = stacked.get(element) ?? 0;
        stacked.set(element, position + 1);
        let x: number;
        let y: number;
        if (hasCrossSite.has(element)) {
          x = rect.right;
          // Every pin on an element with a cross-site pill shares the same 26px band
          // ([rowY - 28, rowY - 2]): cross-site pills use margin-top -28px, while round
          // pins use margin-top -13px and are lifted 15px so stacked pins keep a 4px gap.
          const baseTop = Math.max(rect.top, 30);
          const rowsBelow = Math.max(0, Math.floor((frame.viewportHeight - 16 - baseTop) / CROSS_SITE_ROW_SPACING));
          const rowY =
            position <= rowsBelow
              ? baseTop + position * CROSS_SITE_ROW_SPACING
              : Math.max(30, baseTop - (position - rowsBelow) * CROSS_SITE_ROW_SPACING);
          y = target.site === undefined ? rowY - 15 : rowY;
        } else {
          // Leftwards along the top edge, wrapping into further rows before leaving the window.
          const perRow = Math.max(1, Math.floor((rect.right - 16) / PIN_SPACING) + 1);
          x = rect.right - (position % perRow) * PIN_SPACING;
          // Rows go downward while they fit, then continue upward above the target.
          const row = Math.floor(position / perRow);
          const rowsBelow = Math.max(0, Math.floor((frame.viewportHeight - 16 - rect.top) / PIN_SPACING));
          y = row <= rowsBelow ? rect.top + row * PIN_SPACING : rect.top - (row - rowsBelow) * PIN_SPACING;
        }
        placed.push({ key: `${target.threadId}:${index}`, threadId: target.threadId, element, x, y });
      });
    }
    return placed;
  }, [targets, exposedRight]);
  const pins = useFrameValue(read, !hidden && targets.length > 0, samePins, EMPTY_PINS);
  if (pins.length === 0) return null;
  const byThread = new Map(targets.map((target) => [target.threadId, target]));

  return (
    <>
      {pins.map((pin) => {
        const target = byThread.get(pin.threadId);
        if (target === undefined) return null;
        const open = pin.threadId === selectedThreadId && pin.element === selectedElement;
        const site = target.site;
        const crossSite = site !== undefined && target.hint !== true;
        const hint = target.hint === true;
        const classes = ["pin", hint && "hint", crossSite && "cross-site", target.unread && "unread", target.resolved && "resolved", open && "selected"];
        const tickets = target.tickets ?? [];
        const ticketNames = tickets.map((ticket) => `${trackerLabel(ticket.tracker)} ${ticketText(ticket)}`).join(", ");
        const sitePart = crossSite ? `, from ${site}` : "";
        const hintPart = hint
          ? target.triggerLabel
            ? ` (in ${target.triggerSurface ?? "popover"} · ${target.triggerLabel})`
            : ` (in ${target.triggerSurface ?? "popover"})`
          : "";
        const name = `${hint ? "hidden " : ""}comment by ${target.authorName}${sitePart}${target.unread ? ", unread" : ""}${ticketNames === "" ? "" : `, ticket ${ticketNames}`}`;
        // Cross-site pills sit above the target's top edge (margin-top: -28px) and grow leftward
        // from its top-right corner so neither the target's text nor neighbouring elements are covered.
        const positionStyle = crossSite
          ? (() => {
              const maxRight = Math.max(26, exposedRight - 3);
              const minRight = Math.min(maxRight, crossSiteWidth(site) + 8);
              const rightEdge = Math.min(maxRight, Math.max(pin.x + 13, minRight));
              return { right: Math.max(0, window.innerWidth - rightEdge), top: Math.max(pin.y, 30) };
            })()
          : { left: Math.min(pin.x, exposedRight - 16), top: Math.max(pin.y, 15) };
        return (
          <button
            key={pin.key}
            type="button"
            className={classes.filter(Boolean).join(" ")}
            style={positionStyle}
            title={`${hint ? "Hidden comment" : "Comment"} by ${target.authorName}${crossSite ? ` (${site})` : ""}${hintPart}${target.unread ? " (unread)" : ""}${ticketNames === "" ? "" : `\n${tickets.map(ticketText).join("\n")}`}`}
            aria-label={`Open ${name}`}
            aria-expanded={open}
            onClick={() => onSelect(pin.threadId, pin.element, hint)}
          >
            {crossSite ? (
              <>
                <span className="pin-avatar" aria-hidden="true">
                  {initials(target.authorName)}
                </span>
                <span className="pin-site">{site}</span>
              </>
            ) : (
              initials(target.authorName)
            )}
            {tickets.length > 0 && (
              <span className="pin-ticket" aria-hidden="true">
                <TicketIcon size={9} />
              </span>
            )}
          </button>
        );
      })}
    </>
  );
}

interface AncestorMetrics {
  fixed: boolean;
  clips: boolean;
  fixedContainingBlock?: boolean;
  clip?: DOMRect;
}

interface FrameMetrics {
  viewportWidth: number;
  viewportHeight: number;
  visibleRects: Map<Element, DOMRect | null>;
  styles: Map<Element, CSSStyleDeclaration>;
  ancestors: Map<Element, AncestorMetrics>;
}

function createFrameMetrics(): FrameMetrics {
  return {
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    visibleRects: new Map(),
    styles: new Map(),
    ancestors: new Map(),
  };
}

function styleOf(element: Element, frame: FrameMetrics): CSSStyleDeclaration {
  let style = frame.styles.get(element);
  if (style === undefined) {
    style = getComputedStyle(element);
    frame.styles.set(element, style);
  }
  return style;
}

function ancestorMetrics(parent: Element, frame: FrameMetrics): AncestorMetrics {
  let metrics = frame.ancestors.get(parent);
  if (metrics === undefined) {
    const style = styleOf(parent, frame);
    metrics = {
      fixed: style.position === "fixed",
      clips: CLIPPING.test(style.overflowX) || CLIPPING.test(style.overflowY) || CLIPPING.test(style.overflow),
    };
    frame.ancestors.set(parent, metrics);
  }
  return metrics;
}

function visibleRectInFrame(element: Element, right: number, frame: FrameMetrics): DOMRect | null {
  if (!element.isConnected) return null;
  const rect = element.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  const exposedRight = right;
  let { left, top, bottom } = rect;
  right = rect.right;
  let skipUntilFixedContainingBlock = styleOf(element, frame).position === "fixed";
  for (let parent = element.parentElement; parent !== null && parent !== document.body; parent = parent.parentElement) {
    const info = ancestorMetrics(parent, frame);
    if (skipUntilFixedContainingBlock) {
      info.fixedContainingBlock ??= establishesFixedContainingBlock(styleOf(parent, frame));
      if (!info.fixedContainingBlock) continue;
      skipUntilFixedContainingBlock = false;
    }
    if (info.clips) {
      const clip = (info.clip ??= parent.getBoundingClientRect());
      left = Math.max(left, clip.left);
      top = Math.max(top, clip.top);
      right = Math.min(right, clip.right);
      bottom = Math.min(bottom, clip.bottom);
    }
    if (info.fixed) {
      skipUntilFixedContainingBlock = true;
    }
  }
  left = Math.max(left, 0);
  top = Math.max(top, 0);
  right = Math.min(right, frame.viewportWidth, exposedRight);
  bottom = Math.min(bottom, frame.viewportHeight);
  if (right <= left || bottom <= top) return null;
  return new DOMRect(left, top, right - left, bottom - top);
}

/**
 * The part of an element that is actually visible: inside the window, left of
 * `right` (such as the edge of Critiqs's open sidebar), and not clipped by a
 * scrolling or overflow-hidden container. Respects CSS `position: fixed`
 * containing-block rules so fixed elements (and elements inside fixed overlays)
 * are not wrongly clipped by ancestors that do not establish a fixed containing
 * block. Null when hidden.
 */
export function visibleRect(element: Element, right = window.innerWidth): DOMRect | null {
  return visibleRectInFrame(element, right, createFrameMetrics());
}

/** CSS properties that turn an ancestor into a containing block for `position: fixed` descendants. */
function establishesFixedContainingBlock(style: CSSStyleDeclaration): boolean {
  const prop = (name: string) => style.getPropertyValue(name).trim();
  const isActive = (value: string | undefined) => value !== undefined && value !== "" && value !== "none";
  if (isActive(style.transform) || isActive(prop("translate")) || isActive(prop("rotate")) || isActive(prop("scale"))) return true;
  if (isActive(style.perspective) || isActive(style.filter) || isActive(style.backdropFilter) || isActive(prop("-webkit-backdrop-filter"))) {
    return true;
  }
  if (isActive(prop("offset-path"))) return true;
  if (style.contain && /\b(paint|layout|strict|content)\b/.test(style.contain)) return true;
  if (prop("content-visibility") === "auto") return true;
  if (/\b(size|inline-size)\b/.test(prop("container-type"))) return true;
  if (style.willChange && /\b(transform|translate|rotate|scale|perspective|filter|backdrop-filter|contain|offset-path)\b/.test(style.willChange)) {
    return true;
  }
  return false;
}

/** Overflow values that clip an element's content. */
const CLIPPING = /^(hidden|clip|scroll|auto)$/;

function samePins(a: PlacedPin[], b: PlacedPin[]) {
  return (
    a.length === b.length &&
    a.every((pin, i) => pin.key === b[i]!.key && pin.element === b[i]!.element && pin.x === b[i]!.x && pin.y === b[i]!.y)
  );
}

const EMPTY_RECTS: Rect[] = [];

/**
 * Briefly outlines a thread's target after its view is restored. The target
 * is located again every frame, because the prototype may re-render it.
 */
export function Highlight({
  location,
  hidden = false,
  onDone,
}: {
  location: TargetLocation;
  hidden?: boolean;
  onDone: () => void;
}) {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => {
      setVisible(false);
      onDone();
    }, 2600);
    return () => clearTimeout(timer);
  }, [location, onDone]);
  const read = useCallback(() => {
    const located = locateShown(location);
    if (located.status !== "found") return [];
    const frame = createFrameMetrics();
    return located.elements.flatMap((element) => {
      const rect = visibleRectInFrame(element, frame.viewportWidth, frame);
      return rect === null ? [] : [{ x: rect.x, y: rect.y, width: rect.width, height: rect.height }];
    });
  }, [location]);
  const rects = useFrameValue(read, visible && !hidden, sameRects, EMPTY_RECTS);
  if (!visible) return null;
  return (
    <>
      {rects.map((rect, index) => (
        <div
          key={index}
          className="highlight passive"
          style={{ left: rect.x - 4, top: rect.y - 4, width: rect.width + 8, height: rect.height + 8 }}
        />
      ))}
    </>
  );
}

function sameRects(a: Rect[], b: Rect[]) {
  return (
    a.length === b.length &&
    a.every((rect, i) => rect.x === b[i]!.x && rect.y === b[i]!.y && rect.width === b[i]!.width && rect.height === b[i]!.height)
  );
}

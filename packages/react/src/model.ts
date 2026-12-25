import { type Anchor, type AnchorTrigger, type Located, type LocateResult, locateTarget, type PurposeIndex, type TargetLocation, type ThreadSummary } from "@critiqs/core";
import { describeViewState } from "./ui/format.ts";

export type { ProjectInfo as Project, ThreadDetail, ThreadSummary } from "@critiqs/core";

/** A thread with where its target is now relative to the reviewer's view. */
export interface LiveThread {
  summary: ThreadSummary;
  /** The current target: the reattachment, or else the original anchor. */
  location: TargetLocation;
  /** Null when the thread belongs to another screen. Found occurrences are the page layer's handles. */
  located: Located | null;
  /** Whether the thread's view state matches the one the reviewer is in. */
  sameView: boolean;
}

export function locationOf(thread: { anchor: TargetLocation; location?: TargetLocation | null; reattachment?: { location: TargetLocation } }): TargetLocation {
  const { screen, viewState, target, scope } = thread.reattachment?.location ?? thread.location ?? thread.anchor;
  return { screen, viewState, target, scope };
}

/**
 * Trigger clues for a thread's original anchor; omitted after reattachment
 * since the replacement target may no longer live behind the old trigger.
 */
export function triggerOf(thread: { anchor: Anchor; location?: TargetLocation | null; reattachment?: unknown }): AnchorTrigger | undefined {
  if (thread.reattachment !== undefined || (thread.location !== undefined && thread.location !== null)) return undefined;
  return thread.anchor.trigger;
}

/** Human-readable label for a captured trigger control, or null when unnamed. */
export function triggerLabelOf(trigger: AnchorTrigger): string | null {
  const raw = trigger.target.clues.label ?? trigger.target.purposeId ?? "";
  const trimmed = raw.trim();
  return trimmed === "" ? null : trimmed;
}

/** Compact muted metadata describing a closed surface and its trigger, e.g. `In popover · Filters`. */
export function describeTriggerHint(trigger: AnchorTrigger): string {
  const surface = trigger.surface ?? "popover";
  const label = triggerLabelOf(trigger);
  return label === null ? `In ${surface}` : `In ${surface} · ${label}`;
}

/** Label for the 1-click button that opens a hidden thread's trigger control. */
export function openTriggerLabel(trigger: AnchorTrigger): string {
  const label = triggerLabelOf(trigger);
  return label === null ? `Open ${trigger.surface ?? "surface"}` : `Open ${label}`;
}

/**
 * Whether an element is rendered on screen. Apps may keep inactive tabs or
 * closed dialogs in the page but hidden; those are not live targets.
 */
export function isShown(element: Element): boolean {
  if (typeof element.checkVisibility === "function") {
    return element.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true } as CheckVisibilityOptions);
  }
  return element.getClientRects().length > 0;
}

/** Locates a thread's current target among elements shown on screen. */
export function locateShown(
  location: TargetLocation,
  purposeIndex?: PurposeIndex,
  isCandidate: (element: Element) => boolean = isShown,
): LocateResult {
  return locateTarget(location.target, location.scope, document.body, isCandidate, purposeIndex);
}

export type TargetState = "live" | "other-view" | "other-record" | "ambiguous" | "missing" | "other-screen";

export function targetState(thread: LiveThread): TargetState {
  const located = thread.located;
  if (located === null) return "other-screen";
  switch (located.status) {
    case "found":
      return "live";
    case "wrong-record":
      return "other-record";
    case "ambiguous":
      return "ambiguous";
    case "not-found":
      return Object.keys(thread.location.viewState).length > 0 && !thread.sameView ? "other-view" : "missing";
  }
}

/**
 * Compact muted metadata for a sidebar list row. Returns null when the section
 * header ("Hidden on this page") already conveys enough without extra noise.
 */
export function describeSidebarTargetState(thread: LiveThread): string | null {
  const { location } = thread;
  const trigger = triggerOf(thread.summary);
  switch (targetState(thread)) {
    case "live":
      return null;
    case "other-screen":
      return location.screen;
    case "other-view": {
      const view = describeViewState(location.viewState);
      if (view !== "") return view;
      return trigger !== undefined ? describeTriggerHint(trigger) : null;
    }
    case "other-record":
      return `Record ${location.target.recordKey}`;
    case "ambiguous":
      return "Multiple matches";
    case "missing":
      return trigger !== undefined ? describeTriggerHint(trigger) : null;
  }
}

/** Plain description of where a thread's target is, for the open thread card's context. */
export function describeTargetState(thread: LiveThread): string {
  const { location } = thread;
  switch (targetState(thread)) {
    case "live":
      return "In this view";
    case "other-screen":
      return `On ${location.screen}`;
    case "other-view":
      return `In another view (${describeViewState(location.viewState)})`;
    case "other-record":
      return `Its record (${location.target.recordKey}) isn't shown here`;
    case "ambiguous":
      return "Matches several elements; Critiqs won't guess";
    case "missing":
      return "Not shown in this view; it may be hidden, changed, or removed";
  }
}

import { describeExactTarget, PORTAL_SURFACE_SELECTOR } from "./anchor.ts";
import type { AnchorTrigger, Target, TriggerSurface } from "./types.ts";

export const TRIGGER_SURFACES = ["popover", "modal", "drawer", "tab"] as const;

/** A passively tracked non-Critiqs click on the page, with elements mounted or revealed right after it. */
export interface RecentClickRecord {
  element: Element;
  target: Target;
  at: number;
  mounted: readonly Element[];
}

const SAFE_HASPOPUP = new Set(["menu", "listbox", "dialog", "true"]);
const FORM_INPUT_TAGS = new Set(["input", "select", "textarea", "form"]);
const DESTRUCTIVE_LABEL =
  /\b(delete|remove|destroy|erase|purge|revoke|archive|discard|reset|clear|save|submit|pay|purchase|buy|checkout|charge|send|publish|post|confirm|approve|reject|sign\s*out|log\s*out|logout|disconnect|unsubscribe|transfer|deploy)\b/i;
const DRAWER_HINT = /\b(drawer|sheet|slide-?over)\b/i;
const POPOVER_HINT = /\b(popover|dropdown|menu|listbox|tooltip|popper)\b/i;
const MODAL_HINT = /\b(modal|dialog)\b/i;
const EXPLICIT_SURFACE_SELECTOR = `${PORTAL_SURFACE_SELECTOR}, [role="tabpanel"]`;

function accessibleLabel(element: Element): string {
  const aria = element.getAttribute("aria-label") ?? "";
  const title = element.getAttribute("title") ?? "";
  const text = element.textContent ?? "";
  return `${aria} ${title} ${text}`.replace(/\s+/g, " ").trim();
}

function isDisabledControl(element: Element): boolean {
  if (element.hasAttribute("disabled")) return true;
  if (element.getAttribute("aria-disabled")?.trim().toLowerCase() === "true") return true;
  return false;
}

function isPopoverCurrentlyOpen(trigger: Element): boolean {
  const targetId = trigger.getAttribute("popovertarget");
  if (targetId === null || targetId === "") return false;
  const target = trigger.ownerDocument.getElementById(targetId);
  if (target === null) return false;
  try {
    if (target.matches(":popover-open")) return true;
  } catch {
    // Environments without :popover-open selector support fall through.
  }
  return false;
}

/**
 * Hard denylist for controls that Critiqs must NEVER click — neither
 * automatically nor through the 1-click "Open <Trigger>" fallback.
 */
function isUnsafeTriggerControl(element: Element): boolean {
  if (!element.isConnected || isDisabledControl(element)) return true;

  const tag = element.tagName.toLowerCase();
  const role = element.getAttribute("role")?.trim().toLowerCase() ?? null;

  // Form inputs, links (including controls nested inside a link), submit/reset buttons, destructive labels.
  if (FORM_INPUT_TAGS.has(tag)) return true;
  if (tag === "a" && element.hasAttribute("href")) return true;
  if (element.closest("a[href]") !== null) return true;
  if (element.closest("label") !== null) return true;
  if (role === "link" || role === "textbox" || role === "combobox") return true;

  const explicitType = element.getAttribute("type")?.trim().toLowerCase() ?? null;
  if (explicitType === "submit" || explicitType === "reset") return true;
  if (tag === "button" && (element.closest("form") !== null || element.hasAttribute("form"))) {
    const domType = (element as Partial<HTMLButtonElement>).type?.toLowerCase() ?? "";
    // Inside or associated with a <form>, any missing or invalid `type` attribute acts as submit.
    if (explicitType !== "button" || domType === "submit" || domType === "reset") {
      return true;
    }
  }

  if (DESTRUCTIVE_LABEL.test(accessibleLabel(element))) return true;
  return false;
}

/** Whether a trigger control's ARIA/HTML state indicates its surface is already open. */
export function isTriggerCurrentlyOpen(element: Element): boolean {
  const expanded = element.getAttribute("aria-expanded")?.trim().toLowerCase() ?? null;
  if (expanded === "true") return true;
  const role = element.getAttribute("role")?.trim().toLowerCase() ?? null;
  const selected = element.getAttribute("aria-selected")?.trim().toLowerCase() ?? null;
  if (role === "tab" && selected === "true") return true;
  const tag = element.tagName.toLowerCase();
  if (
    tag === "summary" &&
    element.parentElement?.tagName.toLowerCase() === "details" &&
    element.parentElement.hasAttribute("open")
  ) {
    return true;
  }
  const popoverTarget = element.getAttribute("popovertarget");
  if (popoverTarget !== null && popoverTarget !== "" && isPopoverCurrentlyOpen(element)) return true;
  return false;
}

/**
 * Whether a trigger control is eligible for the explicit 1-click "Open <label>"
 * action (and subtle hint pin). Enforces the full hard denylist and refuses
 * already-open or hide-only controls.
 */
export function isAllowedManualTrigger(element: Element): boolean {
  if (isUnsafeTriggerControl(element)) return false;
  if (element.getAttribute("popovertargetaction")?.trim().toLowerCase() === "hide") return false;
  if (isTriggerCurrentlyOpen(element)) return false;
  return true;
}

/**
 * Strict allowlist check for whether a trigger element may be auto-clicked
 * without confirmation.
 *
 * When `allowOpenState` is true (capture time, while the reviewer is picking
 * inside an open surface), `aria-expanded="true"`, `aria-selected="true"`, and
 * `<details open>` are accepted so the saved trigger is marked eligible for
 * later auto-open when closed.
 *
 * When `allowOpenState` is false (playback time, the default), the trigger MUST
 * currently be closed (`aria-expanded="false"`, unselected tab, closed
 * `<details>`, or non-hide `popovertarget` / `aria-haspopup` without
 * `aria-expanded="true"`).
 */
export function isSafeAutoOpenTrigger(
  element: Element,
  { allowOpenState = false }: { allowOpenState?: boolean } = {},
): boolean {
  if (isUnsafeTriggerControl(element)) return false;

  const tag = element.tagName.toLowerCase();
  const role = element.getAttribute("role")?.trim().toLowerCase() ?? null;
  const expanded = element.getAttribute("aria-expanded")?.trim().toLowerCase() ?? null;
  const hasPopup = element.getAttribute("aria-haspopup")?.trim().toLowerCase() ?? null;
  const popoverTarget = element.getAttribute("popovertarget");
  const popoverAction = element.getAttribute("popovertargetaction")?.trim().toLowerCase() ?? null;
  const selected = element.getAttribute("aria-selected")?.trim().toLowerCase() ?? null;

  if (popoverAction === "hide") return false;
  if (!allowOpenState && isTriggerCurrentlyOpen(element)) return false;

  // 1. aria-expanded="false" (or "true" at capture time)
  if (expanded === "false" || (allowOpenState && expanded === "true")) return true;

  // 2. aria-haspopup="menu" | "listbox" | "dialog" | "true"
  if (hasPopup !== null && SAFE_HASPOPUP.has(hasPopup)) return true;

  // 3. Native HTML popovertarget (not popovertargetaction="hide")
  if (popoverTarget !== null && popoverTarget !== "") return true;

  // 4. Unselected role="tab" (aria-selected="false", or "true" at capture time)
  if (role === "tab" && (selected === "false" || (allowOpenState && selected === "true"))) return true;

  // 5. Closed <details><summary> (or open at capture time)
  if (tag === "summary" && element.parentElement?.tagName.toLowerCase() === "details") {
    return allowOpenState || !element.parentElement.hasAttribute("open");
  }

  return false;
}

/** Infers whether an ephemeral surface is a popover, modal, drawer, or tab. */
export function inferTriggerSurface(
  pickedElement: Element,
  triggerElement: Element,
  surfaceElement: Element | null,
): TriggerSurface {
  const triggerRole = triggerElement.getAttribute("role")?.trim().toLowerCase();
  if (triggerRole === "tab" || pickedElement.closest('[role="tabpanel"]') !== null) return "tab";

  const surface = surfaceElement ?? pickedElement.closest(EXPLICIT_SURFACE_SELECTOR);
  if (surface !== null) {
    const hints = [
      surface.getAttribute("data-slot") ?? "",
      surface.getAttribute("aria-label") ?? "",
      surface.id,
      typeof surface.className === "string" ? surface.className : "",
    ].join(" ");
    if (surface.hasAttribute("data-vaul-drawer") || DRAWER_HINT.test(hints)) return "drawer";

    const surfaceRole = surface.getAttribute("role")?.trim().toLowerCase();
    if (surfaceRole === "menu" || surfaceRole === "listbox" || surface.hasAttribute("popover")) return "popover";
    if (
      surface.hasAttribute("data-radix-popper-content-wrapper") ||
      surface.closest("[data-radix-popper-content-wrapper]") !== null ||
      surface.getAttribute("data-slot") === "popover-content" ||
      surface.getAttribute("data-slot") === "dropdown-menu-content" ||
      surface.classList.contains("MuiPopover-root") ||
      surface.classList.contains("MuiPopper-root") ||
      surface.classList.contains("MuiMenu-root")
    ) {
      return "popover";
    }
    if (surfaceRole === "dialog" || surfaceRole === "alertdialog") {
      if (surface.getAttribute("aria-modal") !== "true" && POPOVER_HINT.test(hints) && !MODAL_HINT.test(hints)) {
        return "popover";
      }
      return "modal";
    }
    if (surface.getAttribute("data-slot") === "dialog-content" || surface.classList.contains("MuiDialog-root") || surface.classList.contains("MuiModal-root")) {
      return "modal";
    }
  }

  const hasPopup = triggerElement.getAttribute("aria-haspopup")?.trim().toLowerCase();
  if (hasPopup === "dialog") {
    const hints = `${triggerElement.getAttribute("aria-label") ?? ""} ${triggerElement.textContent ?? ""}`;
    return DRAWER_HINT.test(hints) ? "drawer" : "popover";
  }
  return "popover";
}

function findAriaLinkedTrigger(
  pickedElement: Element,
  root: Element,
  isCandidate: (element: Element) => boolean,
): { trigger: Element; surface: Element } | null {
  // Check `<details open>` first (when picking inside details content, not its own summary).
  const details = pickedElement.closest("details[open]");
  if (details !== null && root.contains(details)) {
    const summary = Array.from(details.children).find((child) => child.tagName.toLowerCase() === "summary") ?? null;
    if (summary !== null && !summary.contains(pickedElement) && isCandidate(summary)) {
      return { trigger: summary, surface: details };
    }
  }

  // Walk ancestors up to root looking for an element with an `id` controlled by an open trigger.
  const controls = Array.from(root.querySelectorAll("[aria-controls], [popovertarget]"));
  if (controls.length === 0) return null;

  for (let current: Element | null = pickedElement; current !== null && current !== root; current = current.parentElement) {
    const id = current.id;
    if (!id) continue;
    const matches = controls.filter((control) => {
      if (control === pickedElement || control.contains(pickedElement) || current!.contains(control)) return false;
      if (!isCandidate(control)) return false;
      const ariaControls = control.getAttribute("aria-controls");
      const controlsMatch = ariaControls !== null && ariaControls.trim().split(/\s+/).includes(id);
      const popoverMatch = control.getAttribute("popovertarget") === id;
      if (!controlsMatch && !popoverMatch) return false;
      const expanded = control.getAttribute("aria-expanded");
      const selected = control.getAttribute("aria-selected");
      // Require an active/open link or popovertarget so unrelated controls are never picked.
      return popoverMatch || expanded === "true" || selected === "true";
    });
    if (matches.length === 1) {
      return { trigger: matches[0]!, surface: current };
    }
  }
  return null;
}

function isPageShellContainer(element: Element, root: Element): boolean {
  if (element === root || element === root.ownerDocument.body || element === root.ownerDocument.documentElement) return true;
  const tag = element.tagName.toLowerCase();
  if (tag === "main" || tag === "body" || tag === "html") return true;
  if (element.getAttribute("role") === "main") return true;
  const id = element.id.toLowerCase();
  return id === "root" || id === "app" || id === "__next";
}

function buildTrigger(
  triggerElement: Element,
  pickedElement: Element,
  surfaceElement: Element | null,
  root: Element,
  savedTarget?: Target,
): AnchorTrigger {
  // Re-describe the exact trigger element (never climbing to a parent data-critiqs-id card).
  const target = triggerElement.isConnected
    ? describeExactTarget(triggerElement, root)
    : (savedTarget ?? describeExactTarget(triggerElement, root));
  return {
    target,
    surface: inferTriggerSurface(pickedElement, triggerElement, surfaceElement),
    safeAutoOpen: isSafeAutoOpenTrigger(triggerElement, { allowOpenState: true }),
  };
}

function isOverlayContainer(mountedSurface: Element, pickedElement: Element): boolean {
  if (typeof getComputedStyle !== "function") return false;
  for (let current: Element | null = pickedElement; current !== null; current = current.parentElement) {
    const position = getComputedStyle(current).position;
    if (position === "fixed" || position === "absolute") return true;
    if (current === mountedSurface) break;
  }
  return false;
}

/**
 * Resolves optional trigger clues when the reviewer picks an element inside an
 * ephemeral surface (dialog, menu, listbox, popover, tabpanel, `<details>`,
 * `aria-controls`-linked container, or an overlay container mounted/revealed
 * right after a recent non-destructive click). Never guesses an unrelated click.
 */
export function findAnchorTrigger(
  pickedElement: Element,
  recentClicks: readonly RecentClickRecord[],
  root: Element,
  isCandidate: (element: Element) => boolean = () => true,
): AnchorTrigger | null {
  // 1. Direct DOM relationship (`<details><summary>`, `aria-controls`, `popovertarget`).
  const linked = findAriaLinkedTrigger(pickedElement, root, (el) => isCandidate(el) && !isUnsafeTriggerControl(el));
  if (linked !== null) {
    return buildTrigger(linked.trigger, pickedElement, linked.surface, root);
  }

  const explicitSurface = pickedElement.closest(EXPLICIT_SURFACE_SELECTOR);

  // 2. Recent click that actually mounted or revealed the ephemeral surface holding `pickedElement`.
  for (let i = recentClicks.length - 1; i >= 0; i--) {
    const click = recentClicks[i]!;
    if (!click.element.isConnected || !isCandidate(click.element) || isUnsafeTriggerControl(click.element)) continue;
    if (click.element === pickedElement || click.element.contains(pickedElement) || pickedElement.contains(click.element)) continue;

    const mountedSurface = click.mounted.find(
      (node) =>
        node.isConnected &&
        node.contains(pickedElement) &&
        !node.contains(click.element) &&
        !isPageShellContainer(node, root) &&
        (explicitSurface !== null || isOverlayContainer(node, pickedElement)),
    );
    if (mountedSurface !== undefined) {
      return buildTrigger(click.element, pickedElement, explicitSurface ?? mountedSurface, root, click.target);
    }
  }

  return null;
}

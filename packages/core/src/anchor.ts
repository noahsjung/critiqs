import type { LocateResult, Scope, Target, TargetClues } from "./types.ts";

/** Critiqs-specific data attributes. They never replace the app's own HTML IDs. */
export const PURPOSE_ATTRIBUTE = "data-critiqs-id";
export const RECORD_ATTRIBUTE = "data-critiqs-record";

const MAX_LABEL_LENGTH = 80;

/**
 * Describes an exact element without climbing to an enclosing `data-critiqs-id`
 * container. Used for trigger controls so a button nested inside a labeled card
 * never resolves to the card itself.
 */
export function describeExactTarget(element: Element, root: Element): Target {
  return {
    purposeId: element.getAttribute(PURPOSE_ATTRIBUTE),
    recordKey: recordKeyOf(element),
    clues: cluesOf(element, root),
  };
}

/**
 * Describes the element a reviewer selected. The target becomes the nearest
 * element with a purpose ID, so a click inside a labelled button targets the
 * button. Returns that element so the interface can highlight what will be stored.
 */
export function describeTarget(
  selected: Element,
  root: Element,
): { target: Target; element: Element } {
  const element = selected.closest(`[${PURPOSE_ATTRIBUTE}]`) ?? selected;
  return {
    element,
    target: describeExactTarget(element, root),
  };
}

/** Elements under an anchor root indexed by `data-critiqs-id` in document order. */
export type PurposeIndex = ReadonlyMap<string, readonly Element[]>;

/**
 * Builds a single `data-critiqs-id` lookup map under `root` in document order,
 * preserving duplicate IDs so repeated `locateTarget` calls avoid repeated full
 * DOM scans within the same measurement pass.
 */
export function buildPurposeIndex(root: Element): PurposeIndex {
  const index = new Map<string, Element[]>();
  for (const element of root.querySelectorAll(`[${PURPOSE_ATTRIBUTE}]`)) {
    const id = element.getAttribute(PURPOSE_ATTRIBUTE);
    if (id === null) continue;
    let list = index.get(id);
    if (list === undefined) {
      list = [];
      index.set(id, list);
    }
    list.push(element);
  }
  return index;
}

/**
 * Locates a target in the live page. Uncertain matches are reported rather
 * than resolved to a nearby element, so callers can show saved context instead.
 * `isCandidate` can exclude elements, such as those the app keeps but hides.
 */
export function locateTarget(
  target: Target,
  scope: Scope,
  root: Element,
  isCandidate: (element: Element) => boolean = () => true,
  purposeIndex?: PurposeIndex,
): LocateResult {
  if (target.purposeId === null) return locateByClues(target, scope, root, isCandidate);

  const matched =
    purposeIndex !== undefined
      ? (purposeIndex.get(target.purposeId) ?? [])
      : Array.from(root.querySelectorAll(`[${PURPOSE_ATTRIBUTE}]`)).filter(
          (element) => element.getAttribute(PURPOSE_ATTRIBUTE) === target.purposeId,
        );
  const candidates = matched.filter(isCandidate);
  if (candidates.length === 0) return { status: "not-found" };
  if (scope === "shared") return { status: "found", elements: candidates };

  const sameRecord = candidates.filter((element) => recordKeyOf(element) === target.recordKey);
  if (sameRecord.length === 0) return { status: "wrong-record" };
  if (sameRecord.length > 1) return { status: "ambiguous", candidates: sameRecord.length };
  return { status: "found", elements: sameRecord };
}

/**
 * Portaled overlay surfaces (dialogs, menus, listboxes, native popovers, and
 * common portal roots) whose top-level sibling index under `<body>` can shift
 * when toasts or other portals mount before them.
 */
export const PORTAL_SURFACE_SELECTOR = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  "[popover]",
  "[data-radix-popper-content-wrapper]",
  "[data-radix-portal]",
  "[data-floating-ui-portal]",
  "[data-headlessui-portal]",
  "#headlessui-portal-root",
  "[data-portal]",
  "[data-vaul-drawer]",
  '[data-slot="popover-content"]',
  '[data-slot="dialog-content"]',
  '[data-slot="drawer-content"]',
  '[data-slot="dropdown-menu-content"]',
  ".MuiModal-root",
  ".MuiPopover-root",
  ".MuiPopper-root",
  ".MuiMenu-root",
  ".MuiDialog-root",
].join(", ");

function locateByClues(
  target: Target,
  scope: Scope,
  root: Element,
  isCandidate: (element: Element) => boolean,
): LocateResult {
  const atPath = resolvePath(target.clues.path, root);
  const element: Element | null =
    atPath !== null && isCandidate(atPath) && cluesAgree(target.clues, cluesOf(atPath, root)) ? atPath : null;
  if (element !== null) {
    if (scope === "record" && recordKeyOf(element) !== target.recordKey) {
      return { status: "wrong-record" };
    }
    return { status: "found", elements: [element] };
  }
  return locateInPortalSurface(target, scope, root, isCandidate);
}

function isPortalSurface(element: Element, root: Element): boolean {
  if (element === root) return false;
  if (element.matches(PORTAL_SURFACE_SELECTOR)) return true;
  if (
    element.parentElement === root &&
    root === root.ownerDocument.body &&
    typeof getComputedStyle === "function" &&
    getComputedStyle(element).position === "fixed"
  ) {
    return true;
  }
  return false;
}

function enclosingPortalDepth(element: Element, root: Element): number | undefined {
  for (let current: Element | null = element; current !== null && current !== root; current = current.parentElement) {
    if (isPortalSurface(current, root)) {
      const surfacePath = pathOf(current, root);
      return surfacePath === "" ? undefined : surfacePath.split("/").length;
    }
  }
  return undefined;
}

/**
 * Unambiguous fallback for elements originally picked inside a portaled surface
 * when another portal or toast shifts sibling indices under the anchor root.
 * Only runs when `target.clues.portalDepth` was recorded at capture time, keeps
 * exact depth, exact inner sibling positions, and exact internal path inside the
 * surface, and never guesses when multiple matches exist.
 */
function locateInPortalSurface(
  target: Target,
  scope: Scope,
  root: Element,
  isCandidate: (element: Element) => boolean,
): LocateResult {
  const portalDepth = target.clues.portalDepth;
  if (portalDepth === undefined || !Number.isInteger(portalDepth) || portalDepth < 1 || target.clues.path === "") {
    return { status: "not-found" };
  }
  const savedSegments = target.clues.path.split("/");
  if (savedSegments.length < portalDepth) return { status: "not-found" };
  const savedRootTag = savedSegments[0]!.split(":")[0] ?? "";

  const surfaces = new Set<Element>(root.querySelectorAll(PORTAL_SURFACE_SELECTOR));
  // Also include direct `position: fixed` overlay portals mounted under <body> (e.g. plain React portals without ARIA roles).
  if (portalDepth === 1 && root === root.ownerDocument.body && typeof getComputedStyle === "function") {
    for (const child of Array.from(root.children)) {
      if (getComputedStyle(child).position === "fixed") surfaces.add(child);
    }
  }
  if (surfaces.size === 0) return { status: "not-found" };

  const matches = new Set<Element>();
  for (const surface of surfaces) {
    const surfacePath = pathOf(surface, root);
    if (surfacePath === "") continue;
    const surfaceSegments = surfacePath.split("/");
    if (surfaceSegments.length !== portalDepth) continue;
    if ((surfaceSegments[0]!.split(":")[0] ?? "") !== savedRootTag) continue;

    // Preserve exact sibling positions for nested wrappers inside the portal root; only segment 0 may shift.
    let innerMatches = true;
    for (let i = 1; i < portalDepth; i++) {
      if (savedSegments[i] !== surfaceSegments[i]) {
        innerMatches = false;
        break;
      }
    }
    if (!innerMatches) continue;

    const relativePath = savedSegments.slice(portalDepth).join("/");
    const candidate = relativePath === "" ? surface : resolvePath(relativePath, surface);
    if (candidate === null || !isCandidate(candidate)) continue;
    if (!cluesAgree(target.clues, cluesOf(candidate, root))) continue;
    matches.add(candidate);
  }

  if (matches.size === 0) return { status: "not-found" };
  const candidates = Array.from(matches);
  if (scope === "record") {
    const sameRecord = candidates.filter((candidate) => recordKeyOf(candidate) === target.recordKey);
    if (sameRecord.length === 0) return { status: "wrong-record" };
    if (sameRecord.length > 1) return { status: "ambiguous", candidates: sameRecord.length };
    return { status: "found", elements: sameRecord };
  }
  if (candidates.length > 1) return { status: "ambiguous", candidates: candidates.length };
  return { status: "found", elements: candidates };
}

function cluesAgree(saved: TargetClues, live: TargetClues): boolean {
  return saved.tagName === live.tagName && saved.role === live.role && saved.label === live.label;
}

/** The record key of the record containing an element, if any. */
export function recordKeyOf(element: Element): string | null {
  return element.closest(`[${RECORD_ATTRIBUTE}]`)?.getAttribute(RECORD_ATTRIBUTE) ?? null;
}

function cluesOf(element: Element, root: Element): TargetClues {
  const portalDepth = enclosingPortalDepth(element, root);
  return {
    tagName: element.tagName.toLowerCase(),
    role: element.getAttribute("role"),
    label: labelOf(element),
    path: pathOf(element, root),
    ...(portalDepth === undefined ? {} : { portalDepth }),
  };
}

function labelOf(element: Element): string | null {
  const text = element.getAttribute("aria-label") ?? element.textContent ?? "";
  const normalized = text.replace(/\s+/g, " ").trim();
  return normalized === "" ? null : normalized.slice(0, MAX_LABEL_LENGTH);
}

/** Path such as `main:1/section:2/button:1`: tag names with 1-based positions among same-tag siblings. */
function pathOf(element: Element, root: Element): string {
  const segments: string[] = [];
  let current: Element | null = element;
  while (current !== null && current !== root) {
    const tagName = current.tagName;
    const sameTag = current.parentElement
      ? Array.from(current.parentElement.children).filter((sibling) => sibling.tagName === tagName)
      : [current];
    segments.unshift(`${tagName.toLowerCase()}:${sameTag.indexOf(current) + 1}`);
    current = current.parentElement;
  }
  return segments.join("/");
}

function resolvePath(path: string, root: Element): Element | null {
  if (path === "") return root;
  let current: Element | null = root;
  for (const segment of path.split("/")) {
    const [tagName, position] = segment.split(":");
    if (current === null || tagName === undefined || position === undefined) return null;
    const sameTag: Element[] = Array.from(current.children).filter(
      (child) => child.tagName.toLowerCase() === tagName,
    );
    current = sameTag[Number(position) - 1] ?? null;
  }
  return current;
}

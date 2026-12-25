import { isOtherSite, type SiteKey } from "./sites.ts";
import { tagKey } from "./tags.ts";
import type { ThreadPlacement, ThreadStatus } from "./types.ts";

export interface SidebarThread {
  id: string;
  status: ThreadStatus;
  screen: string;
  tags: string[];
  /** Newest message time. Reading does not change it. */
  lastActivityAt: number;
  unread: boolean;
  /** Whether the thread links to a ticket; absent where the backend has no tickets. */
  hasTicket?: boolean;
  /** Where it was left (its saved address's site, `siteKeyIn`); null when that can't be read, which counts as the current site. */
  site: SiteKey | null;
}

/** Where the reviewer is. */
export interface SidebarView {
  currentScreen: string;
  /** The page's site; null when the panel can't read the page's address, so every thread counts as this site. */
  currentSite: SiteKey | null;
  /** Whether to place other sites' threads into this page's view and screen groups instead of collapsing them under Other sites. */
  includeOtherSites?: boolean;
  /** Whether a thread's target is located in the active view. */
  isLive: (threadId: string) => boolean;
}

export interface SidebarFilters {
  status: "open" | "resolved" | "all";
  unreadOnly: boolean;
  /** Threads with any of these tags, matched by tag key. Empty means no tag filter. */
  tags: string[];
  /** Tag groups chosen in the filter; `expandTagFilter` turns them into their tags. */
  groups?: string[];
  screens: "current" | "all";
  /** Only threads linked to a ticket (**Has ticket**). */
  hasTicket?: boolean;
}

export interface SidebarGroup {
  placement: ThreadPlacement;
  threads: SidebarThread[];
}

/** Default: open threads across all screens, including read and unread ones. */
export const DEFAULT_FILTERS: SidebarFilters = {
  status: "open",
  unreadOnly: false,
  tags: [],
  screens: "all",
};

const GROUP_ORDER: ThreadPlacement[] = ["current-view", "other-view", "other-screen", "other-site"];

/**
 * Groups visible threads by where they sit relative to the reviewer's current
 * view, newest activity first. Groups follow the app's view; they are not
 * statuses. Threads left on another site come last, whatever their screen.
 * Deleted threads never appear.
 */
export function groupThreads(threads: SidebarThread[], view: SidebarView, filters: SidebarFilters = DEFAULT_FILTERS): SidebarGroup[] {
  const groups = new Map<ThreadPlacement, SidebarThread[]>();
  const wantedTags = filters.tags.length > 0 ? new Set(filters.tags.map(tagKey)) : null;
  for (const thread of threads) {
    const placement = placementOf(thread, view);
    if (!matchesFilters(thread, placement, filters, wantedTags)) continue;
    let grouped = groups.get(placement);
    if (grouped === undefined) {
      grouped = [];
      groups.set(placement, grouped);
    }
    grouped.push(thread);
  }
  const result: SidebarGroup[] = [];
  for (const placement of GROUP_ORDER) {
    const grouped = groups.get(placement);
    if (grouped === undefined) continue;
    grouped.sort((a, b) => b.lastActivityAt - a.lastActivityAt);
    result.push({ placement, threads: grouped });
  }
  return result;
}

/**
 * Whether two screens refer to the same page. Path screens (starting with `/`)
 * treat trailing slashes as equivalent (`/pricing/` and `/pricing`), so QA or
 * staging hosts that normalize trailing slashes still match localhost routes.
 */
export function sameScreen(a: string, b: string): boolean {
  if (a === b) return true;
  if (!a.startsWith("/") || !b.startsWith("/")) return false;
  return stripTrailingSlashes(a) === stripTrailingSlashes(b);
}

function stripTrailingSlashes(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  return trimmed === "" ? "/" : trimmed;
}

function placementOf(thread: SidebarThread, view: SidebarView): ThreadPlacement {
  // Another site's screens aren't this page's unless the reviewer chose to show them here.
  if (!view.includeOtherSites && isOtherSite(thread.site, view.currentSite)) return "other-site";
  if (!sameScreen(thread.screen, view.currentScreen)) return "other-screen";
  return view.isLive(thread.id) ? "current-view" : "other-view";
}

function matchesFilters(
  thread: SidebarThread,
  placement: ThreadPlacement,
  filters: SidebarFilters,
  wantedTags: ReadonlySet<string> | null,
): boolean {
  if (thread.status === "deleted") return false;
  if (filters.status !== "all" && thread.status !== filters.status) return false;
  if (filters.unreadOnly && !thread.unread) return false;
  if (filters.hasTicket === true && thread.hasTicket !== true) return false;
  if (wantedTags !== null && !thread.tags.some((tag) => wantedTags.has(tagKey(tag)))) return false;
  if (filters.screens === "current" && placement !== "current-view" && placement !== "other-view") return false;
  return true;
}

/**
 * The filters with each chosen group replaced by its member tags, so a thread
 * with several of them still appears once. `members` lists each group's tag labels.
 */
export function expandTagFilter(filters: SidebarFilters, members: (groupId: string) => string[]): SidebarFilters {
  const groups = filters.groups ?? [];
  if (groups.length === 0) return filters;
  const tags = new Map(filters.tags.map((tag) => [tagKey(tag), tag]));
  for (const group of groups) for (const tag of members(group)) if (!tags.has(tagKey(tag))) tags.set(tagKey(tag), tag);
  // A chosen group with no tags yet matches nothing, rather than everything.
  const expanded = [...tags.values()];
  return { ...filters, tags: expanded.length === 0 ? ["\u0000no-tags"] : expanded, groups: [] };
}

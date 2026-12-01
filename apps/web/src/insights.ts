import { type MockupSummary, type ProjectSite, type SiteKey, siteKeyIn, siteKeyOf, siteLabel, type ThreadSummary } from "@critiqs/core";

// A project's insights page's domain: which comments show for the chosen
// status, site and search, newest first, and how each is named. No
// React here; the page (ui/ProjectPage.tsx) draws these.

/** Which comments show by status. */
export type StatusFilter = "open" | "resolved" | "all";
export const STATUS_FILTERS: readonly StatusFilter[] = ["open", "resolved", "all"];

/** Every site's comments. */
export const ALL_SITES = "all";

export interface CommentFilter {
  status: StatusFilter;
  /** A site's key (`SiteNames.keyOf`), or every site. */
  site: SiteKey | typeof ALL_SITES;
  search: string;
}

/** How many comments or mockups one view of a list shows before **Show more**. */
export const PAGE_SIZE = 20;

/**
 * The project's sites as the page names them: which site a page address is
 * on, grouped by the forms the server lists for each (`siteKeyIn`), so a
 * comment on `www.` and the bare host is on one site only where the server
 * says they are one; and each site's name, the owners' or else its host.
 */
export interface SiteNames {
  keyOf(pageUrl: string): SiteKey | null;
  label(key: SiteKey): string;
}

/** The project's sites' `SiteNames`; with none (`null`), every address is its exact origin's, named by host. */
export function siteNames(sites: readonly ProjectSite[] | null): SiteNames {
  const names = new Map<string, string>();
  for (const site of sites ?? []) {
    const key = siteKeyOf(site.origin);
    if (key !== null && site.name !== null && !names.has(key)) names.set(key, site.name);
  }
  return { keyOf: (pageUrl) => siteKeyIn(pageUrl, sites), label: (key) => siteLabel(key, names) };
}

/** Where a page was: its site (null when the saved address can't be read) and its path, or the screen's name when the address has none to show. */
export function placeOf(pageUrl: string, screen: string, names: SiteNames): { site: SiteKey | null; path: string } {
  const site = names.keyOf(pageUrl);
  if (site === null) return { site, path: screen };
  const url = new URL(pageUrl);
  return { site, path: `${url.pathname}${url.search}` };
}

/** Where a comment was left: its page's site and path. */
export function commentPlace(thread: Pick<ThreadSummary, "anchor">, names: SiteNames): { site: SiteKey | null; path: string } {
  return placeOf(thread.anchor.evidence.url, thread.anchor.screen, names);
}

/** Where a mockup's page copy was taken. */
export function mockupPlace(mockup: Pick<MockupSummary, "source">, names: SiteNames): { site: SiteKey | null; path: string } {
  return placeOf(mockup.source.url, mockup.source.screen, names);
}

/** The project's comments in one line: how many are open and resolved, and when the most recent last changed (null with none). */
export function commentSummary(threads: readonly ThreadSummary[]): { open: number; resolved: number; lastActivityAt: number | null } {
  let open = 0;
  let lastActivityAt: number | null = null;
  for (const thread of threads) {
    if (thread.status === "open") open++;
    lastActivityAt = Math.max(lastActivityAt ?? 0, thread.lastMessageAt);
  }
  return { open, resolved: threads.length - open, lastActivityAt };
}

/** Whether a filter leaves comments out: a status other than All, one site, or a search. */
export function isFiltered(filter: CommentFilter): boolean {
  return filter.status !== "all" || filter.site !== ALL_SITES || filter.search.trim() !== "";
}

/** The sites the comments were left on, each once, by name; a comment whose address can't be read is on none of them. */
export function siteChoices(threads: readonly ThreadSummary[], names: SiteNames): { key: SiteKey; label: string }[] {
  const keys = new Set<SiteKey>();
  for (const thread of threads) {
    const site = commentPlace(thread, names).site;
    if (site !== null) keys.add(site);
  }
  return [...keys].map((key) => ({ key, label: names.label(key) })).sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * The comments to show, newest created first (the order they are read in,
 * which a reply never changes): those with the chosen status,
 * on the chosen site, whose first message, author, page, site or tags hold
 * the search (any case).
 */
export function shownComments(threads: readonly ThreadSummary[], filter: CommentFilter, names: SiteNames): ThreadSummary[] {
  const query = filter.search.trim().toLowerCase();
  return threads
    .filter((thread) => {
      if (filter.status !== "all" && thread.status !== filter.status) return false;
      const { site, path } = commentPlace(thread, names);
      if (filter.site !== ALL_SITES && site !== filter.site) return false;
      if (query === "") return true;
      const words = [thread.preview?.body ?? "", thread.preview?.authorName ?? "", path, site === null ? "" : names.label(site), ...thread.tags];
      return words.some((word) => word.toLowerCase().includes(query));
    })
    .sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * The threads a mockup page lists: the mockup's own, then the comments added
 * to it as instructions that the project's comments still hold, each once.
 */
export function mockupComments(own: readonly ThreadSummary[], linkedIds: readonly string[], projectThreads: readonly ThreadSummary[]): ThreadSummary[] {
  const byId = new Map(projectThreads.map((thread) => [thread._id, thread]));
  const listed = new Set(own.map((thread) => thread._id));
  const linked = linkedIds.flatMap((id) => {
    const thread = byId.get(id);
    if (thread === undefined || listed.has(id)) return [];
    listed.add(id);
    return [thread];
  });
  return [...own, ...linked];
}

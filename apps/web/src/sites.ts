import type { ProjectAddressEntry, ProjectSite } from "@critiqs/core";
import type { ReviewLinkSummary } from "./backend.ts";
import { originOf } from "./workspace.ts";

// A project's Sites page as data: one row per site, with what its owners set
// for it and the review links that open it. No React here; the page
// (ui/Sites.tsx) draws these.

/** One of a project's sites, as its Sites page lists it. */
export interface SiteRow {
  origin: string;
  /** The owners' name for it, or null to show its host. */
  name: string | null;
  /** The review address's origin: reviews open here first. */
  primary: boolean;
  /** Its owners left it out of Open review. */
  hidden: boolean;
  /**
   * The site as the project's address list stores it, which naming, hiding and
   * removing it name; null when it isn't on the list: the review address's
   * origin alone, or a link's origin taken off the list.
   */
  entry: string | null;
  /** The project's open live review links for this origin, newest first. */
  links: ReviewLinkSummary[];
}

/**
 * A project's sites for its owners: the default (primary) site first, then
 * each site on the address list in list order, hidden ones included, then
 * the origin of any live link that is on neither. `sites` and `entries` are
 * null on a backend without sites, which lists only its links' origins.
 * `projects:sites` leaves hidden sites out, so the address list
 * (`projects:addressEntries`) says which are hidden, and which hidden one is
 * the review address's.
 */
export function siteRows({
  sites,
  entries,
  links,
  reviewUrl,
}: {
  sites: readonly ProjectSite[] | null;
  entries: readonly ProjectAddressEntry[] | null;
  links: readonly ReviewLinkSummary[];
  reviewUrl: string | null;
}): SiteRow[] {
  const listed = new Map<string, ProjectAddressEntry>();
  for (const entry of entries ?? []) {
    const origin = entry.site ? originOf(entry.address) : null;
    if (origin !== null && !listed.has(origin)) listed.set(origin, entry);
  }
  const reviewOrigin = originOf(reviewUrl);
  const primary = sites?.find((site) => site.primary)?.origin ?? (reviewOrigin !== null && listed.get(reviewOrigin)?.hidden === true ? reviewOrigin : null);
  const rows = new Map<string, SiteRow>();
  const add = (origin: string) => {
    if (rows.has(origin)) return;
    const entry = listed.get(origin);
    const name = entry?.name ?? sites?.find((site) => site.origin === origin)?.name ?? null;
    rows.set(origin, { origin, name, primary: origin === primary, hidden: entry?.hidden ?? false, entry: entry?.address ?? null, links: [] });
  };
  if (primary !== null) add(primary);
  for (const origin of listed.keys()) add(origin);
  for (const site of sites ?? []) add(site.origin);
  const live = links.filter((link) => link.build === null).sort((a, b) => b.createdAt - a.createdAt);
  for (const link of live) {
    add(link.origin);
    rows.get(link.origin)!.links.push(link);
  }
  return [...rows.values()];
}

/** What a row says about its newest link when it isn't simply serving, in words; null when it is, or there is none. */
export type SiteStatus = "checking" | "blocked" | "paused" | "unlisted" | null;

/**
 * A row's link status: `unlisted` when it has links but isn't on the address
 * list, so the proxy serves none of them (known only where the backend
 * lists `entries`); otherwise its newest link's, when that is still being
 * checked, blocked, or paused at its daily limit.
 */
export function siteStatus(row: SiteRow, entriesKnown: boolean): SiteStatus {
  const newest = row.links[0];
  if (newest === undefined) return null;
  if (entriesKnown && row.entry === null) return "unlisted";
  if (newest.status === "blocked") return "blocked";
  if (newest.status === "checking") return "checking";
  return newest.paused ? "paused" : null;
}

/**
 * Where a site opens: the review address itself on its own origin, else the
 * site's root. A path belongs to its own origin: another site may not have
 * it, so Make default never carries it there. Make default saves this as the
 * review address; Copy review link opens it.
 */
export function siteAddress(origin: string, reviewUrl: string | null): URL {
  try {
    const review = reviewUrl === null ? null : new URL(reviewUrl);
    if (review !== null && review.origin === origin) return review;
  } catch {
    // An unreadable review address opens the site at its root.
  }
  return new URL("/", origin);
}

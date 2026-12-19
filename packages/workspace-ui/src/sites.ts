import { type ProjectAddressEntry, type ProjectSite, type SiteForms, type SiteKey, siteKeyIn, siteKeyOf } from "@critiqs/core";
import { originOf } from "./address.ts";

/** Minimal review-link fields needed to group live review links under sites without depending on a backend schema. */
export interface ReviewLinkLike {
  origin: string;
  build: unknown | null;
  createdAt: number;
}

/** One of a project's sites, as its Sites page lists it. */
export interface SiteRow<L extends ReviewLinkLike = ReviewLinkLike> {
  /** Which site it is (`siteKeyIn` over the project's sites and entries). */
  key: SiteKey;
  /** The form it opens at: the review address's for the default site, else the first form listed. */
  origin: string;
  /** Every origin the site covers, `origin` first: the server's `forms`, with any form the list or a link names. */
  forms: string[];
  /** Its other forms (`www.` or not) that the address list or a review link names, mentioned under it. */
  otherForms: string[];
  /** The owners' name for it, the first one given on any of its entries, or null to show its host. */
  name: string | null;
  /** The review address's site: reviews open here first. */
  primary: boolean;
  /** Its owners left it out of Open site: an entry of it is hidden. */
  hidden: boolean;
  /** Critiqs loaded there within the last 30 days (`ProjectSite.installed`); false where `projects:sites` doesn't list it, as for a hidden site. */
  installed: boolean;
  /**
   * The site's entries on the project's address list, one per form, which
   * naming, hiding and removing it change; empty when it isn't on the list:
   * the review address's origin alone, or a link's origin taken off the list.
   */
  entries: string[];
  /** The project's open live review links on any form of this site, newest first. */
  links: L[];
}

/**
 * A project's sites for its owners: the default (primary) site first, then
 * each site on the address list in list order, hidden ones included, then
 * the site of any live link that is on neither, once per site. `sites` and
 * `entries` are null on a backend without sites, which lists only its links'
 * origins. `projects:sites` leaves hidden sites out, so the address list
 * (`projects:addressEntries`) says which are hidden, which forms each one
 * covers, and whether the review address's site is one of them.
 */
export function siteRows<L extends ReviewLinkLike>({
  sites,
  entries,
  links,
  reviewUrl,
}: {
  sites: readonly ProjectSite[] | null;
  entries: readonly ProjectAddressEntry[] | null;
  links: readonly L[];
  reviewUrl: string | null;
}): SiteRow<L>[] {
  const listed = (entries ?? []).flatMap((entry) => {
    const origin = entry.site ? originOf(entry.address) : null;
    return origin === null ? [] : [{ origin, entry }];
  });
  // What the server says each site covers: the sites it lists, and the entries of hidden ones it doesn't.
  const known: SiteForms[] = [...(sites ?? []), ...listed.flatMap(({ origin, entry }) => (entry.forms === undefined ? [] : [{ origin, forms: entry.forms }]))];
  const keyOf = (origin: string) => siteKeyIn(origin, known);
  const reviewOrigin = originOf(reviewUrl);
  const reviewKey = reviewOrigin === null ? null : keyOf(reviewOrigin);
  const listedPrimary = sites?.find((site) => site.primary)?.origin ?? null;
  // A hidden default site isn't in `projects:sites`: its entry on the list says it is the review address's.
  const primary = listedPrimary ?? (reviewKey !== null && listed.some((item) => keyOf(item.origin) === reviewKey && item.entry.hidden) ? reviewOrigin : null);
  const rows = new Map<SiteKey, SiteRow<L>>();
  const add = (origin: string, entry?: ProjectAddressEntry): SiteRow<L> | null => {
    const key = keyOf(origin);
    if (key === null) return null;
    let row = rows.get(key);
    if (row === undefined) {
      const installed = sites?.some((site) => site.installed === true && keyOf(site.origin) === key) ?? false;
      const covers = known.find((site) => keyOf(site.origin) === key)?.forms ?? [];
      const forms = [origin, ...covers.filter((form) => form !== origin)];
      row = { key, origin, forms, otherForms: [], name: null, primary: origin === primary, hidden: false, installed, entries: [], links: [] };
      rows.set(key, row);
    } else if (origin !== row.origin && !row.otherForms.includes(origin)) {
      row.otherForms.push(origin);
      if (!row.forms.includes(origin)) row.forms.push(origin);
    }
    if (entry !== undefined) {
      if (!row.entries.includes(entry.address)) row.entries.push(entry.address);
      row.name ??= entry.name;
      row.hidden ||= entry.hidden;
    }
    return row;
  };
  if (primary !== null) add(primary);
  for (const { origin, entry } of listed) add(origin, entry);
  for (const site of sites ?? []) {
    const row = add(site.origin);
    if (row !== null) row.name ??= site.name;
  }
  const live = links.filter((link) => link.build === null).sort((a, b) => b.createdAt - a.createdAt);
  for (const link of live) add(link.origin)?.links.push(link);
  return [...rows.values()];
}

/** The project's site that `address` is on already, in any form the server says it covers, or null: Add site adds each site once. */
export function existingSite<L extends ReviewLinkLike>(rows: readonly SiteRow<L>[], address: string): SiteRow<L> | null {
  const origin = originOf(address);
  const exact = origin === null ? null : siteKeyOf(origin);
  return exact === null ? null : (rows.find((row) => row.forms.includes(exact)) ?? null);
}

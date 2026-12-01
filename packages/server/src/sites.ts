import { MAX_PROJECT_ADDRESSES, type ProjectSite } from "@critiqs/core";
import { installedOn, siteLoads } from "./installs.ts";
import { currentReviewer, requireProject } from "./operations.ts";
import { mayGetReviewLinks } from "./organizations.ts";
import { parseLiveAddress } from "./review-links.ts";
import { siteForms, siteOf } from "./site-key.ts";
import type { Identity, ProjectAddressRecord, ProjectRecord, Store } from "./store.ts";

// Sites: the places a project can be opened in Critiqs's review page. A
// project holds the comments; sites are where people look at them. Several
// apps or environments can share one project (production, QA, an admin app);
// its review address's origin is the first, then the exact public https
// origins on its address list, named and hidden by its owners. Local and
// private addresses, plain http, and patterns are never sites. A host with
// `www.` and the bare host are one site (`siteOf`), which each site's
// `forms` tells clients.

/** What a backend knows about sites beyond its store. */
export interface SiteOptions {
  /** Critiqs's own hosts, which are never sites, as review links refuse them (`parseLiveAddress`). */
  refusedHosts?: readonly string[];
  /** The origins with an active review link served to this person, by project; a backend without review links has none. */
  linkedOrigins?: (project: ProjectRecord, userId: string) => Promise<ReadonlySet<string>>;
  /** The time `installed` is decided at; now when absent. */
  now?: number;
}

/**
 * The site an address or page address is on, or null when it can be none: an
 * exact origin a live review link may serve (`parseLiveAddress`: https on the
 * default port, a public host, not Critiqs's own). A pattern is never one.
 */
export function siteOrigin(address: string, refusedHosts: readonly string[] = []): string | null {
  // A pattern's `*` is in its host; one later in a page address (`/files?pattern=*.png`) is just part of the page.
  if (/^[^:/?#]*:\/\/[^/?#]*\*/.test(address)) return null;
  try {
    return parseLiveAddress(address, refusedHosts).origin;
  } catch {
    return null;
  }
}

/**
 * One of a project's sites as its records name it: the origin it opens at,
 * whether that is the review address's, its rows on the address list (one
 * per form of it, `www.` or not, in list order), and what its owners set for
 * the site as a whole: its name, the first one given on any of its rows, and
 * whether it is hidden, which it is when any of its rows is.
 */
export interface SiteSource {
  origin: string;
  primary: boolean;
  rows: ProjectAddressRecord[];
  name: string | null;
  hidden: boolean;
}

/**
 * A project's sites as its records name them, by site key: the review
 * address's origin first, then each exact origin on its address list in list
 * order. The first form of a site names the origin it opens at, so a review
 * address on `www.acme.com` names the site that `acme.com` on the list joins;
 * every row of the site gives its name and whether it is hidden.
 */
export async function projectSiteOrigins(store: Store, project: ProjectRecord, refusedHosts: readonly string[] = []): Promise<Map<string, SiteSource>> {
  const sites = new Map<string, SiteSource>();
  const add = (origin: string | null, row: ProjectAddressRecord | undefined) => {
    const key = origin === null ? null : siteOf(origin);
    if (origin === null || key === null) return;
    let site = sites.get(key);
    if (site === undefined) {
      site = { origin, primary: row === undefined, rows: [], name: null, hidden: false };
      sites.set(key, site);
    }
    if (row === undefined) return;
    site.rows.push(row);
    site.name ??= row.name ?? null;
    site.hidden ||= row.hidden === true;
  };
  add(project.reviewUrl === undefined ? null : siteOrigin(project.reviewUrl, refusedHosts), undefined);
  for (const row of await store.projectAddresses.forProject(project._id, MAX_PROJECT_ADDRESSES)) add(siteOrigin(row.address, refusedHosts), row);
  return sites;
}

/**
 * A project's sites (`projects:sites`), for its owners and its organization's
 * members, the people who may be given its review links
 * (`mayGetReviewLinks`): the review address's origin first, as `primary`,
 * then each site on its address list in list order, once per site
 * (`projectSiteOrigins`), leaving out those its owners hid. `linked` counts a
 * link on any form of the site; `installed` says Critiqs loaded there within
 * `INSTALLED_MS` (`siteLoads`). Null for anyone else who may review it;
 * someone who may not is refused as every project read refuses them.
 */
export async function listProjectSites(store: Store, identity: Identity | null, args: { projectId: string }, options: SiteOptions = {}): Promise<ProjectSite[] | null> {
  const { user } = await currentReviewer(store, identity);
  const project = await requireProject(store, user, args.projectId);
  if (user === null || !(await mayGetReviewLinks(store, project, user._id))) return null;
  const linked = new Set<string | null>([...((await options.linkedOrigins?.(project, user._id)) ?? [])].map((origin) => siteOf(origin)));
  const now = options.now ?? Date.now();
  const loads = siteLoads(project);
  const sites: ProjectSite[] = [];
  for (const [key, { origin, primary, name, hidden }] of await projectSiteOrigins(store, project, options.refusedHosts ?? [])) {
    if (hidden) continue;
    sites.push({ origin, forms: siteForms(origin), name, primary, linked: linked.has(key), installed: installedOn(loads, key, now) });
  }
  return sites;
}

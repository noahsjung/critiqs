import { MAX_PROJECT_ADDRESSES, type ProjectSite } from "@critiqs/core";
import { currentReviewer, requireProject } from "./operations.ts";
import { mayGetReviewLinks } from "./organizations.ts";
import { parseLiveAddress } from "./review-links.ts";
import type { Identity, ProjectAddressRecord, ProjectRecord, Store } from "./store.ts";

// Sites: the places a project can be opened in Critiqs's review page. A
// project holds the comments; sites are where people look at them. Several
// apps or environments can share one project (production, QA, an admin app);
// its review address's origin is the first, then the exact public https
// origins on its address list, named and hidden by its owners. Local and
// private addresses, plain http, and patterns are never sites.

/** What a backend knows about sites beyond its store. */
export interface SiteOptions {
  /** Critiqs's own hosts, which are never sites, as review links refuse them (`parseLiveAddress`). */
  refusedHosts?: readonly string[];
  /** The origins with an active review link served to this person, by project; a backend without review links has none. */
  linkedOrigins?: (project: ProjectRecord, userId: string) => Promise<ReadonlySet<string>>;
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
 * A project's sites (`projects:sites`), for its owners and its organization's
 * members, the people who may be given its review links
 * (`mayGetReviewLinks`): the review address's origin first, as `primary`,
 * then each site on its address list in list order, once per origin, leaving
 * out those its owners hid. Null for anyone else who may review it; someone
 * who may not is refused as every project read refuses them.
 */
export async function listProjectSites(store: Store, identity: Identity | null, args: { projectId: string }, options: SiteOptions = {}): Promise<ProjectSite[] | null> {
  const { user } = await currentReviewer(store, identity);
  const project = await requireProject(store, user, args.projectId);
  if (user === null || !(await mayGetReviewLinks(store, project, user._id))) return null;
  const refused = options.refusedHosts ?? [];
  const listed = new Map<string, ProjectAddressRecord>();
  for (const row of await store.projectAddresses.forProject(project._id, MAX_PROJECT_ADDRESSES)) {
    const origin = siteOrigin(row.address, refused);
    if (origin !== null && !listed.has(origin)) listed.set(origin, row);
  }
  const linked = (await options.linkedOrigins?.(project, user._id)) ?? new Set<string>();
  const sites: ProjectSite[] = [];
  const add = (origin: string, primary: boolean) => {
    const row = listed.get(origin);
    if (row?.hidden === true || sites.some((site) => site.origin === origin)) return;
    sites.push({ origin, name: row?.name ?? null, primary, linked: linked.has(origin) });
  };
  const primary = project.reviewUrl === undefined ? null : siteOrigin(project.reviewUrl, refused);
  if (primary !== null) add(primary, true);
  for (const origin of listed.keys()) add(origin, false);
  return sites;
}

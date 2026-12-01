import { canonicalOrigin, isLocalAddress, type OrganizationSummary, type ProjectInfo, type ProjectLookup, type ProjectSite, type SiteForms, type SiteLookup, shownPathOf, siteKeyIn } from "@critiqs/core";
import type { Backend } from "./backend.ts";
import { addressToCheck } from "./flow.ts";
import { REVIEW_KEY, routeOf } from "./route.ts";

// The workspace page's domain: what a pasted link is, which of the person's
// projects it belongs to, where each project's sites open live, and where the
// Add flow is. The review page still opens review links through
// `siteReviewUrl`. No React here; the page (ui/Workspace.tsx) draws these.

/**
 * A pasted prototype link, and how it can be reviewed: `live` through a
 * review link (public https:// on the usual port), `local` only on the
 * person's computer or network, `insecure` public but not https:// on the
 * usual port, which a review link refuses.
 */
export interface ReviewTarget {
  url: URL;
  kind: "live" | "local" | "insecure";
}

/** The link as typed, with `https://` added to a bare host (as onboarding does); null when it isn't a web address. */
export function parseReviewTarget(text: string): ReviewTarget | null {
  const url = addressToCheck(text);
  if (url === null) return null;
  // isLocalAddress covers localhost, private IPs, single-label hosts, and .local, .internal, .ts.net names.
  if (isLocalAddress(url)) return { url, kind: "local" };
  if (url.protocol !== "https:" || url.port !== "") return { url, kind: "insecure" };
  return { url, kind: "live" };
}

/**
 * A pasted link on Critiqs's own website (`websites`: the page's own origin
 * and the website the backend issues review links on): a review link's page opens as it
 * is (`review`), and any other page of the website is no prototype
 * (`website`). Null for anything else. A review link's key never becomes a
 * project's saved address, where everyone in the project would see it.
 */
export function ownPage(url: URL, websites: readonly string[]): { kind: "review"; href: string } | { kind: "website" } | null {
  if (!websites.some((website) => originOf(website) === canonicalOrigin(url))) return null;
  const route = routeOf(url.pathname);
  return route.page === "review" && REVIEW_KEY.test(route.key) ? { kind: "review", href: url.href } : { kind: "website" };
}

/** A project as the paste flow needs it: the workspace's rows and the backend's lookup both give these. */
export type PasteProject = Pick<ProjectInfo, "_id" | "name" | "reviewUrl" | "isOwner">;

/**
 * The origin of an address as the server compares origins
 * (`canonicalOrigin`: lowercase, no default port, no final dot), or null for
 * none or one that doesn't parse.
 */
export function originOf(address: string | null): string | null {
  if (address === null) return null;
  try {
    return canonicalOrigin(new URL(address));
  } catch {
    return null;
  }
}

/**
 * The person's projects for `url`: those whose review address is on its
 * site (each of the lookup's `forms`, the server's answer on `www.` or not;
 * exactly its origin from an older backend), then those the backend finds by
 * their address lists (`lookup`), each once, in the workspace's order (newest
 * activity first), with found projects the workspace doesn't list after them.
 */
export function matchingProjects<P extends PasteProject>(url: URL, projects: readonly P[], lookup: ProjectLookup | SiteLookup): PasteProject[] {
  const found: readonly PasteProject[] = lookup.status === "found" ? [lookup.project] : lookup.status === "choose" ? lookup.projects : [];
  const foundIds = new Set(found.map((project) => project._id));
  const forms = new Set([canonicalOrigin(url), ...("forms" in lookup ? lookup.forms : [])]);
  const matches: PasteProject[] = projects.filter((project) => forms.has(originOf(project.reviewUrl) ?? "") || foundIds.has(project._id));
  const listed = new Set(matches.map((project) => project._id));
  for (const project of found) {
    if (listed.has(project._id)) continue;
    listed.add(project._id);
    matches.push(project);
  }
  return matches;
}

/** What `reviewUrlFor` asks of the backend. */
export type ReviewLinkAccess = Pick<Backend, "listReviewLinks" | "copyReviewLink" | "createReviewLink">;

/**
 * The review page's address for `url` in a project the person owns: the
 * live link for its origin that is active or still being checked and not
 * paused at its daily limit, one that
 * starts at exactly the pasted address first, else the newest,
 * or a new one (`requestKey` makes a retry return the same link). When the
 * link starts somewhere other than the pasted path, the address carries the
 * path after `#`, as the review page reads it (`reviewPathOf`). A query can't
 * go there, so a link with a query of its own that a reused link doesn't
 * start at gets a new link for that exact address instead.
 * Nothing here keeps or logs the key.
 */
export async function reviewUrlFor(backend: ReviewLinkAccess, projectId: string, url: URL, requestKey: string): Promise<string> {
  const links = await backend.listReviewLinks(projectId);
  const usable = links
    // A link paused at its daily limit opens only the limit's page, so it is never reused.
    .filter((link) => link.kind === "site" && (link.status === "active" || link.status === "checking") && !link.paused && link.origin === canonicalOrigin(url))
    .sort((a, b) => b.createdAt - a.createdAt);
  // A link that starts at exactly the pasted address wins over a newer one for the origin.
  const reusable = usable.find((link) => link.startPath === `${url.pathname}${url.search}`) ?? usable[0];
  const path = shownPathOf(url.pathname);
  const exact = reusable !== undefined && `${url.pathname}${url.search}` === reusable.startPath;
  if (reusable === undefined || (!exact && (url.search !== "" || path === null))) return (await backend.createReviewLink(projectId, url.href, requestKey)).url;
  const address = await backend.copyReviewLink(reusable.linkId);
  if (exact) return address;
  return `${address}#${path}`;
}

/** What opening one of a project's sites asks of the backend: owners find or make its link (`reviewUrlFor`), everyone else gets one already served to them. */
export type SiteLinkAccess = ReviewLinkAccess & Pick<Backend, "siteReviewLink">;

/** A project as opening its sites needs it. */
export type SiteProject = Pick<ProjectInfo, "_id" | "isOwner">;

/**
 * The sites `project` can open at for this person, in the backend's order
 * (the primary one first): every site for its owners, who make a link where
 * none serves; only sites with a link served to them for anyone else.
 */
export function openableSites(sites: readonly ProjectSite[] | null, project: SiteProject): ProjectSite[] {
  return (sites ?? []).filter((site) => project.isOwner || site.linked);
}

/** A site as a list shows it: the owners' name, else its host. */
export function siteName(site: Pick<ProjectSite, "origin" | "name">): string {
  return site.name ?? new URL(site.origin).host;
}

/**
 * The review page's address for `url`, on one of the project's sites: owners
 * get its link or a new one (`reviewUrlFor`, keeping the path after `#`);
 * anyone else the newest link served to them (`reviewLinks:forSite`), or null
 * when none is.
 */
export async function siteReviewUrl(backend: SiteLinkAccess, project: SiteProject, url: URL, requestKey: string): Promise<string | null> {
  if (project.isOwner) return await reviewUrlFor(backend, project._id, url, requestKey);
  return await backend.siteReviewLink(project._id, canonicalOrigin(url), url.pathname);
}

/** `path` on `origin`, set as a path so one starting with `//` can never name another host. */
function onSite(origin: string, path: string): URL {
  const url = new URL(origin);
  url.pathname = path;
  return url;
}

/** One place a project's review opens: the site's name, whether it is the primary site, and the address it opens at. */
export interface SiteChoice {
  origin: string;
  name: string;
  primary: boolean;
  url: URL;
}

/** One of a project's sites as Open site offers it: a `SiteChoice` opened on the live site, and whether Critiqs is installed there. */
export interface LiveSite extends SiteChoice {
  installed: boolean;
}

/**
 * The address a site opens at, live, on the Projects page and the Sites page
 * alike (and what Make default saves as the review address): the review
 * address itself on its own origin; its path, query and hash on another form
 * of the site (`www.` or the bare host, where the server's `forms` say they
 * are one site); the site's root anywhere else, since another site may not
 * have that page.
 */
export function siteAddress(site: SiteForms, reviewUrl: string | null): URL {
  const { origin } = site;
  let review: URL | null = null;
  try {
    review = reviewUrl === null ? null : new URL(reviewUrl);
  } catch {
    // An unreadable review address opens the site at its root.
  }
  if (review === null) return new URL("/", origin);
  // Compared as the server writes origins, so `www.acme.com.` is its own site's.
  const reviewOrigin = canonicalOrigin(review);
  if (reviewOrigin === origin) return review;
  if (!(site.forms?.includes(reviewOrigin) ?? false)) return new URL("/", origin);
  const url = onSite(origin, review.pathname);
  url.search = review.search;
  url.hash = review.hash;
  return url;
}

/**
 * A project's Open site: the site the button opens (null: no button) and
 * the sites its menu lists (empty: no menu), each on the live site at its
 * `siteAddress`, in a new tab. Every member of the project's Projects list
 * opens every site; no review link is involved. `sites` is the project's
 * sites (`projects:sites`), which leaves out the ones its owners hid, or
 * null where the backend doesn't list sites. The button opens the primary
 * site, else the first, so a project whose review address is local, missing,
 * or hidden still opens one of its sites. With none, it opens the review
 * address itself only when that can be no site (a local or plain http one,
 * which opens on the person's own computer or network) or the backend lists
 * no sites: a public https review address missing from the list is a site its
 * owners hid, which is never opened. The menu lists every site, primary
 * first, when there is more than one.
 */
export function rowSites(project: Pick<ProjectInfo, "reviewUrl">, sites: readonly ProjectSite[] | null): { button: LiveSite | null; menu: LiveSite[] } {
  const target = project.reviewUrl === null ? null : parseReviewTarget(project.reviewUrl);
  const choices = (sites ?? []).map(
    (site): LiveSite => ({ origin: site.origin, name: siteName(site), primary: site.primary, installed: site.installed === true, url: siteAddress(site, project.reviewUrl) }),
  );
  const fallback: LiveSite | null =
    target === null || (sites !== null && target.kind === "live") ? null : { origin: target.url.origin, name: target.url.host, primary: true, installed: false, url: target.url };
  return { button: choices.find((choice) => choice.primary) ?? choices[0] ?? fallback, menu: choices.length > 1 ? choices : [] };
}

/**
 * The sites the review page offers for the link it shows (`current`, its
 * origin), at `path`: the sites the person can open, with the current one
 * first when the list leaves it out (owners may have hidden it). Each site is
 * listed once (`siteKeyIn`: its exact origin, or every form the server says
 * it covers), whatever the backend sends, and the one the link is on in the
 * link's form, so it reads as the one selected. One choice means there is
 * nothing to switch to.
 */
export function reviewPageSites(sites: readonly ProjectSite[] | null, project: SiteProject, current: string, path: string): SiteChoice[] {
  const siteOf = (origin: string) => siteKeyIn(origin, sites) ?? origin;
  const here = siteOf(current);
  const openable = openableSites(sites, project).map((site) => (siteOf(site.origin) === here ? { ...site, origin: current } : site));
  const listed = openable.some((site) => site.origin === current) ? openable : [{ origin: current, name: null, primary: false, linked: true }, ...openable];
  const seen = new Set<string>();
  return listed.flatMap((site) => {
    const key = siteOf(site.origin);
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ origin: site.origin, name: siteName(site), primary: site.primary, url: onSite(site.origin, path) }];
  });
}

/** The organization a new project goes in by default: the person's home organization, else the first (as onboarding chooses). */
export function defaultOrganizationId(organizations: readonly OrganizationSummary[]): string | null {
  return (organizations.find((organization) => organization.home) ?? organizations[0])?.id ?? null;
}

/**
 * Where Add is. `finding` looks the link up; `choose` asks which of several
 * projects; `organization` asks where a new project goes, for someone in more
 * than one; `creating` makes it; `opening` leaves for the project's setup
 * page, where Critiqs is installed on the site. `idle` carries the last
 * error: a link that isn't one, or a failed call.
 */
export type PasteState =
  | { step: "idle"; error: string | null }
  | { step: "finding"; target: ReviewTarget }
  /** `unchecked` when the lookup failed and only the workspace's own projects matched: no new project until a lookup answers. */
  | { step: "choose"; target: ReviewTarget; matches: PasteProject[]; unchecked?: true }
  | { step: "organization"; target: ReviewTarget; organizationId: string }
  | { step: "creating"; target: ReviewTarget; organizationId: string | null }
  | { step: "opening"; target: ReviewTarget; project: PasteProject };

export const PASTE_IDLE: PasteState = { step: "idle", error: null };

/** What the page knows that the flow's choices depend on. */
export interface PasteContext {
  organizations: readonly OrganizationSummary[];
}

export type PasteAction =
  /** Add project: the parsed link, or null with the error to show. */
  | { type: "submit"; target: ReviewTarget | null; error: string }
  /** The projects the link belongs to; `ask` when the backend says to ask even for one, as for an address many apps share, such as localhost. */
  | { type: "matched"; matches: PasteProject[]; ask: boolean; unchecked?: true }
  | { type: "pick"; project: PasteProject }
  | { type: "new" }
  | { type: "organization"; organizationId: string }
  | { type: "create" }
  | { type: "created"; project: PasteProject }
  | { type: "failed"; error: string }
  | { type: "cancel" };

/** A new project for the target: straight away in the only organization, or asking which, for someone in several. */
function newProject(target: ReviewTarget, context: PasteContext): PasteState {
  const organizationId = defaultOrganizationId(context.organizations);
  if (context.organizations.length > 1 && organizationId !== null) return { step: "organization", target, organizationId };
  return { step: "creating", target, organizationId };
}

/** The paste flow's transitions. Anything that doesn't fit the current step leaves it as it is. */
export function pasteReducer(state: PasteState, action: PasteAction, context: PasteContext): PasteState {
  switch (action.type) {
    case "submit":
      if (state.step === "finding" || state.step === "creating" || state.step === "opening") return state;
      return action.target === null ? { step: "idle", error: action.error } : { step: "finding", target: action.target };
    case "matched":
      if (state.step !== "finding") return state;
      if (action.matches.length === 0) return newProject(state.target, context);
      if (action.matches.length === 1 && !action.ask) return { step: "opening", target: state.target, project: action.matches[0]! };
      return { step: "choose", target: state.target, matches: action.matches, ...(action.unchecked ? { unchecked: true as const } : {}) };
    case "pick":
      return state.step === "choose" ? { step: "opening", target: state.target, project: action.project } : state;
    case "new":
      return state.step === "choose" && state.unchecked !== true ? newProject(state.target, context) : state;
    case "organization":
      return state.step === "organization" ? { ...state, organizationId: action.organizationId } : state;
    case "create":
      return state.step === "organization" ? { step: "creating", target: state.target, organizationId: state.organizationId } : state;
    case "created":
      return state.step === "creating" ? { step: "opening", target: state.target, project: action.project } : state;
    case "failed":
      return state.step === "idle" ? state : { step: "idle", error: action.error };
    case "cancel":
      return PASTE_IDLE;
  }
}

/** Runs a request that makes something, with its request key (`requestKeys`). */
export type RequestKeys = <T>(name: string, request: (key: string) => Promise<T>) => Promise<T>;

/**
 * Request keys by name, such as a project's create for one address: a retry
 * after a failure or a lost answer sends the same key, so it returns what
 * the first request made instead of making another. A request that succeeds
 * drops its own key, so a later request, such as replacing a link paused at
 * its daily limit, makes something new; a newer key, made after another
 * request with the same name succeeded, stays for its own retry.
 */
export function requestKeys(newKey: () => string): RequestKeys {
  const keys = new Map<string, string>();
  return async (name, request) => {
    let key = keys.get(name);
    if (key === undefined) {
      key = newKey();
      keys.set(name, key);
    }
    const result = await request(key);
    if (keys.get(name) === key) keys.delete(name);
    return result;
  };
}

import { canonicalOrigin, shownPathOf } from "@critiqs/core";
import { originOf, type SiteProject } from "@critiqs/workspace-ui";
import type { Backend } from "./backend.ts";
import { REVIEW_KEY, routeOf } from "./route.ts";

export {
  defaultOrganizationId,
  type LiveSite,
  matchingProjects,
  openableSites,
  originOf,
  parseReviewTarget,
  PASTE_IDLE,
  type PasteAction,
  type PasteContext,
  type PasteProject,
  pasteReducer,
  type PasteState,
  requestKeys,
  type RequestKeys,
  reviewPageSites,
  type ReviewTarget,
  rowSites,
  siteAddress,
  type SiteChoice,
  siteName,
  type SiteProject,
} from "@critiqs/workspace-ui";

// The workspace page's domain: shared rules live in @critiqs/workspace-ui;
// backend-dependent review-link helpers stay here.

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

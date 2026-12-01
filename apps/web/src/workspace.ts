import { isLocalAddress, type OrganizationSummary, type ProjectInfo, type ProjectLookup, shownPathOf } from "@critiqs/core";
import type { Backend } from "./backend.ts";
import { addressToCheck } from "./flow.ts";
import { REVIEW_KEY, routeOf } from "./route.ts";

// The workspace page's domain: what a pasted link is, which of the person's
// projects it belongs to, which review link opens it, and where the paste
// flow is. No React here; the page (ui/Workspace.tsx) draws these.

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
  if (!websites.some((website) => originOf(website) === url.origin)) return null;
  const route = routeOf(url.pathname);
  return route.page === "review" && REVIEW_KEY.test(route.key) ? { kind: "review", href: url.href } : { kind: "website" };
}

/** A project as the paste flow needs it: the workspace's rows and the backend's lookup both give these. */
export type PasteProject = Pick<ProjectInfo, "_id" | "name" | "reviewUrl" | "isOwner">;

/** The origin of a saved review address, or null for none or one that doesn't parse. */
export function originOf(address: string | null): string | null {
  if (address === null) return null;
  try {
    return new URL(address).origin;
  } catch {
    return null;
  }
}

/**
 * The person's projects for `url`: those whose review address has its
 * origin, then those the backend finds by their address lists (`lookup`),
 * each once, in the workspace's order (newest activity first), with found
 * projects the workspace doesn't list after them.
 */
export function matchingProjects<P extends PasteProject>(url: URL, projects: readonly P[], lookup: ProjectLookup): PasteProject[] {
  const found: readonly PasteProject[] = lookup.status === "found" ? [lookup.project] : lookup.status === "choose" ? lookup.projects : [];
  const foundIds = new Set(found.map((project) => project._id));
  const matches: PasteProject[] = projects.filter((project) => originOf(project.reviewUrl) === url.origin || foundIds.has(project._id));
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
    .filter((link) => link.kind === "site" && (link.status === "active" || link.status === "checking") && !link.paused && link.origin === url.origin)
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

/** Why a project's prototype can't open in a review link here. */
export type ElsewhereReason = "local" | "insecure" | "no-live" | "not-owner";

/**
 * Whether `project` opens at `target` in a review link, or why not: the
 * address first, then the deployment, then who may make the link.
 */
export function elsewhereReason(target: ReviewTarget, liveLinks: boolean, project: PasteProject): ElsewhereReason | null {
  if (target.kind !== "live") return target.kind;
  if (!liveLinks) return "no-live";
  if (!project.isOwner) return "not-owner";
  return null;
}

/** The organization a new project goes in by default: the person's home organization, else the first (as onboarding chooses). */
export function defaultOrganizationId(organizations: readonly OrganizationSummary[]): string | null {
  return (organizations.find((organization) => organization.home) ?? organizations[0])?.id ?? null;
}

/**
 * Where the paste bar is. `finding` looks the link up; `choose` asks which
 * of several projects; `organization` asks where a new project goes, for
 * someone in more than one; `creating` makes it; `opening` gets the review
 * link and leaves the page; `elsewhere` says why the link can't open here.
 * `idle` carries the last error: a link that isn't one, or a failed call.
 */
export type PasteState =
  | { step: "idle"; error: string | null }
  | { step: "finding"; target: ReviewTarget }
  | { step: "choose"; target: ReviewTarget; matches: PasteProject[] }
  | { step: "organization"; target: ReviewTarget; organizationId: string }
  | { step: "creating"; target: ReviewTarget; organizationId: string | null }
  | { step: "opening"; target: ReviewTarget; project: PasteProject }
  | { step: "elsewhere"; target: ReviewTarget; project: PasteProject; reason: ElsewhereReason };

export const PASTE_IDLE: PasteState = { step: "idle", error: null };

/** What the page knows that the flow's choices depend on. */
export interface PasteContext {
  organizations: readonly OrganizationSummary[];
  liveLinks: boolean;
}

export type PasteAction =
  /** Review: the parsed link, or null with the error to show. */
  | { type: "submit"; target: ReviewTarget | null; error: string }
  /** The projects the link belongs to; `ask` when the backend says to ask even for one, as for an address many apps share, such as localhost. */
  | { type: "matched"; matches: PasteProject[]; ask: boolean }
  | { type: "pick"; project: PasteProject }
  | { type: "new" }
  | { type: "organization"; organizationId: string }
  | { type: "create" }
  | { type: "created"; project: PasteProject }
  | { type: "failed"; error: string }
  | { type: "cancel" };

/** A project for the target: open its review link, or say why it opens elsewhere. */
function withProject(target: ReviewTarget, project: PasteProject, context: PasteContext): PasteState {
  const reason = elsewhereReason(target, context.liveLinks, project);
  return reason === null ? { step: "opening", target, project } : { step: "elsewhere", target, project, reason };
}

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
      if (action.matches.length === 1 && !action.ask) return withProject(state.target, action.matches[0]!, context);
      return { step: "choose", target: state.target, matches: action.matches };
    case "pick":
      return state.step === "choose" ? withProject(state.target, action.project, context) : state;
    case "new":
      return state.step === "choose" ? newProject(state.target, context) : state;
    case "organization":
      return state.step === "organization" ? { ...state, organizationId: action.organizationId } : state;
    case "create":
      return state.step === "organization" ? { step: "creating", target: state.target, organizationId: state.organizationId } : state;
    case "created":
      return state.step === "creating" ? withProject(state.target, action.project, context) : state;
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

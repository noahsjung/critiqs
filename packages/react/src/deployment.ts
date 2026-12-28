import { parseStartupVisibility, type Anchor, type StartupVisibility, type Target, type TargetLocation, TRACKERS, type TicketsConfig, type TrackerId, type WebhooksConfig } from "@critiqs/core";

/**
 * Critiqs Cloud's Convex deployment, used when a prototype names no backend.
 * Teams that run Critiqs on their own Convex deployment pass `backend` instead.
 */
export { HOSTED_BACKEND_URL } from "@critiqs/core";
import { HOSTED_BACKEND_URL } from "@critiqs/core";

/**
 * The backend version this component needs: server-derived tags, tag groups,
 * search, and AI settings (5), besides authenticated R2 uploads and opaque
 * capture IDs (4).
 */
export const BACKEND_PROTOCOL = 5;

/** The sign-in service version this component needs; sign-in hasn't changed since protocol 4. */
export const SIGN_IN_PROTOCOL = 4;

export interface Deployment {
  /**
   * Convex deployment URL for functions, such as `https://name.convex.cloud`;
   * or, for a server in the host app, the address it is mounted at.
   */
  backendUrl: string;
  /** Convex, with live updates; or a server in the host app, checked every few seconds. */
  transport: "convex" | "http";
  /** How reviewers sign in to a server in the host app: the host app's own sign-in, or Critiqs's. */
  signIn: "host" | "email" | "development" | "unavailable" | null;
  /** The same deployment's HTTP address, which serves captures and its configuration. */
  siteUrl: string;
  /** Critiqs's sign-in service that this deployment trusts. */
  signInUrl: string;
  /** The backend stores mockups, so Mockup mode can be offered; absent from backends before Mockup mode. */
  mockups?: boolean;
  /** The backend keeps each person's own AI settings (Your AI) and projects' AI usage rules; absent from backends before them. */
  personalAi?: boolean;
  /** The backend lists providers' models and the models a person's requests may choose among; absent from backends before them. */
  modelLists?: boolean;
  /** The backend keeps organizations, which own projects and plans; absent from backends before them. */
  organizations?: boolean;
  /** The backend keeps organizations' members and invites, and creates projects in a chosen organization; absent from backends before them. */
  organizationMembers?: boolean;
  /** An organization's admins can set its cap on extra Critiqs AI credits; absent from backends before it. */
  overageCap?: boolean;
  /** The backend takes payment for plans (Critiqs Cloud); absent where it doesn't. */
  billing?: boolean;
  /**
   * The Critiqs website that serves this deployment's thread pages, where
   * **Copy link** on a thread links (`<website>/t#<key>`). Absent unless the
   * backend reports thread pages and a website for them, as only Critiqs
   * Cloud does for now; there, the link opens the prototype as before.
   */
  website?: string;
  /** The backend keeps projects' address lists and records the projects each person opened; absent from backends before them. */
  addressLists?: boolean;
  /** The backend adds or removes one address at a time and lists the projects a person manages; absent from backends before it. */
  addressEdits?: boolean;
  /** The backend says which addresses in a project's list match no site now (`projectAddressNotes`); absent from backends before it. */
  addressNotes?: boolean;
  /** The backend accepts `idempotencyKey` on project creation; absent from backends before it. */
  createKeys?: boolean;
  /** A project's owner can change its preset tags; absent from backends before it. */
  presetTags?: boolean;
  /** The backend records when Critiqs first loads with a project's ID (`POST /critiqs/connected`), for onboarding's Connected. */
  connections?: boolean;
  /** The backend records whether a thread was left with the browser extension (`madeWith` on a new thread); absent from backends before it. */
  threadMadeWith?: boolean;
  /** Mention suggestions take the thread being replied in (`threadId` on `participants`); absent from backends before it. */
  threadMentions?: boolean;
  /** The backend accepts optional `anchor.trigger` clues on `createThread`; absent from backends before it. */
  anchorTrigger?: boolean;
  /** The backend serves review links (`reviewLinks.live`), which a project's owners manage on `website`. */
  reviewLinks?: boolean;
  /** The backend lists a project's sites (`useSites`), which its owners name and hide on its address list; absent from backends before them. */
  sites?: boolean;
  /** The backend keeps a thumbnail of each project (`projects:setThumbnail`), which its workspace reports; absent from backends before them. */
  thumbnails?: boolean;
  /** The trackers people can connect in Your trackers, and how each connects; null or absent where the backend offers no tickets. */
  tickets?: TicketsConfig | null;
  /** An organization's admins manage its enterprise SSO (`sso:get`, `sso:setEnabled`, `sso:portalLink`), on Critiqs Cloud; absent elsewhere. */
  sso?: boolean;
  /** Outgoing agent webhooks and project `@agent` handles; null or absent on older backends. */
  webhooks?: WebhooksConfig | null;
  /** Projects store a default Critiqs startup visibility (`startupVisibility`, `setStartupVisibility`); absent from older backends. */
  startupVisibility?: boolean;
  /**
   * The backend serves client-assisted Local AI steps (search, mockup turns,
   * ticket drafts), so a person's own local CLI subscription can answer
   * instead of the server's AI; absent from older backends.
   */
  localAi?: boolean;
}

/** What `/critiqs/config` reports; only `signInUrl` is always there. */
interface ServiceConfig {
  signInUrl: string;
  protocol?: number;
  transport?: string;
  signIn?: string;
  mockups?: boolean;
  personalAi?: boolean;
  modelLists?: boolean;
  organizations?: boolean;
  organizationMembers?: boolean;
  overageCap?: boolean;
  billing?: boolean;
  threadPages?: boolean;
  website?: unknown;
  addressLists?: boolean;
  addressEdits?: boolean;
  addressNotes?: boolean;
  createKeys?: boolean;
  presetTags?: boolean;
  connections?: boolean;
  threadMadeWith?: boolean;
  threadMentions?: boolean;
  anchorTrigger?: boolean;
  reviewLinks?: unknown;
  sites?: boolean;
  thumbnails?: boolean;
  tickets?: unknown;
  sso?: boolean;
  webhooks?: unknown;
  startupVisibility?: boolean;
  localAi?: boolean;
}

/** The website a backend reports for its thread pages, when it reports them and the address is a web address. */
function threadPageWebsite(config: ServiceConfig): string | undefined {
  if (config.threadPages !== true || typeof config.website !== "string") return undefined;
  try {
    const url = new URL(config.website);
    return url.protocol === "https:" || url.protocol === "http:" ? config.website : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The HTTP address Convex pairs with a deployment URL: `.convex.cloud` becomes
 * `.convex.site`, and a local deployment's port is followed by its site port.
 */
export function siteUrlOf(backendUrl: string): string {
  const url = new URL(backendUrl);
  // A server in the host app answers at the path it is mounted at.
  if (url.pathname !== "/" && !url.hostname.endsWith(".convex.cloud")) return `${url.origin}${url.pathname.replace(/\/$/, "")}`;
  if (url.hostname.endsWith(".convex.cloud")) {
    url.hostname = url.hostname.replace(/\.convex\.cloud$/, ".convex.site");
  } else if (url.port !== "") {
    url.port = String(Number(url.port) + 1);
  }
  return url.origin;
}

/** A Critiqs service's configuration, or why it can't be used. */
async function readConfig(siteUrl: string, fetchFn: typeof fetch, unreachable: string, needed = BACKEND_PROTOCOL) {
  const response = await fetchFn(`${siteUrl}/critiqs/config`).catch(() => {
    throw new Error(`${unreachable}.`);
  });
  if (!response.ok) throw new Error(`${unreachable} (${response.status}).`);
  const config = (await response.json()) as ServiceConfig;
  return {
    signInUrl: config.signInUrl.replace(/\/$/, ""),
    current: typeof config.protocol === "number" && config.protocol >= needed,
    transport: config.transport === "http" ? ("http" as const) : ("convex" as const),
    signIn: (config.signIn ?? null) as Deployment["signIn"],
    mockups: config.mockups === true,
    personalAi: config.personalAi === true,
    modelLists: config.modelLists === true,
    organizations: config.organizations === true,
    organizationMembers: config.organizationMembers === true,
    overageCap: config.overageCap === true,
    billing: config.billing === true,
    website: threadPageWebsite(config),
    addressLists: config.addressLists === true,
    addressEdits: config.addressEdits === true,
    addressNotes: config.addressNotes === true,
    createKeys: config.createKeys === true,
    presetTags: config.presetTags === true,
    connections: config.connections === true,
    threadMadeWith: config.threadMadeWith === true,
    threadMentions: config.threadMentions === true,
    anchorTrigger: config.anchorTrigger === true,
    reviewLinks: typeof config.reviewLinks === "object" && config.reviewLinks !== null && (config.reviewLinks as { live?: unknown }).live === true,
    sites: config.sites === true,
    thumbnails: config.thumbnails === true,
    tickets: ticketsOf(config.tickets),
    sso: config.sso === true,
    webhooks: webhooksOf(config.webhooks),
    startupVisibility: config.startupVisibility === true,
    localAi: config.localAi === true,
  };
}

function webhooksOf(value: unknown): WebhooksConfig | null {
  if (typeof value !== "object" || value === null) return null;
  const allowLocalUrls = (value as { allowLocalUrls?: unknown }).allowLocalUrls;
  if (typeof allowLocalUrls !== "boolean") return null;
  return { allowLocalUrls };
}

/**
 * The trackers a backend offers, kept only where Critiqs knows the tracker and
 * how it connects, whether threads can create and link tickets, whether the
 * Create dialog drafts with AI and from templates, whether their status
 * comes back (`ticketStatus`), and the features after those; null when
 * no tracker is offered.
 */
function ticketsOf(value: unknown): TicketsConfig | null {
  if (typeof value !== "object" || value === null || !Array.isArray((value as { trackers?: unknown }).trackers)) return null;
  const known = new Set<string>(TRACKERS.map((tracker) => tracker.id));
  const trackers = ((value as { trackers: unknown[] }).trackers).flatMap((entry) => {
    const { id, signIn, installUrl } = (typeof entry === "object" && entry !== null ? entry : {}) as { id?: unknown; signIn?: unknown; installUrl?: unknown };
    if (typeof id !== "string" || !known.has(id) || (signIn !== "oauth" && signIn !== "token")) return [];
    // Only a web address is kept as the install link: anything else could run in the page.
    const install = typeof installUrl === "string" && /^https?:\/\//.test(installUrl) ? { installUrl } : {};
    return [{ id: id as TrackerId, signIn: signIn as "oauth" | "token", ...install }];
  });
  if (trackers.length === 0) return null;
  const flags = value as Record<string, unknown>;
  const on = (...names: (keyof TicketsConfig)[]) => Object.fromEntries(names.filter((name) => flags[name] === true).map((name) => [name, true]));
  if (flags.threadTickets !== true) return { trackers, ...on("ticketStatus") };
  return { trackers, threadTickets: true, ...on("drafting", "ticketStatus", "defaultDestinations") };
}

/** Where a backend answers, known before it is asked: a path such as "/critiqs" names a server in the host app on this site. */
export function addressesOf(given: string): Pick<Deployment, "backendUrl" | "siteUrl"> {
  const backendUrl = new URL(given, globalThis.location?.href).toString().replace(/\/$/, "");
  return { backendUrl, siteUrl: siteUrlOf(backendUrl) };
}

/**
 * Reads which sign-in service the deployment trusts, and checks both are
 * recent enough for this component. Errors are complete sentences for reviewers.
 */
export async function resolveDeployment(given: string, fetchFn: typeof fetch = fetch): Promise<Deployment> {
  const { backendUrl, siteUrl } = addressesOf(given);
  const hosted = backendUrl.replace(/\/$/, "") === HOSTED_BACKEND_URL;
  const backend = await readConfig(siteUrl, fetchFn, `Critiqs can't reach its backend at ${backendUrl}`);
  if (!backend.current) {
    throw new Error(
      hosted
        ? "Critiqs Cloud isn't ready for this version of Critiqs yet."
        : `The Critiqs backend at ${backendUrl} runs an older version. Deploy the current Critiqs functions to it.`,
    );
  }
  // A deployment may trust another's sign-in service, usually Critiqs Cloud's; that one must be current too.
  if (backend.transport === "convex" && new URL(backend.signInUrl).origin !== siteUrl) {
    const signIn = await readConfig(
      new URL(backend.signInUrl).origin,
      fetchFn,
      `Critiqs can't reach its sign-in service at ${backend.signInUrl}`,
      SIGN_IN_PROTOCOL,
    );
    if (!signIn.current) throw new Error(`Critiqs's sign-in service at ${backend.signInUrl} isn't ready for this version of Critiqs yet.`);
  }
  return { backendUrl, siteUrl, signInUrl: backend.signInUrl, transport: backend.transport, signIn: backend.signIn, mockups: backend.mockups, personalAi: backend.personalAi, modelLists: backend.modelLists, organizations: backend.organizations, organizationMembers: backend.organizationMembers, overageCap: backend.overageCap, billing: backend.billing, addressLists: backend.addressLists, addressEdits: backend.addressEdits, addressNotes: backend.addressNotes, createKeys: backend.createKeys, presetTags: backend.presetTags, connections: backend.connections, threadMadeWith: backend.threadMadeWith, threadMentions: backend.threadMentions, anchorTrigger: backend.anchorTrigger, reviewLinks: backend.reviewLinks, sites: backend.sites, thumbnails: backend.thumbnails, tickets: backend.tickets, ...(backend.startupVisibility ? { startupVisibility: true } : {}), ...(backend.localAi ? { localAi: true } : {}), ...(backend.webhooks === null ? {} : { webhooks: backend.webhooks }), ...(backend.sso ? { sso: true } : {}), ...(backend.website === undefined ? {} : { website: backend.website }) };
}

/** The thread mention suggestions are for, only for backends that take it (`threadMentions`); older ones offer the project's. */
export function mentionThreadArg(deployment: Deployment, threadId: string | null): { threadId?: string } {
  return deployment.threadMentions === true && threadId !== null ? { threadId } : {};
}

/** The usage query's `aiCredits` argument, only for backends that accept it: those that report `overageCap` came with it. */
export function creditsArg(deployment: Deployment): { aiCredits?: true } {
  return deployment.overageCap === true ? { aiCredits: true } : {};
}

/** The longest `returnUrl` `sso:portalLink` accepts. */
const MAX_PORTAL_RETURN_URL = 2000;

/**
 * Where WorkOS's Admin Portal links back to (`sso:portalLink`'s `returnUrl`):
 * the page Critiqs runs on, without its query or fragment, only on Critiqs's
 * own website, the one place the backend accepts, and only as an address the
 * backend takes: https (or http on this computer) and at most 2000
 * characters. Otherwise none, and the portal has no back link.
 */
export function portalReturnArg(deployment: Deployment, href: string | undefined): { returnUrl?: string } {
  if (deployment.website === undefined || href === undefined) return {};
  try {
    const page = new URL(href);
    if (page.origin !== new URL(deployment.website).origin) return {};
    if (page.protocol !== "https:" && !(page.protocol === "http:" && isLoopback(page.hostname))) return {};
    const returnUrl = `${page.origin}${page.pathname}`;
    return returnUrl.length <= MAX_PORTAL_RETURN_URL ? { returnUrl } : {};
  } catch {
    return {};
  }
}

function isLoopback(hostname: string): boolean {
  return hostname === "localhost" || hostname.endsWith(".localhost") || hostname === "127.0.0.1" || hostname === "[::1]";
}

/**
 * Where a panel runs other than an install: `extension` when the browser
 * extension draws it in the reviewed page itself, where the page's address
 * can't say so.
 */
export type PanelSurface = "extension";

/**
 * A new thread's `madeWith` argument: `extension` when the panel's surface is
 * the browser extension's, only for backends that report `threadMadeWith`.
 * Every other panel is an install's, which backends assume.
 */
export function madeWithArg(deployment: Deployment, surface?: PanelSurface): { madeWith?: "extension" } {
  return deployment.threadMadeWith === true && surface === "extension" ? { madeWith: "extension" } : {};
}

function targetForBackend(deployment: Deployment, target: Target): Target {
  if (deployment.anchorTrigger === true || target?.clues?.portalDepth === undefined) return target;
  const { portalDepth: _omitted, ...clues } = target.clues;
  return { ...target, clues };
}

/**
 * Strips `anchor.trigger` and `clues.portalDepth` when talking to an older
 * backend that hasn't deployed the optional trigger/portal validators yet, so
 * creating comments never fails during staged rollouts.
 */
export function anchorForBackend(deployment: Deployment, anchor: Anchor): Anchor {
  if (deployment.anchorTrigger === true || anchor == null) return anchor;
  const target = targetForBackend(deployment, anchor.target);
  if (anchor.trigger === undefined && target === anchor.target) return anchor;
  const { trigger: _omitted, ...compatible } = anchor;
  return { ...compatible, target };
}

/** Strips `clues.portalDepth` on reattach for backends without `anchorTrigger`. */
export function locationForBackend(deployment: Deployment, location: TargetLocation): TargetLocation {
  if (deployment.anchorTrigger === true || location == null) return location;
  const target = targetForBackend(deployment, location.target);
  return target === location.target ? location : { ...location, target };
}

/**
 * Critiqs project IDs: a Convex document ID (lowercase letters and digits), or
 * a self-hosted server's (`p_` and 32 hex digits). Matches the CLI's pattern.
 */
export const PROJECT_ID_PATTERN = /^([a-z0-9]{16,64}|p_[0-9a-f]{32})$/;

/**
 * Public project status from `/critiqs/health?projectId=<id>`, including
 * `startupVisibility` when the project is publicly readable (`reviewAccess: "anyone"`)
 * or the caller is an authenticated member. Private (`organization`-only)
 * projects return `"unknown"` with no `startupVisibility` to anonymous callers.
 */
export async function readPublicProject(
  deployment: Pick<Deployment, "siteUrl">,
  projectId: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ status: "found" | "missing" | "unknown"; startupVisibility?: StartupVisibility }> {
  try {
    const response = await fetchFn(`${deployment.siteUrl}/critiqs/health?projectId=${encodeURIComponent(projectId)}`);
    if (!response.ok) return { status: "unknown" };
    const health = (await response.json()) as { project?: unknown; startupVisibility?: unknown };
    const status = health.project === "found" || health.project === "missing" ? health.project : "unknown";
    const startupVisibility = status === "found" ? parseStartupVisibility(health.startupVisibility) : undefined;
    return startupVisibility === undefined ? { status } : { status, startupVisibility };
  } catch {
    return { status: "unknown" };
  }
}

import { connectionOrigin, isWebSite, originLookupKeys, parseOnboardingAnswers, type SiteKey } from "@critiqs/core";
import { fail } from "./errors.ts";
import { countWithinAll } from "./limits.ts";
import { requireProject, requireUser } from "./operations.ts";
import { projectAccess } from "./organizations.ts";
import { installsOf } from "./installs.ts";
import { isProjectDeleted } from "./organizations.ts";
import { isProjectAddress } from "./project-addresses.ts";
import { formsOfSite, siteOf } from "./site-key.ts";
import { projectSiteOrigins } from "./sites.ts";
import type { Identity, ProjectChanges, ProjectRecord, SiteInstall, Store, UserChanges } from "./store.ts";

// Onboarding on the Critiqs website. The address check itself fetches from
// the network (`checkPrototypeAddress` in address-check.ts, Node only); this
// part runs in a transaction, before the fetch.

/** Address checks one person may run per hour. */
export const ADDRESS_CHECKS_PER_PERSON_PER_HOUR = 20;
/** Address checks one deployment runs per hour, for everyone together. */
export const ADDRESS_CHECKS_PER_HOUR = 500;

// Fixed UTC hours, like every other limit in Critiqs: checks on either side
// of an hour's edge count against different hours. The cap on checks running
// at once (`MAX_CONCURRENT_ADDRESS_CHECKS`) bounds peak load instead.
const HOUR_MS = 3_600_000;

/**
 * Counts one address check for the signed-in person, refusing with a `limit`
 * error past their hourly limit or the deployment's. A refusal counts
 * nothing: the error rolls the transaction back.
 */
export async function claimAddressCheck(store: Store, identity: Identity | null, now: number): Promise<void> {
  const user = await requireUser(store, identity);
  const hour = Math.floor(now / HOUR_MS);
  if (!(await countWithinAll(store, [[`addressChecks:user:${user._id}:${hour}`, ADDRESS_CHECKS_PER_PERSON_PER_HOUR]]))) {
    fail("limit", `You've checked ${ADDRESS_CHECKS_PER_PERSON_PER_HOUR} addresses this hour. Try again later, or skip this step.`);
  }
  if (!(await countWithinAll(store, [[`addressChecks:all:${hour}`, ADDRESS_CHECKS_PER_HOUR]]))) {
    fail("limit", "Critiqs is checking a lot of addresses right now. Try again in a few minutes, or skip this step.");
  }
}

/**
 * Saves onboarding's "About you" answers on the signed-in person. Values it
 * doesn't know are dropped, as if skipped, and a skipped answer leaves any
 * saved one as it is, so skipping saves nothing.
 */
export async function saveAboutYou(store: Store, identity: Identity | null, args: { role?: string; teamSize?: string }): Promise<void> {
  const user = await requireUser(store, identity);
  const { role, teamSize } = parseOnboardingAnswers(args);
  const changes: UserChanges = {
    ...(role === undefined || role === user.role ? {} : { role }),
    ...(teamSize === undefined || teamSize === user.teamSize ? {} : { teamSize }),
  };
  if (Object.keys(changes).length > 0) await store.users.patch(user._id, changes);
}

/**
 * How often one project's Connected record, and each of its sites' installs,
 * may be written: a report within this long of the recorded load changes
 * nothing, so however many reports arrive, a project's record and each site's
 * are written at most six times an hour.
 */
export const CONNECTION_WRITE_MS = 10 * 60_000;

/** The largest report body read: a project ID is far shorter. */
export const MAX_CONNECTION_REPORT_BYTES = 200;

/**
 * Records that Critiqs loaded on a page with this project's ID, for
 * onboarding's Connected: the latest load from the project's own address,
 * with that page's origin as its browser sent it. The installed component
 * reports it on its own, before anyone signs in, so it takes no identity and
 * answers the same whether or not the project exists. A report counts only
 * when its origin is the project's review address or matches its address
 * list (`isProjectAddress`, the matching the extension's lookup uses), so a
 * stranger who knows the ID can claim nothing but an address the owners
 * listed, and the next real load replaces a wrong record. The extension's
 * panel, a page that names no origin, and a developer's own computer don't
 * count. At most one write per `CONNECTION_WRITE_MS`, and nothing is ever
 * inserted, so reports can't grow any table.
 *
 * A load on one of the project's sites (`projectSiteOrigins`: the review
 * address's origin or an exact site on its list, `www.` and the bare host
 * as one) also records the site's install (`recordedInstalls`), so
 * `projects:sites` says where Critiqs is installed. Each site has its own
 * `CONNECTION_WRITE_MS`, and the list keeps one entry per current site, so it
 * never grows past the project's sites. A project connected before installs
 * per site has its one load in the Connected record (`installsOf`): the
 * report that first writes installs, or replaces that record, carries it in.
 *
 * What a report costs, beyond reading the project: an https origin off the
 * list makes at most two indexed lookups (`inProject`) for its site's forms,
 * on top of Connected's own check (`isProjectAddress`, at most two more, and
 * none within `CONNECTION_WRITE_MS` of the last record): at most two per
 * report within that window, four outside it. A local address, a shared
 * build, or plain http makes only Connected's. None reads the whole list.
 */
export async function reportConnected(store: Store, args: { projectId: string; origin: string | null }, now: number): Promise<void> {
  const report = connectionReport(args.projectId, args.origin);
  const id = report === null ? null : store.normalizeId("projects", report.projectId);
  if (report === null || id === null) return;
  const project = await store.projects.get(id);
  if (project === null || isProjectDeleted(project)) return;
  const changes: ProjectChanges = {};
  if ((project.connectedAt === undefined || now >= project.connectedAt + CONNECTION_WRITE_MS) && (await isProjectAddress(store, project, report.origin))) {
    changes.connection = { at: now, origin: report.origin };
  }
  const installs = await recordedInstalls(store, project, report.origin, now);
  if (installs !== null) changes.installs = installs;
  // A load that replaces an older Critiqs's Connected record, its one install, moves that install to the list first.
  else if (changes.connection !== undefined && project.installs === undefined && installsOf(project).length > 0) changes.installs = installsOf(project);
  if (Object.keys(changes).length > 0) await store.projects.patch(project._id, changes);
}

/**
 * The project's installs with a load on `origin`'s site at `now`, or null to
 * record nothing. Only an https origin can be a site, so a load on a local
 * address, a shared build, or plain http reads nothing; nor does a load
 * within `CONNECTION_WRITE_MS` of the site's last. Otherwise one indexed read
 * per form of the site (`www.` or not, so at most two) finds whether the
 * project lists it, unless it is the review address's, so a stranger's origin
 * never reads the address list; a listed site reads the list once, to keep
 * only current sites' installs.
 */
async function recordedInstalls(store: Store, project: ProjectRecord, origin: string, now: number): Promise<SiteInstall[] | null> {
  const site = siteOf(origin);
  if (!isWebSite(site)) return null;
  const known = installsOf(project);
  const last = known.find((install) => install.site === site);
  if (last !== undefined && now < last.at + CONNECTION_WRITE_MS) return null;
  if (!(await namesSite(store, project, site))) return null;
  const sites = await projectSiteOrigins(store, project);
  const listed = sites.get(site);
  // A list row from before the project moved to another organization speaks for it no more than for Connected.
  if (listed === undefined || !(listed.primary || listed.rows.some((row) => row.organizationId === project.organizationId))) return null;
  return [...known.filter((install) => install.site !== site && sites.has(install.site)), { site, at: now }];
}

/** Whether the review address or an exact row of the list is on `site` (an https site key), in either form. */
async function namesSite(store: Store, project: ProjectRecord, site: SiteKey): Promise<boolean> {
  if (project.reviewUrl !== undefined && siteOf(project.reviewUrl) === site) return true;
  // Its `www.` form too, unless that is a site of its own (before a public suffix).
  for (const form of formsOfSite(site)) {
    if ((await store.projectAddresses.inProject(project._id, form)).some((row) => row.key === form && row.organizationId === project.organizationId)) return true;
  }
  return false;
}

/** Longest project ID a report may name; real ones on either backend are far shorter. */
const MAX_REPORTED_ID = 64;

/**
 * A Connected report as the route receives it (the body, the browser's
 * `Origin`), or null when it can't count whatever the project: no origin, one
 * that isn't a web page's (`chrome-extension:`, `file:`, `null`), one written
 * differently than browsers send it, or a body that can't be a project ID.
 * Routes check this before calling anything that reads, so a report like that
 * costs nothing further; one that passes costs what `reportConnected` says.
 * The origin is the canonical one the lookup compares (`originLookupKeys`): a
 * host's final dot dropped, as the record keeps it.
 */
export function connectionReport(body: string, origin: string | null): { projectId: string; origin: string } | null {
  const projectId = body.trim();
  if (projectId === "" || projectId.length > MAX_REPORTED_ID || !/^[A-Za-z0-9_]+$/.test(projectId)) return null;
  const sent = connectionOrigin(origin);
  const canonical = sent === null ? null : (originLookupKeys(sent)?.origin ?? null);
  return canonical === null ? null : { projectId, origin: canonical };
}

/** Clears a project's Connected record and its sites' installs, for the people who manage it; the next load from its own address records it again. */
export async function clearConnected(store: Store, identity: Identity | null, args: { projectId: string }): Promise<void> {
  const user = await requireUser(store, identity);
  const project = await requireProject(store, user, args.projectId);
  if ((await projectAccess(store, project, user._id)) !== "manage") fail("forbidden", "Only the people who manage this project can clear Connected.");
  if (project.connectedAt !== undefined || project.installs !== undefined) await store.projects.patch(project._id, { connection: null, installs: null });
}

/**
 * The Connected record a thread from before Connected stands for: it was
 * left with Critiqs installed, so the project was connected when it was
 * made, on the origin of the page it was left on. For backends' one-off
 * upgrade of projects that already have threads.
 */
export function connectionFromThread(thread: { createdAt: number; pageUrl: string }): { at: number; origin: string | null } {
  let origin: string | null = null;
  try {
    origin = connectionOrigin(new URL(thread.pageUrl).origin);
  } catch {
    // A page address that can't be read still shows the project was installed, just not where.
  }
  return { at: thread.createdAt, origin };
}

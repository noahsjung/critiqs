import {
  type AddressNote,
  isPublicSuffix,
  type ManageableProjects,
  MAX_MANAGEABLE_PROJECTS,
  MAX_PROJECT_ADDRESSES,
  MAX_SITE_NAME_LENGTH,
  originLookupKeys,
  parseProjectAddress,
  patternMatches,
  type ProjectAddressEntry,
  type ProjectLookup,
  type SiteLookup,
} from "@critiqs/core";
import { fail } from "./errors.ts";
import { currentReviewer, projectInfo, requireProject, requireUser } from "./operations.ts";
import { adoptProject, canReview, effectiveProjectScope, inProjectTeam, projectAccess } from "./organizations.ts";
import { siteForms } from "./site-key.ts";
import { type SiteOptions, siteOrigin } from "./sites.ts";
import type { Identity, ProjectAddressRecord, ProjectRecord, Store } from "./store.ts";

// Address lists, and the browser extension's project lookup. The extension
// has no project ID in the page, so it finds the project by the page's origin,
// searching only projects the person can already reach: those in
// organizations they belong to, and those they opened through an install.
// Lists aren't unique across Critiqs, and nothing tells anyone whether
// another project lists an origin.

/** Organizations the lookup searches for one person. */
const MAX_ORGANIZATIONS_SEARCHED = 100;
/**
 * Addresses read for one key in one organization: few for an exact origin,
 * where the first matches are enough; more for a pattern key, which many
 * projects' patterns may share. With the limits above, one lookup (two exact
 * forms of a site and a pattern key) reads at most about 20,000 addresses,
 * under Convex's 32,000 documents a transaction.
 */
const MAX_EXACT_ROWS = 50;
const MAX_PATTERN_ROWS = 100;
/** Projects the lookup offers to choose from. */
export const MAX_LOOKUP_CHOICES = 20;
/** Matches checked in full, so one lookup stays within a transaction's reads however many projects list an origin. */
const MAX_CANDIDATES = 50;
/**
 * Organizations the manageable list and the workspace read. A membership
 * where the person manages nothing costs one indexed read that returns
 * nothing, so this can be far above what the lookup searches.
 */
export const MAX_MEMBERSHIPS_LISTED = 500;

const OWNERS_ONLY = "Only the project's owners can change or see its address list.";

/**
 * Replaces a project's address list with `addresses`, normalized, and returns
 * it. Only the project's owners may. Two projects may list the same origin.
 */
export async function setProjectAddresses(
  store: Store,
  identity: Identity | null,
  args: { projectId: string; addresses: string[] },
): Promise<string[]> {
  const project = await managedProject(store, identity, args.projectId);
  if (args.addresses.length > MAX_PROJECT_ADDRESSES) fail("invalid", TOO_MANY);
  const current = await listed(store, project._id);
  const next: ListedAddress[] = [];
  for (const value of args.addresses) {
    const parsed = listedAddress(value);
    // An address that stays keeps the name its owners gave it and whether it is hidden.
    const kept = current.find((row) => row.address === parsed.address);
    if (!next.some((known) => known.address === parsed.address)) next.push(kept ?? parsed);
  }
  return await saveList(store, project, next);
}

/**
 * Adds one address to a project's list, normalized, and returns the list. One
 * transaction reads and writes the list, so people adding at the same time
 * keep every address. An address already listed changes nothing. Only the
 * project's owners may.
 */
export async function addProjectAddress(
  store: Store,
  identity: Identity | null,
  args: { projectId: string; address: string },
): Promise<string[]> {
  const project = await managedProject(store, identity, args.projectId);
  const added = listedAddress(args.address);
  const current = await listed(store, project._id);
  if (current.some((row) => row.address === added.address)) return current.map((row) => row.address);
  if (current.length >= MAX_PROJECT_ADDRESSES) fail("invalid", TOO_MANY);
  return await saveList(store, project, [...current, added]);
}

/**
 * Removes one address from a project's list, matched once normalized, and
 * returns the list. An address not listed changes nothing. Only the project's
 * owners may.
 */
export async function removeProjectAddress(
  store: Store,
  identity: Identity | null,
  args: { projectId: string; address: string },
): Promise<string[]> {
  const project = await managedProject(store, identity, args.projectId);
  const removed = parsedAddress(args.address);
  const current = await listed(store, project._id);
  if (!current.some((row) => row.address === removed.address)) return current.map((row) => row.address);
  return await saveList(store, project, current.filter((row) => row.address !== removed.address));
}

/** An address as a list holds it: normalized, with the key the lookup searches by, and its owners' name and choice to hide it. */
type ListedAddress = Pick<ProjectAddressRecord, "address" | "key" | "name" | "hidden">;

const TOO_MANY = `A project can list up to ${MAX_PROJECT_ADDRESSES} addresses.`;

/** An address a project may list now: well formed, and not too broad (`addressRefusal`). */
function listedAddress(value: string): ListedAddress {
  const parsed = parsedAddress(value);
  const refusal = addressRefusal(parsed.address);
  if (refusal !== null) fail("invalid", refusal);
  return parsed;
}

/** An address as typed, normalized, without the shared-domain rule: removing one listed before that rule must still work. */
function parsedAddress(value: string): ListedAddress {
  const parsed = parseProjectAddress(value);
  if ("error" in parsed) fail("invalid", parsed.error);
  return { address: parsed.address, key: parsed.key };
}

/**
 * Letters and digits a pattern needs beside its `*` when the rest of its host
 * is a shared domain: with fewer, as in `https://*a.vercel.app` or
 * `https://*-app.vercel.app`, it matches many unrelated people's sites.
 */
export const MIN_NAME_BESIDE_WILDCARD = 4;

/**
 * Whether a normalized address is too broad to list, and over which shared
 * domain: a pattern whose leftmost label sits on a shared domain, such as
 * `vercel.app`, `github.io`, or `co.uk` (`isPublicSuffix`: the Public Suffix
 * List with its private section, and a supplement), with its `*` alone or
 * beside fewer than `MIN_NAME_BESIDE_WILDCARD` letters and digits. A `*`
 * beside a site's own name, as in `https://*-acme.vercel.app`, and a pattern
 * under a site's own domain, as in `https://*.acme.com`, are fine. The one
 * place that decides it: adding refuses these (`addressRefusal`), patterns
 * listed before the rule match nothing (`listedMatch`), and owners are told
 * why (`getProjectAddressNotes`).
 */
function tooBroad(address: string): { shared: string; whole: boolean } | null {
  const host = address.slice(address.indexOf("//") + 2).replace(/:\d+$/, "");
  const [first, ...rest] = host.split(".");
  const shared = rest.join(".");
  if (!first!.includes("*") || !isPublicSuffix(shared)) return null;
  if (first === "*") return { shared, whole: true };
  return first!.replace(/[^a-z0-9]/g, "").length < MIN_NAME_BESIDE_WILDCARD ? { shared, whole: false } : null;
}

const covers = ({ shared, whole }: { shared: string; whole: boolean }) =>
  `${whole ? "every site" : "too many sites"} on ${shared}, a domain shared by many sites, so it could match someone else's`;
const better = ({ shared, whole }: { shared: string; whole: boolean }) =>
  whole
    ? `Put * beside your site's own name, such as https://*-acme.${shared}, or use your own domain, such as https://*.acme.com.`
    : `Put at least ${MIN_NAME_BESIDE_WILDCARD} letters or digits of your site's own name beside the *, such as https://*-acme.${shared}.`;

/** Why an address can't be listed (`tooBroad`), or null when it can. */
export function addressRefusal(address: string): string | null {
  const broad = tooBroad(address);
  return broad === null ? null : `${JSON.stringify(address)} matches ${covers(broad)}. ${better(broad)}`;
}

/**
 * The addresses in a project's list that match no site now, for its owners:
 * patterns listed before the rule that refuses them, each saying why and what
 * to do. Empty for a list with none.
 */
export async function getProjectAddressNotes(store: Store, identity: Identity | null, args: { projectId: string }): Promise<AddressNote[]> {
  const notes: AddressNote[] = [];
  for (const address of await getProjectAddresses(store, identity, args)) {
    const broad = tooBroad(address);
    if (broad !== null) notes.push({ address, note: `This matches no site now: it would match ${covers(broad)}. Remove it. ${better(broad)}` });
  }
  return notes;
}

async function listed(store: Store, projectId: string): Promise<ListedAddress[]> {
  return (await store.projectAddresses.forProject(projectId, MAX_PROJECT_ADDRESSES)).map(({ address, key, name, hidden }) => ({
    address,
    key,
    ...(name === undefined ? {} : { name }),
    ...(hidden === true ? { hidden } : {}),
  }));
}

/** The project, for someone who may change its address list: its owners, as `projectAccess` decides. */
async function managedProject(store: Store, identity: Identity | null, projectId: string): Promise<ProjectRecord> {
  const user = await requireUser(store, identity);
  const project = await requireProject(store, user, projectId);
  if ((await projectAccess(store, project, user._id)) !== "manage") fail("forbidden", OWNERS_ONLY);
  return project;
}

/**
 * Saves a project's list as `next`, in order, and returns it. Rows already in
 * their place are kept, so adding an address writes one row.
 */
async function saveList(store: Store, saved: ProjectRecord, next: ListedAddress[]): Promise<string[]> {
  let project = saved;
  // The lookup searches by organization, so a project from before organizations moves into its creator's first.
  if (project.organizationId === undefined) {
    await adoptProject(store, project._id, Date.now());
    project = (await store.projects.get(project._id)) ?? project;
  }
  const organizationId = project.organizationId;
  if (organizationId === undefined) fail("unavailable", "This project can't list addresses yet. Try again later.");
  const current = await store.projectAddresses.forProject(project._id, MAX_PROJECT_ADDRESSES);
  const inPlace = (index: number) => {
    const row = current[index];
    return row !== undefined && row.address === next[index]?.address && row.organizationId === organizationId && row.position === index;
  };
  for (const [index, row] of current.entries()) if (!inPlace(index)) await store.projectAddresses.delete(row._id);
  for (const [position, row] of next.entries()) {
    if (!inPlace(position)) await store.projectAddresses.insert({ ...row, projectId: project._id, organizationId, position });
  }
  return next.map((row) => row.address);
}

/**
 * The projects whose address lists the signed-in person may change, by name:
 * every project in an organization they're an admin of, and the projects they
 * created while still a member, as `projectAccess` decides for
 * `setProjectAddresses`. The extension's "Add to a project" offers these.
 */
export async function listManageableProjects(store: Store, identity: Identity | null): Promise<ManageableProjects> {
  const { user } = await currentReviewer(store, identity);
  if (user === null) return { projects: [], complete: true };
  const found = new Map<string, ProjectRecord>();
  // Reading one more than is returned tells whether there may be more.
  const full = () => found.size > MAX_MANAGEABLE_PROJECTS;
  let complete = true;
  const memberships = await store.memberships.forUser(user._id, MAX_MEMBERSHIPS_LISTED + 1);
  if (memberships.length > MAX_MEMBERSHIPS_LISTED) complete = false;
  // Each read returns only projects the person manages: all of an organization's for its admins, and a member's own.
  for (const membership of memberships.slice(0, MAX_MEMBERSHIPS_LISTED)) {
    if (full()) break;
    const limit = MAX_MANAGEABLE_PROJECTS + 1 - found.size;
    const projects = membership.role === "admin"
      ? await store.projects.inOrganization(membership.organizationId, limit)
      : (await store.projects.withMembership(membership.organizationId, user._id, {
          scope: effectiveProjectScope(membership), creatorOnly: true, limit,
        })).map(({ project }) => project);
    for (const project of projects) found.set(project._id, project);
  }
  // Projects they created before organizations, until the backfill moves them into one.
  if (!full()) {
    for (const project of await store.projects.createdIn(user._id, null, MAX_MANAGEABLE_PROJECTS + 1)) {
      if ((await projectAccess(store, project, user._id)) === "manage") found.set(project._id, project);
    }
  }
  if (full()) complete = false;
  const projects = [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || (a._id < b._id ? -1 : 1)).slice(0, MAX_MANAGEABLE_PROJECTS);
  return { projects: await Promise.all(projects.map((project) => projectInfo(store, project, user._id))), complete };
}

/** A project's address list, for its owners. */
export async function getProjectAddresses(store: Store, identity: Identity | null, args: { projectId: string }): Promise<string[]> {
  const { user } = await currentReviewer(store, identity);
  const project = await requireProject(store, user, args.projectId);
  if ((await projectAccess(store, project, user?._id ?? null)) !== "manage") fail("forbidden", OWNERS_ONLY);
  return (await store.projectAddresses.forProject(project._id, MAX_PROJECT_ADDRESSES)).map((row) => row.address);
}

/**
 * A project's address list as its owners set it up (`projects:addressEntries`):
 * each address with the name they gave it, whether Open review leaves it out,
 * whether it is a site that can have either (`siteOrigin`), and, for a site,
 * every origin of the site it is on (`siteForms`), as `projects:sites` says.
 */
export async function getProjectAddressEntries(
  store: Store,
  identity: Identity | null,
  args: { projectId: string },
  options: Pick<SiteOptions, "refusedHosts"> = {},
): Promise<ProjectAddressEntry[]> {
  const { user } = await currentReviewer(store, identity);
  const project = await requireProject(store, user, args.projectId);
  if ((await projectAccess(store, project, user?._id ?? null)) !== "manage") fail("forbidden", OWNERS_ONLY);
  return (await store.projectAddresses.forProject(project._id, MAX_PROJECT_ADDRESSES)).map((row) => entryOf(row, options.refusedHosts));
}

function entryOf(row: ProjectAddressRecord, refusedHosts: readonly string[] = []): ProjectAddressEntry {
  const origin = siteOrigin(row.address, refusedHosts);
  return { address: row.address, name: row.name ?? null, hidden: row.hidden === true, site: origin !== null, ...(origin === null ? {} : { forms: siteForms(origin) }) };
}

/**
 * Names a site on a project's address list and sets whether Open review
 * leaves it out (`projects:updateAddress`); returns the address as setup
 * shows it. The name is trimmed, and an empty one clears it. Only the
 * project's owners may, and only for a site already on the list.
 */
export async function updateProjectAddress(
  store: Store,
  identity: Identity | null,
  args: { projectId: string; address: string; name: string | null; hidden: boolean },
  options: Pick<SiteOptions, "refusedHosts"> = {},
): Promise<ProjectAddressEntry> {
  const project = await managedProject(store, identity, args.projectId);
  const { address } = parsedAddress(args.address);
  const name = args.name?.trim() ?? "";
  if (name.length > MAX_SITE_NAME_LENGTH) fail("invalid", `A site's name can have at most ${MAX_SITE_NAME_LENGTH} characters.`);
  // A name is one line of text people read: no control characters, line breaks, or tabs.
  if (/\p{Cc}/u.test(name)) fail("invalid", "A site's name can't have line breaks, tabs, or other control characters.");
  const row = (await store.projectAddresses.forProject(project._id, MAX_PROJECT_ADDRESSES)).find((listed) => listed.address === address);
  if (row === undefined) fail("invalid", `${JSON.stringify(address)} isn't on this project's address list. Add it first.`);
  if (siteOrigin(address, options.refusedHosts) === null) {
    fail("invalid", "Only a public https:// address, such as https://acme-proto.vercel.app, can have a name or be hidden.");
  }
  const changes = { name: name === "" ? null : name, hidden: args.hidden };
  await store.projectAddresses.patch(row._id, changes);
  return entryOf({ ...row, ...(changes.name === null ? { name: undefined } : { name: changes.name }), hidden: changes.hidden }, options.refusedHosts);
}

/**
 * Compatibility no-op for older components that still call `recordProjectOpened`.
 * Extension project discovery searches only organizations the signed-in person
 * belongs to, never projects merely opened by outsiders.
 */
export async function recordProjectOpened(store: Store, identity: Identity | null, args: { projectId: string }): Promise<void> {
  const user = await requireUser(store, identity);
  await requireProject(store, user, args.projectId);
}

/**
 * The browser extension's project lookup: the projects whose address lists
 * match a page's origin, among those the signed-in person can reach. An exact
 * origin wins over a pattern. An origin many unrelated projects may use, such
 * as `http://localhost:5173`, always asks which project, even for one match.
 * A match the person can't reach answers exactly as an origin no project
 * lists does. Remembering the person's choice for an origin is the
 * extension's: the same `localhost` address is a different app on each
 * computer.
 */
export async function findProjectsForOrigin(store: Store, identity: Identity | null, args: { origin: string }): Promise<ProjectLookup> {
  const keys = originLookupKeys(args.origin);
  return await lookupProjects(store, identity, keys, keys === null ? [] : [keys.origin]);
}

/**
 * The website's lookup for a pasted link (`projects:findForSite`): as
 * `findProjectsForOrigin`, with every form of the origin's site (`siteForms`:
 * `acme.com` and `www.acme.com`, never `github.io` for `www.github.io`) listed
 * exactly counting as the origin itself, and those forms in `forms` so the
 * website matches its projects' review addresses the same way. Patterns match
 * the origin itself only.
 */
export async function findProjectsForSite(store: Store, identity: Identity | null, args: { origin: string }): Promise<SiteLookup> {
  const keys = originLookupKeys(args.origin);
  const forms = keys === null ? [] : siteForms(keys.origin).flatMap((form) => originLookupKeys(form)?.origin ?? []);
  return { ...(await lookupProjects(store, identity, keys, forms)), forms };
}

/** The projects listing one of `forms` exactly, or else matching `keys.origin` by a pattern, that the person can reach. */
async function lookupProjects(store: Store, identity: Identity | null, keys: OriginKeys | null, forms: readonly string[]): Promise<ProjectLookup> {
  const { user } = await currentReviewer(store, identity);
  // Someone with no record yet belongs to no organization.
  if (user === null || keys === null) return { status: "none" };

  const exact = new Map<string, ProjectAddressRecord>();
  const patterns = new Map<string, ProjectAddressRecord>();
  const collect = (rows: ProjectAddressRecord[]) => {
    for (const row of rows) {
      const match = forms.includes(row.key) ? "exact" : listedMatch(row, keys);
      if (match === "exact") exact.set(row.projectId, row);
      else if (match === "pattern") patterns.set(row.projectId, row);
    }
  };
  const searchKeys: [string, number][] = forms.map((form) => [form, MAX_EXACT_ROWS]);
  if (keys.patternKey !== null) searchKeys.push([keys.patternKey, MAX_PATTERN_ROWS]);
  // Whether a read stopped at its limit, so a match may be missing and one match can't be trusted to be the only one.
  let partial = false;
  for (const membership of await store.memberships.forUser(user._id, MAX_ORGANIZATIONS_SEARCHED)) {
    for (const [key, limit] of searchKeys) {
      const rows = await store.projectAddresses.inOrganization(membership.organizationId, key, limit);
      if (rows.length >= limit) partial = true;
      collect(rows);
    }
  }

  // Each candidate is checked again here, the one place that decides who may find a project.
  // An exact origin wins over a pattern, except on an ambiguous origin, where every match is a choice.
  const tiers = keys.ambiguous ? [new Map([...patterns, ...exact])] : [exact, patterns];
  const found: ProjectRecord[] = [];
  for (const rows of tiers) {
    if (rows.size > MAX_CANDIDATES) partial = true;
    for (const row of [...rows.values()].slice(0, MAX_CANDIDATES)) {
      const project = await store.projects.get(row.projectId);
      const how = project === null ? null : await mayFind(store, project, row, user._id);
      if (how === null) continue;
      found.push(project!);
    }
    if (found.length > 0) break;
  }
  if (found.length === 0) return { status: "none" };
  found.sort((a, b) => a.name.localeCompare(b.name) || (a._id < b._id ? -1 : 1));
  const projects = await Promise.all(found.slice(0, MAX_LOOKUP_CHOICES).map((project) => projectInfo(store, project, user._id)));
  return projects.length === 1 && !keys.ambiguous && !partial ? { status: "found", project: projects[0]! } : { status: "choose", projects };
}

/** What the lookup searches for a page's origin (`originLookupKeys`). */
type OriginKeys = NonNullable<ReturnType<typeof originLookupKeys>>;

/**
 * How a listed address matches a page's origin: as the origin itself, by its
 * pattern, or not at all. The one place that decides it, for the extension's
 * lookup and for Connected.
 */
export function listedMatch(row: Pick<ProjectAddressRecord, "address" | "key">, keys: OriginKeys): "exact" | "pattern" | null {
  if (row.key === keys.origin) return "exact";
  // A pattern too broad to list now (`tooBroad`), listed before it was refused, hands out nothing.
  return patternMatches(row.address, keys.origin) && tooBroad(row.address) === null ? "pattern" : null;
}

/**
 * Whether a page's origin is the project's own address: its review address's
 * origin, or an address its list matches (`listedMatch`).
 */
export async function isProjectAddress(store: Store, project: ProjectRecord, origin: string): Promise<boolean> {
  const keys = originLookupKeys(origin);
  if (keys === null) return false;
  if (project.reviewUrl !== undefined && reviewOrigin(project.reviewUrl) === keys.origin) return true;
  for (const key of [keys.origin, keys.patternKey]) {
    if (key === null) continue;
    for (const row of await store.projectAddresses.inProject(project._id, key)) if (isCurrent(project, row) && listedMatch(row, keys) !== null) return true;
  }
  return false;
}

/**
 * Whether a project's list holds `origin` itself, as a current row: what a
 * review link's address, and the origins it reads from, need. A pattern that
 * matches the origin doesn't count. Decided by `listedMatch` and `isCurrent`,
 * as for the lookup and Connected.
 */
export function listsOrigin(project: Pick<ProjectRecord, "organizationId">, row: Pick<ProjectAddressRecord, "address" | "key" | "organizationId">, origin: string): boolean {
  const keys = originLookupKeys(origin);
  return keys !== null && isCurrent(project, row) && listedMatch(row, keys) === "exact";
}

/**
 * Whether a listed address still speaks for its project: a row from before
 * the project's organization changed is stale, and counts for neither the
 * lookup, Connected, nor a review link until the list is saved again.
 */
function isCurrent(project: Pick<ProjectRecord, "organizationId">, row: Pick<ProjectAddressRecord, "organizationId">): boolean {
  return project.organizationId === row.organizationId;
}

function reviewOrigin(reviewUrl: string): string | null {
  try {
    return originLookupKeys(new URL(reviewUrl).origin)?.origin ?? null;
  } catch {
    return null;
  }
}

/**
 * How the lookup may return a project whose address matched: only when the
 * person belongs to the organization that owns it; null when it may not.
 * A project limited to its organization is found only by someone who may
 * still review it, so one the person may no longer review isn't found.
 */
async function mayFind(store: Store, project: ProjectRecord, row: ProjectAddressRecord, userId: string): Promise<"member" | null> {
  if (!isCurrent(project, row)) return null;
  if (!(await canReview(store, project, userId))) return null;
  return (await inProjectTeam(store, project, userId)) ? "member" : null;
}

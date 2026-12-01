import { isWebSite } from "@critiqs/core";
import { siteOf } from "./site-key.ts";
import type { ProjectRecord, SiteInstall } from "./store.ts";

// Where Critiqs is installed: when it last loaded on each of a project's
// sites, as `projects:sites` and the thread page say it. Recorded by
// `reportConnected` (onboarding.ts).

/** How long after Critiqs last loaded on a site it still counts as installed there. */
export const INSTALLED_MS = 30 * 24 * 3_600_000;

/**
 * When Critiqs last loaded on each site of `project`, by site key
 * (`siteOf`, so `www.` and the bare host are one): its installs per site,
 * and its Connected record's origin, the latest load from one of its own
 * addresses, which is all a project connected before installs per site has.
 */
export function siteLoads(project: Pick<ProjectRecord, "installs" | "connectedAt" | "connectedOrigin">): Map<string, number> {
  const loads = new Map<string, number>();
  const record = (site: string | null, at: number) => {
    if (site !== null && at > (loads.get(site) ?? -Infinity)) loads.set(site, at);
  };
  for (const install of project.installs ?? []) record(install.site, install.at);
  if (project.connectedAt !== undefined && project.connectedOrigin !== undefined) record(siteOf(project.connectedOrigin), project.connectedAt);
  return loads;
}

/**
 * The installs a report builds on: the project's own, or, for a project
 * connected before installs per site, its Connected record's load as its one
 * install, so the report that first writes installs, or replaces that record,
 * keeps the load instead of dropping the only record of it.
 */
export function installsOf(project: Pick<ProjectRecord, "installs" | "connectedAt" | "connectedOrigin">): SiteInstall[] {
  if (project.installs !== undefined) return project.installs;
  const site = project.connectedOrigin === undefined ? null : siteOf(project.connectedOrigin);
  return project.connectedAt === undefined || !isWebSite(site) ? [] : [{ site, at: project.connectedAt }];
}

/** Whether Critiqs loaded on `site` (a site key) within `INSTALLED_MS` of `now`. */
export function installedOn(loads: ReadonlyMap<string, number>, site: string | null, now: number): boolean {
  const at = site === null ? undefined : loads.get(site);
  return at !== undefined && now - at < INSTALLED_MS;
}

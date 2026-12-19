import type { ProjectSite } from "@critiqs/core";
import { siteName } from "../projects.ts";

/** The project's sites on one line: each by name, the default and those with Critiqs installed marked. */
export function SiteLine({
  sites,
  label = "Sites",
  defaultLabel = "Default",
  installedLabel = "Installed",
}: {
  sites: readonly ProjectSite[];
  label?: string;
  defaultLabel?: string;
  installedLabel?: string;
}) {
  return (
    <span className="project-sites" aria-label={label}>
      {sites.map((site) => (
        <span key={site.origin} className="project-site">
          {siteName(site)}
          {site.primary && <span className="site-default">{defaultLabel}</span>}
          {site.installed === true && <span className="site-default site-installed">{installedLabel}</span>}
        </span>
      ))}
    </span>
  );
}

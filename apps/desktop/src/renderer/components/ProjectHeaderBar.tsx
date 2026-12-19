import { FolderIcon, rowSites, SiteLine } from "@critiqs/workspace-ui";
import type { DesktopPluginRegistry, DesktopSlotContext } from "../../shared/slots.ts";
import type { UnifiedProject } from "../../shared/types.ts";
import { folderBasename } from "../format.ts";

export interface ProjectHeaderBarProps {
  project: UnifiedProject;
  plugins?: DesktopPluginRegistry;
  slotContext: DesktopSlotContext;
  onOpenLinkFolder(projectId: string): void;
  onOpenPreviewUrl(url: string): void;
}

/** Compact project context bar shown directly beneath the browser toolbar when a project is active. */
export function ProjectHeaderBar({
  project,
  plugins,
  slotContext,
  onOpenLinkFolder,
  onOpenPreviewUrl,
}: ProjectHeaderBarProps) {
  const doctorBadge = plugins?.workflows?.renderDoctorBadge?.(slotContext, project);
  const devServerTrigger = plugins?.workflows?.renderDevServerTrigger?.(slotContext);
  const fixWithAgentAction = plugins?.localAi?.renderFixWithAgentAction?.(slotContext);

  const cloudSites = project.source === "cloud" && project.sites ? project.sites : null;
  const resolvedSites =
    cloudSites !== null && cloudSites.length > 0
      ? rowSites({ reviewUrl: project.reviewUrl }, cloudSites)
      : null;

  return (
    <div className="project-header" data-testid="project-header">
      <div className="project-header-main">
        <span className="project-header-name">{project.name}</span>
        <span className={`status-pill compact ${project.source === "cloud" ? "cloud" : "local"}`}>
          {project.source === "cloud" ? "Cloud" : "Local SQLite"}
        </span>
        {doctorBadge}
        <button
          type="button"
          className="project-header-folder"
          title={project.localFolderPath ?? "Link a local project folder"}
          onClick={() => onOpenLinkFolder(project.id)}
        >
          <FolderIcon />
          <span>{project.localFolderPath ? folderBasename(project.localFolderPath) : "Link folder…"}</span>
        </button>
        {cloudSites !== null && cloudSites.length > 0 && <SiteLine sites={cloudSites} />}
        {resolvedSites?.button && (
          <button
            type="button"
            className="btn ghost tiny"
            onClick={() => onOpenPreviewUrl(resolvedSites.button!.url.href)}
          >
            Open site
          </button>
        )}
      </div>
      <div className="project-header-actions">
        {devServerTrigger !== undefined && <span data-slot="dev-server-trigger">{devServerTrigger}</span>}
        {fixWithAgentAction !== undefined && <span data-slot="fix-with-agent">{fixWithAgentAction}</span>}
      </div>
    </div>
  );
}

import type { OrganizationSummary } from "@critiqs/core";
import {
  ALL_ORGANIZATIONS,
  filterWorkspaceProjects,
  FolderIcon,
  formatProjectActivity,
  groupProjectsByOrganization,
  hostOf,
  MoreIcon,
  PlusIcon,
  ProjectThumbnail,
  type RowAction,
  RowMenu,
  TrashIcon,
  WorkspaceProjectItem,
  WrenchIcon,
} from "@critiqs/workspace-ui";
import { useMemo, useState } from "react";
import type { DesktopPluginRegistry, DesktopSlotContext } from "../../shared/slots.ts";
import type { DesktopAuthState, UnifiedProject } from "../../shared/types.ts";
import { folderBasename, projectDisplayUrl } from "../format.ts";

function CritiqsMark() {
  return (
    <svg className="sidebar-logo" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 2a10 10 0 1 1 0 20H4a2 2 0 0 1-2-2v-8A10 10 0 0 1 12 2Z" fill="#0d63f3" />
      <circle cx="12" cy="12" r="3.5" fill="#fff" />
    </svg>
  );
}

export interface SidebarProps {
  auth: DesktopAuthState;
  projects: readonly UnifiedProject[];
  organizations: readonly OrganizationSummary[];
  selectedProjectId: string | null;
  cloudLoading: boolean;
  cloudError: string | null;
  plugins?: DesktopPluginRegistry;
  slotContext: DesktopSlotContext;
  onSelectProject(projectId: string): void;
  onOpenSignIn(): void;
  onSignOut(): void;
  onOpenCreateLocal(): void;
  onOpenLinkFolder(projectId: string): void;
  onDeleteLocalProject(projectId: string): void;
}

/** Unified Cloud + Local SQLite project sidebar built from `@critiqs/workspace-ui`. */
export function Sidebar({
  auth,
  projects,
  organizations,
  selectedProjectId,
  cloudLoading,
  cloudError,
  plugins,
  slotContext,
  onSelectProject,
  onOpenSignIn,
  onSignOut,
  onOpenCreateLocal,
  onOpenLinkFolder,
  onDeleteLocalProject,
}: SidebarProps) {
  const [search, setSearch] = useState("");
  const [organizationFilter, setOrganizationFilter] = useState<string>(ALL_ORGANIZATIONS);

  const cloudProjects = useMemo(
    () => projects.filter((project) => project.source === "cloud"),
    [projects],
  );
  const localProjects = useMemo(
    () => projects.filter((project) => project.source === "local"),
    [projects],
  );

  const filteredCloud = useMemo(
    () => filterWorkspaceProjects(cloudProjects, { organization: organizationFilter, search }),
    [cloudProjects, organizationFilter, search],
  );
  const filteredLocal = useMemo(
    () => filterWorkspaceProjects(localProjects, { search }),
    [localProjects, search],
  );

  const groupedCloud = useMemo(() => {
    if (organizations.length > 1 && organizationFilter === ALL_ORGANIZATIONS) {
      return groupProjectsByOrganization(filteredCloud, organizations, "Other projects");
    }
    return null;
  }, [filteredCloud, organizations, organizationFilter]);

  const customCreateAction = plugins?.workflows?.renderCreateProjectAction?.(slotContext);
  const customInstallAction = plugins?.workflows?.renderInstallCritiqsAction?.(slotContext);
  const customLocalAiStatus = plugins?.localAi?.renderLocalAiStatus?.(slotContext);
  const customLocalAiSettings = plugins?.localAi?.renderLocalAiSettingsAction?.(slotContext);

  const renderProjectRow = (project: UnifiedProject) => {
    const selected = project.id === selectedProjectId;
    const host = hostOf(projectDisplayUrl(project));
    const activityText =
      project.activity !== null
        ? formatProjectActivity(project.activity.open, project.activity.unread, project.activity.partial)
        : null;
    const detailText = [host, activityText].filter((part): part is string => Boolean(part)).join(" · ");

    const actions: RowAction[] = [
      {
        label: project.localFolderPath ? "Change folder…" : "Link folder…",
        icon: <FolderIcon />,
        run: () => onOpenLinkFolder(project.id),
      },
    ];
    if (project.source === "local") {
      actions.push({
        label: "Delete local project",
        icon: <TrashIcon />,
        danger: true,
        dividerBefore: true,
        run: () => onDeleteLocalProject(project.id),
      });
    }

    return (
      <div
        key={project.id}
        className="sidebar-row-wrap"
        data-project-id={project.id}
        data-project-source={project.source}
        data-selected={selected ? "true" : undefined}
      >
        <ul className="sidebar-item-list" style={{ listStyle: "none", margin: 0, padding: 0 }}>
          <WorkspaceProjectItem
            className="sidebar-item"
            name={project.name}
            image={project.thumbnailUrl}
            selected={selected}
            onSelect={() => onSelectProject(project.id)}
            badges={
              project.source === "local" ? (
                <span className="status-pill local compact">Local</span>
              ) : undefined
            }
            subtitle={
              <>
                {detailText !== "" && <span>{detailText}</span>}
                {project.localFolderPath !== null && (
                  <span className="sidebar-row-meta">
                    <span className="sidebar-folder-tag" title={project.localFolderPath}>
                      <FolderIcon />
                      {folderBasename(project.localFolderPath)}
                    </span>
                  </span>
                )}
              </>
            }
            actions={
              <RowMenu
                label={`Actions for ${project.name}`}
                className="icon-btn small"
                actions={actions}
                disabled={false}
              >
                <MoreIcon />
              </RowMenu>
            }
          />
        </ul>
      </div>
    );
  };

  const accountActions: RowAction[] =
    auth.status === "signed-in"
      ? [
          {
            label: "Sign out",
            danger: true,
            run: onSignOut,
          },
        ]
      : [];

  return (
    <aside className="sidebar" aria-label="Projects">
      <div className="sidebar-header">
        <div className="sidebar-brand">
          <CritiqsMark />
          <span>Critiqs</span>
        </div>
        <div className="sidebar-header-actions" data-slot="create-project">
          {customCreateAction !== undefined ? (
            customCreateAction
          ) : (
            <button
              type="button"
              className="icon-btn"
              aria-label="New local project"
              title="New local project"
              onClick={onOpenCreateLocal}
            >
              <PlusIcon />
            </button>
          )}
        </div>
      </div>

      <div className="sidebar-controls">
        <input
          type="search"
          className="field sidebar-search"
          placeholder="Search projects…"
          aria-label="Search projects"
          value={search}
          onChange={(event) => setSearch(event.currentTarget.value)}
        />
        {organizations.length > 1 && (
          <select
            className="sidebar-org-select"
            aria-label="Organization"
            value={organizationFilter}
            onChange={(event) => setOrganizationFilter(event.currentTarget.value)}
          >
            <option value={ALL_ORGANIZATIONS}>All organizations</option>
            {organizations.map((org) => (
              <option key={org.id} value={org.id}>
                {org.name}
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="sidebar-scroll">
        <section className="sidebar-section" aria-labelledby="sidebar-cloud-heading">
          <div className="sidebar-section-head">
            <h2 id="sidebar-cloud-heading" className="sidebar-section-title">
              Cloud projects
            </h2>
            {auth.status === "signed-in" && cloudLoading && (
              <span className="note" style={{ fontSize: 11 }}>
                Loading…
              </span>
            )}
          </div>

          {cloudError !== null && (
            <div className="sidebar-error" role="alert">
              {cloudError}
            </div>
          )}

          {auth.status !== "signed-in" ? (
            <div className="sidebar-empty">
              <span>Sign in to see shared Critiqs Cloud projects and live comment counts.</span>
              <button type="button" className="btn small" onClick={onOpenSignIn}>
                Sign in to Critiqs Cloud
              </button>
            </div>
          ) : groupedCloud !== null ? (
            groupedCloud.length === 0 ? (
              <div className="sidebar-empty">
                <span>{search.trim() ? "No matching cloud projects." : "No cloud projects yet."}</span>
              </div>
            ) : (
              groupedCloud.map((group) => (
                <div key={group.id || "other"} className="sidebar-org-group">
                  <div className="sidebar-org-label">{group.name}</div>
                  <div className="sidebar-list">{group.projects.map(renderProjectRow)}</div>
                </div>
              ))
            )
          ) : filteredCloud.length === 0 ? (
            <div className="sidebar-empty">
              <span>
                {cloudLoading
                  ? "Loading cloud projects…"
                  : search.trim()
                    ? "No matching cloud projects."
                    : "No cloud projects yet."}
              </span>
            </div>
          ) : (
            <div className="sidebar-list">{filteredCloud.map(renderProjectRow)}</div>
          )}
        </section>

        <section className="sidebar-section" aria-labelledby="sidebar-local-heading">
          <div className="sidebar-section-head">
            <h2 id="sidebar-local-heading" className="sidebar-section-title">
              Local SQLite
            </h2>
            <button type="button" className="btn ghost tiny" onClick={onOpenCreateLocal}>
              <PlusIcon />
              New
            </button>
          </div>

          {filteredLocal.length === 0 ? (
            <div className="sidebar-empty">
              <span>{search.trim() ? "No matching local projects." : "Review local apps offline in SQLite."}</span>
              {!search.trim() && (
                <button type="button" className="btn small" onClick={onOpenCreateLocal}>
                  New local project
                </button>
              )}
            </div>
          ) : (
            <div className="sidebar-list">{filteredLocal.map(renderProjectRow)}</div>
          )}
        </section>
      </div>

      <div className="sidebar-footer">
        <div className="sidebar-quick-actions" data-slot="install-critiqs">
          {customInstallAction !== undefined ? (
            customInstallAction
          ) : (
            <button
              type="button"
              className="btn small"
              disabled={slotContext.activeProject === null}
              onClick={() => {
                if (slotContext.activeProject !== null) onOpenLinkFolder(slotContext.activeProject.id);
              }}
            >
              <WrenchIcon />
              Install Critiqs
            </button>
          )}
        </div>

        {(customLocalAiStatus !== undefined || customLocalAiSettings !== undefined) && (
          <div className="sidebar-slot-row" data-slot="local-ai-settings">
            {customLocalAiStatus}
            {customLocalAiSettings}
          </div>
        )}

        {auth.status === "signed-in" ? (
          <div className="account-row" data-testid="sidebar-account">
            <ProjectThumbnail name={auth.reviewer.name || auth.reviewer.email || "R"} image={auth.reviewer.pictureUrl} />
            <div className="account-row-text">
              <span className="account-row-name">{auth.reviewer.name || "Reviewer"}</span>
              <span className="account-row-email">{auth.reviewer.email}</span>
            </div>
            <RowMenu
              label="Account menu"
              className="icon-btn small"
              actions={accountActions}
              disabled={false}
            >
              <MoreIcon />
            </RowMenu>
          </div>
        ) : (
          <button type="button" className="btn primary small full" onClick={onOpenSignIn}>
            Sign in to Critiqs Cloud
          </button>
        )}
      </div>
    </aside>
  );
}

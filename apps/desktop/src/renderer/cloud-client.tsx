import { api } from "@critiqs/backend/api";
import type { OrganizationSummary, ProjectActivity, ProjectInfo, WorkspaceProject } from "@critiqs/core";
import { ConvexProviderWithAuth, type ConvexReactClient, useQueries } from "convex/react";
import { Component, createContext, type ErrorInfo, type ReactNode, useCallback, useContext, useEffect, useMemo } from "react";
import { convexClient } from "../../../../packages/react/src/convex/client.ts";
import { useAllPages, useQueryState } from "../../../../packages/react/src/convex/queries.ts";
import type { DesktopShellApi } from "../shared/ipc.ts";
import type { DesktopAuthState, UnifiedProject } from "../shared/types.ts";

const MAX_ACTIVITY_QUERIES = 50;

type QueryMap = Parameters<typeof useQueries>[0];

export interface CloudProjectsState {
  projects: UnifiedProject[];
  organizations: OrganizationSummary[];
  loading: boolean;
  error: string | null;
}

const EMPTY_CLOUD_STATE: CloudProjectsState = {
  projects: [],
  organizations: [],
  loading: false,
  error: null,
};

const CloudProjectsContext = createContext<CloudProjectsState>(EMPTY_CLOUD_STATE);

/** Reads live Critiqs Cloud projects, organizations, and activity counts from `CloudProjectsProvider`. */
export function useCloudProjects(): CloudProjectsState {
  return useContext(CloudProjectsContext);
}

function parseConvexUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (trimmed === "") return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.href.replace(/\/$/, "");
  } catch {
    return null;
  }
}

function toUnifiedCloudProject(
  project: ProjectInfo | WorkspaceProject,
  activity: ProjectActivity | null,
): UnifiedProject {
  const workspaceProject = project as Partial<WorkspaceProject>;
  return {
    id: project._id,
    source: "cloud",
    name: project.name,
    organization: project.organization ? { id: project.organization.id, name: project.organization.name } : null,
    reviewUrl: project.reviewUrl,
    previewUrl: null,
    localFolderPath: null,
    devCommand: null,
    framework: "unknown",
    doctorStatus: "unknown",
    isOwner: project.isOwner,
    lastActivityAt: workspaceProject.lastActivityAt ?? null,
    activity,
    thumbnailUrl: workspaceProject.thumbnail?.url ?? null,
    startupVisibility: project.startupVisibility,
    sites: null,
  };
}

class CloudErrorBoundary extends Component<
  { fallback: ReactNode; children: ReactNode; resetKey: string },
  { hasError: boolean }
> {
  override state = { hasError: false };

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Cloud connectivity errors fall back cleanly so local SQLite projects remain usable.
  }

  override componentDidUpdate(prevProps: { resetKey: string }): void {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false });
    }
  }

  override render(): ReactNode {
    return this.state.hasError ? this.props.fallback : this.props.children;
  }
}

function CloudProjectsSubscriber({ children }: { children: ReactNode }) {
  const workspaceState = useQueryState(api.projects.workspace, {});
  const needsFallback = workspaceState.status === "error" && workspaceState.code !== "unauthenticated";
  const listMineState = useAllPages(api.projects.listMine, needsFallback ? {} : "skip");
  const organizationsState = useQueryState(api.organizations.mine, {});

  const rawProjects = useMemo<readonly (ProjectInfo | WorkspaceProject)[]>(() => {
    if (workspaceState.status === "ready") return workspaceState.data.projects;
    if (needsFallback && listMineState.status === "ready") {
      return listMineState.data.flatMap((page) => page.page);
    }
    return [];
  }, [workspaceState, needsFallback, listMineState]);

  const projectIdsKey = useMemo(
    () => rawProjects.slice(0, MAX_ACTIVITY_QUERIES).map((project) => project._id).join(","),
    [rawProjects],
  );

  const activityRequests = useMemo<QueryMap>(() => {
    const requests: QueryMap = {};
    for (const project of rawProjects.slice(0, MAX_ACTIVITY_QUERIES)) {
      requests[project._id] = { query: api.projects.activity, args: { projectId: project._id } };
    }
    return requests;
  }, [projectIdsKey]);

  const activityResults = useQueries(activityRequests);

  const value = useMemo<CloudProjectsState>(() => {
    const projects = rawProjects.map((project) => {
      const result = activityResults[project._id];
      const activity = result !== undefined && !(result instanceof Error) ? (result as ProjectActivity) : null;
      return toUnifiedCloudProject(project, activity);
    });
    const organizations = organizationsState.status === "ready" ? organizationsState.data : [];
    const loading =
      workspaceState.status === "loading" ||
      (needsFallback && listMineState.status === "loading");
    const error =
      workspaceState.status === "error"
        ? needsFallback
          ? listMineState.status === "error"
            ? workspaceState.message
            : null
          : workspaceState.message
        : null;
    return { projects, organizations, loading, error };
  }, [rawProjects, activityResults, organizationsState, workspaceState, needsFallback, listMineState]);

  return <CloudProjectsContext.Provider value={value}>{children}</CloudProjectsContext.Provider>;
}

/**
 * Connects Convex Cloud live queries using only short-lived access tokens from
 * `shell.getAccessToken`. Falls back cleanly to an empty state when signed out,
 * when `backendUrl` is missing, or when the backend cannot be reached.
 */
export function CloudProjectsProvider({
  shell,
  auth,
  backendUrl,
  children,
}: {
  shell: DesktopShellApi;
  auth: DesktopAuthState;
  backendUrl: string;
  children: ReactNode;
}) {
  const signedIn = auth.status === "signed-in";
  const normalizedUrl = signedIn ? parseConvexUrl(backendUrl) : null;

  const { client, clientError } = useMemo<{ client: ConvexReactClient | null; clientError: string | null }>(() => {
    if (normalizedUrl === null) return { client: null, clientError: null };
    try {
      return { client: convexClient(normalizedUrl), clientError: null };
    } catch (error) {
      return {
        client: null,
        clientError: error instanceof Error ? error.message : "Could not connect to Critiqs Cloud.",
      };
    }
  }, [normalizedUrl]);

  useEffect(() => {
    return () => {
      if (client !== null) {
        void client.close();
      }
    };
  }, [client]);

  const useShellAuth = useCallback(() => {
    const fetchAccessToken = useCallback(
      async ({ forceRefreshToken }: { forceRefreshToken: boolean }): Promise<string | null> => {
        try {
          return await shell.getAccessToken(forceRefreshToken);
        } catch {
          return null;
        }
      },
      [shell],
    );
    return {
      isLoading: false,
      isAuthenticated: signedIn,
      fetchAccessToken,
    };
  }, [shell, signedIn]);

  if (!signedIn || client === null) {
    const value: CloudProjectsState =
      clientError !== null && signedIn
        ? { projects: [], organizations: [], loading: false, error: clientError }
        : EMPTY_CLOUD_STATE;
    return <CloudProjectsContext.Provider value={value}>{children}</CloudProjectsContext.Provider>;
  }

  const fallback = (
    <CloudProjectsContext.Provider
      value={{ projects: [], organizations: [], loading: false, error: "Critiqs Cloud is currently unavailable." }}
    >
      {children}
    </CloudProjectsContext.Provider>
  );

  return (
    <CloudErrorBoundary fallback={fallback} resetKey={`${normalizedUrl ?? ""}:${auth.reviewer.id}`}>
      <ConvexProviderWithAuth client={client} useAuth={useShellAuth}>
        <CloudProjectsSubscriber>{children}</CloudProjectsSubscriber>
      </ConvexProviderWithAuth>
    </CloudErrorBoundary>
  );
}

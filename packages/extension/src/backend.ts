import { api } from "@critiqs/backend/api";
import type { ManageableProjects, ProjectInfo, ProjectLookup } from "@critiqs/core";
import { ConvexHttpClient } from "convex/browser";
import type { GenericId as Id } from "convex/values";
import type { Deployment } from "../../react/src/deployment.ts";
import type { TokenSession } from "../../react/src/session.ts";
import type { ProjectsApi } from "./lookup.ts";

/**
 * Critiqs's Convex functions the extension's worker calls outside Critiqs's
 * own interface: the project lookup and setup. Every call carries the
 * signed-in reviewer's current token.
 */
export function convexProjects(backendUrl: string, session: Pick<TokenSession, "fetchAccessToken">, fetchFn?: typeof fetch): ProjectsApi & { sync(): Promise<void> } {
  const client = new ConvexHttpClient(backendUrl, fetchFn === undefined ? undefined : { fetch: fetchFn });
  const signedIn = async () => {
    const token = await session.fetchAccessToken({ forceRefreshToken: false });
    if (token === null) throw new Error("Sign in to Critiqs again.");
    client.setAuth(token);
    return client;
  };
  const project = (projectId: string) => projectId as Id<"projects">;
  return {
    async findForOrigin(origin) {
      return (await (await signedIn()).query(api.projects.findForOrigin, { origin })) as ProjectLookup;
    },
    async manageable() {
      return (await (await signedIn()).query(api.projects.manageable, {})) as ManageableProjects;
    },
    async create(name, idempotencyKey) {
      return (await (await signedIn()).mutation(api.projects.create, { name, reviewUrl: null, idempotencyKey })) as string;
    },
    async addAddress(projectId, address) {
      return await (await signedIn()).mutation(api.projects.addAddress, { projectId: project(projectId), address });
    },
    async get(projectId) {
      return (await (await signedIn()).query(api.projects.get, { projectId: project(projectId) })) as ProjectInfo;
    },
    /** Brings the reviewer's record up to date, as Critiqs does when it first loads, which accepts their invitations to organizations. */
    async sync() {
      await (await signedIn()).mutation(api.users.sync, {});
    },
  };
}

/** Critiqs's own explanation of a refused call, such as an address that can't be listed; a plain sentence otherwise. */
export function backendMessage(error: unknown): string {
  const data = (error as { data?: unknown } | null)?.data;
  if (typeof data === "object" && data !== null && typeof (data as { message?: unknown }).message === "string") return (data as { message: string }).message;
  if (error instanceof Error && /Sign in to Critiqs again/.test(error.message)) return error.message;
  return "Critiqs couldn't reach its backend. Try again.";
}

/**
 * Why the extension can't use a backend, or null when it can. It finds,
 * starts, and adds to projects with calls only current Convex backends have:
 * the lookup (`addressLists`), adding one address and listing the projects a
 * person manages (`addressEdits`), and keyed creates (`createKeys`).
 */
export function backendProblem(deployment: Deployment): string | null {
  if (deployment.transport !== "convex") return "This Critiqs server runs inside its app, so the extension can't use it. Use Critiqs Cloud or a Convex deployment.";
  if (!deployment.addressLists || !deployment.addressEdits || !deployment.createKeys) {
    return `The Critiqs backend at ${deployment.backendUrl} runs an older version. Deploy the current Critiqs functions to it.`;
  }
  return null;
}

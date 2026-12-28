import { encodeBase64Url, type ProjectInfo, type ThreadSummary } from "@critiqs/core";
import { createCritiqsHandler, toNodeListener, type CritiqsHandler } from "@critiqs/server/http";
import { timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import type {
  CreateLocalProjectInput,
  DesktopReviewer,
  LocalFetchRequest,
  LocalFetchResponse,
  LocalSqliteProject,
} from "../shared/types.ts";
import type { ProjectStore } from "./project-store.ts";

export const LOCAL_TOKEN_HEADER = "x-critiqs-desktop-local-token";
const MAX_LOCAL_PROXY_BODY_BYTES = 25 * 1024 * 1024;
const MAX_LOCAL_PROXY_BASE64_LENGTH = Math.ceil((MAX_LOCAL_PROXY_BODY_BYTES * 4) / 3) + 4;

const LOCAL_FALLBACK_USER = {
  id: "u_desktop_local",
  name: "Local Reviewer",
  email: "local@critiqs.local",
};

const ALLOWED_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const STRIPPED_HEADERS = new Set([
  "host",
  "content-length",
  "connection",
  "transfer-encoding",
  "origin",
  "referer",
  LOCAL_TOKEN_HEADER,
]);

export interface LocalSqliteServerOptions {
  userDataDir: string;
  databasePath?: string;
  projectStore: ProjectStore;
  getReviewer?: () => DesktopReviewer | null;
}

export interface LocalSqliteServer {
  getBaseUrl(): string;
  createLocalProject(input: CreateLocalProjectInput): Promise<LocalSqliteProject>;
  deleteLocalProject(projectId: string): Promise<void>;
  listLocalProjectsWithActivity(): Promise<LocalSqliteProject[]>;
  proxyFetch(request: LocalFetchRequest): Promise<LocalFetchResponse>;
  close(): Promise<void>;
}

function validatePathAndQuery(raw: string): string | null {
  if (typeof raw !== "string" || raw === "") return null;
  if (/[\r\n\0\\#]/.test(raw)) return null;
  if (!raw.startsWith("/critiqs/") || raw.startsWith("//")) return null;

  const queryIndex = raw.indexOf("?");
  const rawPath = queryIndex === -1 ? raw : raw.slice(0, queryIndex);
  if (rawPath.includes("://") || rawPath.includes("//")) return null;
  if (rawPath.split("/").some((segment) => segment === "." || segment === "..")) return null;

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  if (/[\r\n\0\\]/.test(decodedPath)) return null;
  if (!decodedPath.startsWith("/critiqs/") || decodedPath.includes("://") || decodedPath.includes("//")) return null;
  if (decodedPath.split("/").some((segment) => segment === "." || segment === "..")) return null;

  try {
    const parsed = new URL(raw, "http://127.0.0.1");
    if (parsed.origin !== "http://127.0.0.1") return null;
    if (!parsed.pathname.startsWith("/critiqs/")) return null;
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return null;
  }
}

function constantTimeTokenMatch(headerValue: string | string[] | undefined, expected: Buffer): boolean {
  if (typeof headerValue !== "string") return false;
  const candidate = Buffer.from(headerValue, "utf8");
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

class LocalApiError extends Error {
  readonly code: string | null;
  constructor(message: string, code: string | null) {
    super(message);
    this.name = "LocalApiError";
    this.code = code;
  }
}

async function callHandlerApi<T>(handler: CritiqsHandler, baseUrl: string, name: string, args: unknown): Promise<T> {
  const response = await handler.fetch(
    new Request(`${baseUrl}/api/${name}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Critiqs-Request": "1",
      },
      body: JSON.stringify(args),
    }),
    { remoteAddress: "127.0.0.1" },
  );
  const body = (await response.json().catch(() => null)) as { value?: T; error?: { code?: string; message?: string } } | null;
  if (!response.ok || body === null || !("value" in body)) {
    throw new LocalApiError(
      body?.error?.message ?? `Local Critiqs API ${name} failed (${response.status}).`,
      typeof body?.error?.code === "string" ? body.error.code : null,
    );
  }
  return body.value as T;
}

function buildProxyHeaders(incoming: Record<string, string>, secretToken: string): Record<string, string> {
  const headers: Record<string, string> = {};
  let hasRequestHeader = false;
  for (const [key, value] of Object.entries(incoming)) {
    const lower = key.toLowerCase();
    if (STRIPPED_HEADERS.has(lower)) continue;
    if (lower === "x-critiqs-request") hasRequestHeader = true;
    headers[key] = value;
  }
  if (!hasRequestHeader) {
    headers["X-Critiqs-Request"] = "1";
  }
  headers[LOCAL_TOKEN_HEADER] = secretToken;
  return headers;
}

/** Starts the loopback-only SQLite Critiqs server protected by a per-process in-memory secret header. */
export async function startLocalSqliteServer(options: LocalSqliteServerOptions): Promise<LocalSqliteServer> {
  const databasePath = options.databasePath ?? join(options.userDataDir, "local-critiqs.sqlite");
  if (databasePath !== ":memory:") {
    mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
  }

  const secretToken = encodeBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const expectedTokenBuffer = Buffer.from(secretToken, "utf8");

  const handler = await createCritiqsHandler({
    database: databasePath,
    basePath: "/critiqs",
    identify: () => {
      const reviewer = options.getReviewer?.() ?? null;
      if (reviewer !== null) {
        return {
          // Keep one stable local user ID so signing in or out of Critiqs Cloud
          // never locks the user out of their existing local SQLite projects.
          id: LOCAL_FALLBACK_USER.id,
          name: reviewer.name || LOCAL_FALLBACK_USER.name,
          email: reviewer.email || LOCAL_FALLBACK_USER.email,
          pictureUrl: reviewer.pictureUrl,
        };
      }
      return LOCAL_FALLBACK_USER;
    },
  });

  const listener = toNodeListener(handler);
  const server: Server = createServer((req, res) => {
    if (!constantTimeTokenMatch(req.headers[LOCAL_TOKEN_HEADER], expectedTokenBuffer)) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }
    void listener(req, res);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  }).catch((error) => {
    handler.close();
    throw error;
  });

  const port = (server.address() as AddressInfo).port;
  const origin = `http://127.0.0.1:${port}`;
  const baseUrl = `${origin}/critiqs`;

  return {
    getBaseUrl(): string {
      return baseUrl;
    },

    async createLocalProject(input: CreateLocalProjectInput): Promise<LocalSqliteProject> {
      const trimmedName = input.name.trim();
      const projectId = await callHandlerApi<string>(handler, baseUrl, "createProject", {
        name: trimmedName,
        ...(input.previewUrl ? { reviewUrl: input.previewUrl } : {}),
      });
      const project: LocalSqliteProject = {
        id: projectId,
        name: trimmedName,
        previewUrl: input.previewUrl ?? null,
        localFolderPath: input.localFolderPath ?? null,
        devCommand: input.devCommand ?? null,
        framework: input.framework ?? "unknown",
        doctorStatus: "unknown",
        createdAt: Date.now(),
        lastActivityAt: null,
        openCount: 0,
        unreadCount: 0,
      };
      return options.projectStore.addLocalProjectMeta(project);
    },

    async deleteLocalProject(projectId: string): Promise<void> {
      try {
        await callHandlerApi<unknown>(handler, baseUrl, "deleteProject", { projectId });
      } catch (error) {
        if (!(error instanceof LocalApiError && error.code === "not-found")) {
          throw error;
        }
      }
      options.projectStore.removeLocalProjectMeta(projectId);
    },

    async listLocalProjectsWithActivity(): Promise<LocalSqliteProject[]> {
      const sqliteProjects = await callHandlerApi<ProjectInfo[]>(handler, baseUrl, "myProjects", {});
      const sqliteById = new Map(sqliteProjects.map((project) => [project._id, project]));
      const storedMeta = options.projectStore.listLocalProjects();
      const storedById = new Map(storedMeta.map((project) => [project.id, project]));
      const orderedIds = [
        ...storedMeta.map((project) => project.id),
        ...sqliteProjects.map((project) => project._id).filter((id) => !storedById.has(id)),
      ];

      const results: LocalSqliteProject[] = [];
      for (const id of orderedIds) {
        const meta = storedById.get(id);
        const info = sqliteById.get(id);
        let openCount = meta?.openCount ?? 0;
        let unreadCount = meta?.unreadCount ?? 0;
        let lastActivityAt = meta?.lastActivityAt ?? null;

        if (info !== undefined) {
          const threads = await callHandlerApi<ThreadSummary[]>(handler, baseUrl, "threads", { projectId: id });
          openCount = 0;
          unreadCount = 0;
          lastActivityAt = null;
          for (const thread of threads) {
            if (thread.status === "open") {
              openCount += 1;
              if (thread.unread) unreadCount += 1;
            }
            if (lastActivityAt === null || thread.lastMessageAt > lastActivityAt) {
              lastActivityAt = thread.lastMessageAt;
            }
          }
        }

        results.push({
          id,
          name: meta?.name ?? info?.name ?? id,
          previewUrl: meta?.previewUrl ?? info?.reviewUrl ?? null,
          localFolderPath: meta?.localFolderPath ?? null,
          devCommand: meta?.devCommand ?? null,
          framework: meta?.framework ?? "unknown",
          doctorStatus: meta?.doctorStatus ?? "unknown",
          createdAt: meta?.createdAt ?? info?.createdAt ?? 0,
          lastActivityAt,
          openCount,
          unreadCount,
        });
      }
      return results;
    },

    async proxyFetch(request: LocalFetchRequest): Promise<LocalFetchResponse> {
      const pathAndQuery = validatePathAndQuery(request.pathAndQuery);
      if (pathAndQuery === null) {
        throw new Error(`Refused local SQLite proxy path: ${request.pathAndQuery}`);
      }
      const method = request.method.toUpperCase();
      if (!ALLOWED_METHODS.has(method)) {
        throw new Error(`Refused local SQLite proxy method: ${request.method}`);
      }
      const headers = buildProxyHeaders(request.headers, secretToken);
      const hasBinaryBody = method !== "GET" && method !== "HEAD" && typeof request.bodyBase64 === "string" && request.bodyBase64.length > 0;
      const hasTextBody = method !== "GET" && method !== "HEAD" && !hasBinaryBody && request.body !== null;
      let requestBody: BodyInit | undefined;
      if (hasBinaryBody) {
        if (request.bodyBase64!.length > MAX_LOCAL_PROXY_BASE64_LENGTH) {
          throw new Error("Local SQLite proxy request body exceeds the 25 MiB limit.");
        }
        const decoded = Buffer.from(request.bodyBase64!, "base64");
        if (decoded.byteLength > MAX_LOCAL_PROXY_BODY_BYTES) {
          throw new Error("Local SQLite proxy request body exceeds the 25 MiB limit.");
        }
        requestBody = new Uint8Array(decoded);
      } else if (hasTextBody) {
        if (Buffer.byteLength(request.body!, "utf8") > MAX_LOCAL_PROXY_BODY_BYTES) {
          throw new Error("Local SQLite proxy request body exceeds the 25 MiB limit.");
        }
        requestBody = request.body!;
      }
      const response = await fetch(`${origin}${pathAndQuery}`, {
        method,
        headers,
        ...(requestBody !== undefined ? { body: requestBody } : {}),
        redirect: "manual",
      });
      const contentLengthHeader = response.headers.get("content-length");
      if (contentLengthHeader !== null && Number(contentLengthHeader) > MAX_LOCAL_PROXY_BODY_BYTES) {
        throw new Error("Local SQLite proxy response body exceeds the 25 MiB limit.");
      }
      const responseHeaders: Record<string, string> = {};
      response.headers.forEach((value, name) => {
        responseHeaders[name] = value;
      });
      const responseBytes = Buffer.from(await response.arrayBuffer());
      if (responseBytes.byteLength > MAX_LOCAL_PROXY_BODY_BYTES) {
        throw new Error("Local SQLite proxy response body exceeds the 25 MiB limit.");
      }
      const bodyBase64 = responseBytes.toString("base64");
      return {
        status: response.status,
        statusText: response.statusText,
        headers: responseHeaders,
        bodyBase64,
      };
    },

    async close(): Promise<void> {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      handler.close();
    },
  };
}

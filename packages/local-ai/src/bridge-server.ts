import {
  isValidLocalAiModel, MOCKUP_AI,
  type CritiqsLocalAiBridge, type LocalAiDetectionResult, type LocalAiHandoffRequest, type LocalAiHandoffResult,
  type LocalAiStructuredRequest, type LocalAiStructuredResponse,
} from "@critiqs/core";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { jsonObject } from "./adapters/json.ts";
import { isAgentHandoffRequest } from "./handoff.ts";
import { createLocalAiBridge } from "./model.ts";
import { isLocalAiProvider } from "./providers.ts";

const HOST = "127.0.0.1";
const BODY_LIMIT = 2 * 1024 * 1024;
const TASKS = new Set(["grouping", "search", "insights", "mockup", "ticket", "test"]);
const ROUTES = new Map([["/v1/providers", "GET"], ["/v1/structured", "POST"], ["/v1/test", "POST"], ["/v1/handoff", "POST"]]);

export interface LocalAiBridgeServerOptions {
  bridge?: CritiqsLocalAiBridge;
  allowedOrigins: readonly string[];
  allowHandoff?: boolean;
  host?: string;
  port?: number;
  token?: string;
}

export interface LocalAiBridgeServer {
  readonly host: "127.0.0.1";
  readonly token: string;
  listen(port?: number): Promise<{ baseUrl: string; port: number }>;
  close(): Promise<void>;
}

function tokenBytes(token: string): Buffer {
  const bytes = Buffer.from(token, "utf8");
  if (bytes.length < 32 || !/^[A-Za-z0-9._~+\/=-]+$/.test(token)) {
    throw new Error("The Local AI bridge token must contain at least 32 bytes of bearer-token characters.");
  }
  return bytes;
}

function json(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

class RequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function invalidBody(): RequestError {
  return new RequestError(400, "Invalid Local AI request.");
}

function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const limit = () => new RequestError(413, "The Local AI request is too large.");
  if (Number(request.headers["content-length"]) > BODY_LIMIT) return Promise.reject(limit());
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        chunks.length = 0;
        reject(limit());
      } else {
        chunks.push(chunk);
      }
    });
    request.once("error", reject);
    request.once("end", () => {
      if (size > BODY_LIMIT) return;
      try {
        const body = jsonObject(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        if (!body) throw invalidBody();
        resolve(body);
      } catch {
        reject(invalidBody());
      }
    });
  });
}

function validModel(value: unknown): value is string | null | undefined {
  return value == null || isValidLocalAiModel(value);
}

function structuredRequest(body: Record<string, unknown>): LocalAiStructuredRequest {
  const { task, system, prompt, schema, maxOutputTokens, provider, model } = body;
  const shape = jsonObject(schema);
  if (typeof task !== "string" || !TASKS.has(task) || typeof system !== "string" || typeof prompt !== "string" || !shape ||
    !isLocalAiProvider(provider) || !validModel(model) ||
    (maxOutputTokens !== undefined && (typeof maxOutputTokens !== "number" || !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens <= 0))) {
    throw invalidBody();
  }
  return { task: task as LocalAiStructuredRequest["task"], system, prompt, schema: shape, maxOutputTokens, provider, model };
}

export function createLocalAiBridgeServer(options: LocalAiBridgeServerOptions): LocalAiBridgeServer {
  if (options.host !== undefined && options.host !== HOST) throw new Error("The Local AI bridge must bind to 127.0.0.1.");
  const token = options.token ?? randomBytes(32).toString("base64url");
  const secret = tokenBytes(token);
  const origins = new Set(options.allowedOrigins);
  for (const origin of origins) {
    const url = new URL(origin);
    if (origin.includes("*") || url.origin !== origin || !["http:", "https:"].includes(url.protocol)) {
      throw new Error("Local AI bridge origins must be exact HTTP or HTTPS origins.");
    }
  }
  const bridge = options.bridge ?? createLocalAiBridge();
  const server = createServer({ requestTimeout: MOCKUP_AI.timeoutMs + 30_000, headersTimeout: 10_000 }, (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Vary", "Origin");
    void route(request, response).catch((error: unknown) => {
      const expected = error instanceof RequestError;
      if (!response.headersSent) {
        if (!request.complete || expected && error.status === 413) response.setHeader("Connection", "close");
        json(response, expected ? error.status : 500, { message: expected ? error.message : "The Local AI request failed." });
      } else {
        response.end();
      }
      request.resume();
    });
  });

  async function route(request: IncomingMessage, response: ServerResponse) {
    const address = server.address();
    if (!address || typeof address === "string" || request.headers.host !== `${HOST}:${address.port}`) {
      throw new RequestError(403, "Invalid Local AI bridge host.");
    }
    const origin = request.headers.origin;
    const method = ROUTES.get(request.url ?? "");
    const allowedOrigin = origin && origins.has(origin) ? origin : undefined;
    if (allowedOrigin) response.setHeader("Access-Control-Allow-Origin", allowedOrigin);

    if (request.method === "OPTIONS") {
      if (!allowedOrigin || !method || request.headers["access-control-request-method"] !== method ||
        request.url === "/v1/handoff" && !options.allowHandoff) throw new RequestError(403, "The requested operation is not allowed.");
      const headers = (request.headers["access-control-request-headers"] ?? "").toLowerCase().split(",").map((header) => header.trim()).filter(Boolean);
      if (headers.some((name) => name !== "authorization" && name !== "content-type")) {
        throw new RequestError(403, "The requested headers are not allowed.");
      }
      response.writeHead(204, {
        "Access-Control-Allow-Methods": method,
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
      }).end();
      return;
    }

    const auth = request.headers.authorization ?? "";
    const provided = auth.startsWith("Bearer ") ? Buffer.from(auth.slice(7)) : Buffer.alloc(0);
    if (provided.length !== secret.length || !timingSafeEqual(secret, provided)) {
      response.setHeader("WWW-Authenticate", "Bearer");
      throw new RequestError(401, "A valid Local AI bridge token is required.");
    }
    if (!allowedOrigin) throw new RequestError(403, "The request origin is not allowed.");
    if (!method) throw new RequestError(404, "Local AI operation not found.");
    if (method !== request.method) {
      response.setHeader("Allow", method);
      throw new RequestError(405, "Invalid method for this Local AI operation.");
    }
    if (request.url === "/v1/providers") {
      json(response, 200, await bridge.detectProviders());
      return;
    }
    if (request.url === "/v1/handoff" && (!options.allowHandoff || !bridge.launchAgentHandoff)) {
      throw new RequestError(403, "Agent handoff is disabled.");
    }
    if (!/^application\/json(?:\s*;|\s*$)/i.test(request.headers["content-type"] ?? "")) {
      throw new RequestError(415, "Send this request as application/json.");
    }
    const body = await readBody(request);
    switch (request.url) {
      case "/v1/structured":
        json(response, 200, await bridge.generateStructured(structuredRequest(body)));
        break;
      case "/v1/test": {
        if (!bridge.testProvider) throw new RequestError(501, "The connection test is unavailable.");
        if (!isLocalAiProvider(body.provider) || !validModel(body.model)) throw invalidBody();
        json(response, 200, await bridge.testProvider(body.provider, body.model));
        break;
      }
      case "/v1/handoff": {
        if (!isAgentHandoffRequest(body)) throw invalidBody();
        const { provider, projectId, cwd, target, summary, model } = body;
        json(response, 200, await bridge.launchAgentHandoff!({ provider, projectId, cwd, target, summary, model }));
        break;
      }
    }
  }

  return {
    host: HOST,
    token,
    listen(port = options.port ?? 0) {
      return new Promise((resolve, reject) => {
        function onError(error: Error) {
          server.off("listening", onListening);
          reject(error);
        }
        function onListening() {
          server.off("error", onError);
          const address = server.address();
          if (!address || typeof address === "string") {
            reject(new Error("The Local AI bridge did not open a TCP listener."));
            return;
          }
          resolve({ baseUrl: `http://${HOST}:${address.port}`, port: address.port });
        }
        server.once("error", onError);
        server.once("listening", onListening);
        try {
          server.listen({ host: HOST, port });
        } catch (error) {
          onError(error as Error);
        }
      });
    },
    close() {
      return new Promise((resolve, reject) => {
        server.close((error) => {
          if (error && (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING") reject(error);
          else resolve();
        });
        server.closeIdleConnections();
      });
    },
  };
}

export interface HttpLocalAiBridgeOptions {
  baseUrl: string;
  token: string;
  /** Browser fetch sets Origin. Non-browser callers may supply it explicitly. */
  origin?: string;
  fetch?: (input: URL, init: RequestInit) => Promise<Response>;
}

export function createHttpLocalAiBridge(options: HttpLocalAiBridgeOptions): CritiqsLocalAiBridge {
  const base = new URL(options.baseUrl);
  if (base.protocol !== "http:" || base.hostname !== HOST || base.username || base.password ||
    base.pathname !== "/" || base.search || base.hash) throw new Error("Use a Local AI bridge URL on http://127.0.0.1.");
  const { token, origin } = options;
  tokenBytes(token);
  const fetcher = options.fetch ?? globalThis.fetch.bind(globalThis);
  async function send<T>(route: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (origin) headers.Origin = origin;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetcher(new URL(route, base), {
      method: body === undefined ? "GET" : "POST", headers, redirect: "error", credentials: "omit",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) throw new RequestError(response.status, `The Local AI bridge refused the request (HTTP ${response.status}).`);
    return await response.json() as T;
  }
  const refused = (error: unknown) => ({
    ok: false as const,
    code: error instanceof RequestError ? "config" as const : "network" as const,
    message: error instanceof RequestError ? error.message : "Could not reach the Local AI bridge.",
  });
  return {
    detectProviders: () => send<LocalAiDetectionResult>("/v1/providers"),
    generateStructured: (request) => send<LocalAiStructuredResponse>("/v1/structured", request).catch(refused),
    testProvider: (provider, model) => send<Awaited<ReturnType<NonNullable<CritiqsLocalAiBridge["testProvider"]>>>>("/v1/test", { provider, model }).catch(refused),
    launchAgentHandoff: (request: LocalAiHandoffRequest) => send<LocalAiHandoffResult>("/v1/handoff", request).catch(refused),
  };
}

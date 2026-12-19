import { expect, test } from "bun:test";
import { request as httpRequest } from "node:http";
import type { CritiqsLocalAiBridge, LocalAiHandoffRequest, LocalAiStructuredRequest } from "@critiqs/core";
import { createHttpLocalAiBridge, createLocalAiBridgeServer, type LocalAiBridgeServerOptions } from "../src/index.ts";

const origin = "https://preview.example";
const token = "a".repeat(43);
const detected = { providers: [], anthropicApiKeyOverride: false, detectedAt: 1 };
const request: LocalAiStructuredRequest = { provider: "claude", task: "test", system: "", prompt: "Test", schema: { type: "object" } };
const handoff: LocalAiHandoffRequest = { provider: "claude", projectId: "p", cwd: process.cwd(), target: { kind: "thread", threadId: "t" } };

const bridge: CritiqsLocalAiBridge = {
  async detectProviders() { return detected; },
  async generateStructured(input) { return { ok: true, output: { prompt: input.prompt } }; },
  async testProvider(provider, model) { return { ok: true, message: `${provider} ${model ?? "default"}` }; },
  async launchAgentHandoff() { return { ok: true, pid: 42 }; },
};

async function withServer<T>(
  run: (baseUrl: string, token: string) => Promise<T>,
  overrides: Partial<LocalAiBridgeServerOptions> = {},
) {
  const service = createLocalAiBridgeServer({ bridge, token, allowedOrigins: [origin], ...overrides });
  const { baseUrl } = await service.listen();
  try {
    return await run(baseUrl, service.token);
  } finally {
    await service.close();
  }
}

test("creates a 256-bit token and binds to numeric IPv4 loopback only", async () => {
  await withServer(async (url, generated) => {
    expect(new URL(url).hostname).toBe("127.0.0.1");
    expect(Buffer.from(generated, "base64url").length).toBe(32);
    expect(generated).not.toBe(token);
  }, { token: undefined });
  for (const host of ["0.0.0.0", "::", "::1", "localhost", "192.0.2.1"]) {
    expect(() => createLocalAiBridgeServer({ host, allowedOrigins: [origin] })).toThrow("127.0.0.1");
  }
  for (const baseUrl of ["http://192.0.2.1", "http://localhost", "https://127.0.0.1", "http://127.0.0.1@192.0.2.1", "http://127.0.0.1/path"]) {
    expect(() => createHttpLocalAiBridge({ baseUrl, token })).toThrow();
  }
  expect(() => createLocalAiBridgeServer({ allowedOrigins: ["*"] })).toThrow();
  expect(() => createLocalAiBridgeServer({ allowedOrigins: ["https://*.example"] })).toThrow();
  expect(() => createLocalAiBridgeServer({ allowedOrigins: [origin], token: "short" })).toThrow();
});

test("requires exact origin and a valid bearer token", async () => {
  await withServer(async (url) => {
    const endpoint = url + "/v1/providers";
    for (const authorization of ["", `Bearer ${"b".repeat(43)}`, "Bearer short"]) {
      const response = await fetch(endpoint, { headers: { origin, authorization } });
      expect(response.status).toBe(401);
      expect(await response.text()).not.toContain(token);
    }
    for (const headers of <Record<string, string>[]>[
      { authorization: `Bearer ${token}`, origin: "https://evil.example" },
      { authorization: `Bearer ${token}`, origin: origin + ".evil.example" },
      { authorization: `Bearer ${token}`, origin: "null" },
      { authorization: `Bearer ${token}` },
    ]) {
      const response = await fetch(endpoint, { headers });
      expect(response.status).toBe(403);
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
    }
  });
});

test("supports preflight for allowed origins without exposing a wildcard", async () => {
  await withServer(async (url) => {
    const response = await fetch(url + "/v1/structured", {
      method: "OPTIONS", headers: {
        origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type",
      },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe(origin);
    expect(response.headers.get("access-control-allow-headers")).toBe("Authorization, Content-Type");
  });
});

test("rejects wrong methods, non-JSON, invalid payloads and oversized fixed and chunked bodies", async () => {
  await withServer(async (url) => {
    const endpoint = url + "/v1/structured";
    const headers = { origin, authorization: `Bearer ${token}` };
    expect((await fetch(endpoint, { headers })).status).toBe(405);
    expect((await fetch(endpoint, { method: "POST", headers, body: "{}" })).status).toBe(415);
    const jsonHeaders = { ...headers, "content-type": "application/json" };
    for (const body of ['{"task":', '{"provider":"constructor"}', JSON.stringify({ ...request, model: "--yolo" })]) {
      expect((await fetch(endpoint, { method: "POST", headers: jsonHeaders, body })).status).toBe(400);
    }
    const oversized = JSON.stringify({ ...request, prompt: "x".repeat(2 * 1024 * 1024) });
    expect((await fetch(endpoint, { method: "POST", headers: jsonHeaders, body: oversized })).status).toBe(413);
    const chunked = await new Promise<number | undefined>((resolve, reject) => {
      const req = httpRequest(endpoint, { method: "POST", headers: jsonHeaders }, (response) => {
        response.resume();
        resolve(response.statusCode);
      });
      req.on("error", reject);
      req.write(oversized.slice(0, 1024 * 1024));
      req.end(oversized.slice(1024 * 1024));
    });
    expect(chunked).toBe(413);
  });
});

test("client round-trips providers, generation and test and sees handoff disabled by default", async () => {
  await withServer(async (baseUrl) => {
    const client = createHttpLocalAiBridge({ baseUrl, token, origin });
    expect(await client.detectProviders()).toEqual(detected);
    expect(await client.generateStructured(request)).toEqual({ ok: true, output: { prompt: "Test" } });
    expect(await client.testProvider?.("codex", "chosen")).toEqual({ ok: true, message: "codex chosen" });
    expect(await client.launchAgentHandoff?.(handoff)).toMatchObject({ ok: false });
    const response = await fetch(baseUrl + "/v1/handoff", {
      method: "POST", headers: { origin, authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(handoff),
    });
    expect(response.status).toBe(403);
  });
});

test("enabled handoff forwards only contract fields and strips caller-supplied MCP commands", async () => {
  let received: unknown;
  await withServer(async (baseUrl) => {
    const client = createHttpLocalAiBridge({ baseUrl, token, origin });
    expect(await client.launchAgentHandoff?.({ ...handoff, ...{ mcpCommand: "unexpected", mcpArgs: ["unexpected"] } }))
      .toEqual({ ok: true, pid: 42 });
    expect(JSON.parse(JSON.stringify(received))).toEqual(handoff);
  }, { allowHandoff: true, bridge: {
    ...bridge, async launchAgentHandoff(input) {
      received = input;
      return { ok: true, pid: 42 };
    },
  } });
});

test("the HTTP client disables redirects and sends the token only to the loopback endpoint", async () => {
  const redirected = createHttpLocalAiBridge({
    baseUrl: "http://127.0.0.1:1234", token, origin,
    fetch: async (url, options) => {
      expect(String(url)).toBe("http://127.0.0.1:1234/v1/structured");
      expect(options?.redirect).toBe("error");
      expect(options?.credentials).toBe("omit");
      throw new Error("outside server response");
    },
  });
  expect(await redirected.generateStructured(request)).toMatchObject({ ok: false, code: "network" });
});

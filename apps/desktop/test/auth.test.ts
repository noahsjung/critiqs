import { afterEach, describe, expect, test } from "bun:test";
import { encodeBase64Url } from "@critiqs/core";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DesktopAuthManager, EncryptedAuthStore, type SecretBox } from "../src/main/auth.ts";
import type { DesktopAuthState } from "../src/shared/types.ts";

const tempDirs: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections?.();
          server.close(() => resolve());
        }),
    ),
  );
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "critiqs-auth-"));
  tempDirs.push(dir);
  return dir;
}

function fakeJwt(claims: Record<string, unknown>): string {
  const encode = (obj: Record<string, unknown>) => encodeBase64Url(new TextEncoder().encode(JSON.stringify(obj)));
  return `${encode({ alg: "ES256", typ: "JWT" })}.${encode(claims)}.sig`;
}

function xorSecretBox(available = true): SecretBox {
  const key = 0x5a;
  return {
    isEncryptionAvailable: () => available,
    encryptString: (value: string) => Buffer.from(Buffer.from(value, "utf8").map((byte) => byte ^ key)),
    decryptString: (data: Buffer) => Buffer.from(data.map((byte) => byte ^ key)).toString("utf8"),
  };
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
}

async function startServer(
  handler: (req: IncomingMessage, res: ServerResponse, origin: string) => Promise<void> | void,
): Promise<{ server: Server; origin: string; port: number }> {
  let origin = "";
  const server = createServer((req, res) => {
    void handler(req, res, origin);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as AddressInfo).port;
  origin = `http://127.0.0.1:${port}`;
  servers.push(server);
  return { server, origin, port };
}

async function startPairedMockBackend(
  handler: (req: IncomingMessage, res: ServerResponse, backendOrigin: string, siteOrigin: string) => Promise<void> | void,
): Promise<{ backendUrl: string; siteUrl: string }> {
  let sitePort = 0;
  let backendPort = 0;
  for (let attempt = 0; attempt < 20; attempt++) {
    const backend = createServer((_, res) => {
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => backend.listen(0, "127.0.0.1", () => resolve()));
    backendPort = (backend.address() as AddressInfo).port;
    sitePort = backendPort + 1;
    const site = createServer((req, res) => {
      void handler(req, res, `http://127.0.0.1:${backendPort}`, `http://127.0.0.1:${sitePort}`);
    });
    const bound = await new Promise<boolean>((resolve) => {
      site.once("error", () => resolve(false));
      site.listen(sitePort, "127.0.0.1", () => resolve(true));
    });
    if (bound) {
      servers.push(backend, site);
      return { backendUrl: `http://127.0.0.1:${backendPort}`, siteUrl: `http://127.0.0.1:${sitePort}` };
    }
    await new Promise<void>((resolve) => backend.close(() => resolve()));
  }
  throw new Error("Could not bind an adjacent backend/site port pair on 127.0.0.1.");
}

function waitForState(
  states: DesktopAuthState[],
  predicate: (state: DesktopAuthState) => boolean,
  register: (fn: (state: DesktopAuthState) => void) => void,
): Promise<DesktopAuthState> {
  const existing = states.find(predicate);
  if (existing !== undefined) return Promise.resolve(existing);
  return new Promise((resolve) => {
    register((state) => {
      if (predicate(state)) resolve(state);
    });
  });
}

describe("EncryptedAuthStore", () => {
  test("persists encrypted session with 0600 permissions and drops corrupt files", () => {
    const dir = makeTempDir();
    const store = new EncryptedAuthStore(dir, xorSecretBox(true));
    const saved = store.save({
      accessToken: "a1",
      refreshToken: "r-secret-token",
      expiresAt: Date.now() + 600_000,
      sessionEndsAt: Date.now() + 86_400_000,
      reviewer: { id: "u_1", name: "Dana", email: "dana@example.com", pictureUrl: null },
      signInUrl: "http://127.0.0.1:4001",
      backendUrl: "http://127.0.0.1:4000",
    });
    expect(saved.persisted).toBe(true);

    const filePath = join(dir, "auth-session.enc");
    expect(existsSync(filePath)).toBe(true);
    expect(statSync(filePath).mode & 0o777).toBe(0o600);
    expect(readFileSync(filePath, "utf8")).not.toContain("r-secret-token");

    const loaded = store.load();
    expect(loaded?.persisted).toBe(true);
    expect(loaded?.session.refreshToken).toBe("r-secret-token");

    writeFileSync(filePath, Buffer.from("corrupt-bytes"));
    expect(store.load()).toBeNull();
    expect(existsSync(filePath)).toBe(false);
  });

  test("never writes plaintext refresh tokens when encryption is unavailable and removes stale unencrypted files", () => {
    const dir = makeTempDir();
    const filePath = join(dir, "auth-session.enc");
    writeFileSync(filePath, JSON.stringify({ refreshToken: "stale-plaintext" }), { mode: 0o600 });

    const store = new EncryptedAuthStore(dir, xorSecretBox(false));
    expect(store.load()).toBeNull();
    expect(existsSync(filePath)).toBe(false);

    writeFileSync(filePath, JSON.stringify({ refreshToken: "stale-plaintext-2" }), { mode: 0o600 });
    const saved = store.save({
      accessToken: "a1",
      refreshToken: "mem-only-refresh",
      expiresAt: Date.now() + 600_000,
      sessionEndsAt: Date.now() + 86_400_000,
      reviewer: { id: "u_1", name: "Dana", email: "dana@example.com", pictureUrl: null },
      signInUrl: "http://127.0.0.1:4001",
      backendUrl: "http://127.0.0.1:4000",
    });
    expect(saved.persisted).toBe(false);
    expect(existsSync(filePath)).toBe(false);
    expect(store.load()).toEqual({
      persisted: false,
      session: expect.objectContaining({ refreshToken: "mem-only-refresh" }),
    });
  });
});

describe("DesktopAuthManager", () => {
  test("completes device flow over ephemeral HTTP, handles slow_down, never leaks refreshToken in public state", async () => {
    let pollCount = 0;
    const sleepCalls: number[] = [];
    const openedUrls: string[] = [];
    const revocations: unknown[] = [];

    const { backendUrl, siteUrl } = await startPairedMockBackend(async (req, res, backendOrigin, siteOrigin) => {
      if (req.url === "/critiqs/config") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ protocol: 5, signInUrl: siteOrigin, deviceSignIn: true, deviceSessions: true }));
        return;
      }
      if (req.url === "/auth/device/start") {
        const body = await readJsonBody(req);
        expect(body).toEqual({ keepSignedIn: true, backend: backendOrigin, site: siteOrigin });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            deviceCode: "dev-secret",
            userCode: "BCDF-GHJK",
            verificationUrl: "https://evil.example/phish",
            expiresIn: 600,
            interval: 1,
            backend: backendOrigin,
            site: siteOrigin,
          }),
        );
        return;
      }
      if (req.url === "/auth/device/token") {
        pollCount += 1;
        if (pollCount === 1) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "authorization_pending" }));
          return;
        }
        if (pollCount === 2) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "slow_down" }));
          return;
        }
        const now = Date.now();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            accessToken: fakeJwt({ sub: "rev_123", name: "Dana", email: "dana@example.com", exp: Math.floor((now + 900_000) / 1000) }),
            refreshToken: "refresh-super-secret",
            expiresAt: now + 900_000,
            sessionEndsAt: now + 90 * 86_400_000,
            reviewer: { name: "Dana", email: "dana@example.com" },
            backend: backendOrigin,
            site: siteOrigin,
          }),
        );
        return;
      }
      if (req.url === "/auth/sign-out") {
        revocations.push({ origin: req.headers.origin, body: await readJsonBody(req) });
        res.writeHead(204).end();
        return;
      }
      res.writeHead(404).end();
    });

    const states: DesktopAuthState[] = [];
    const listeners: ((s: DesktopAuthState) => void)[] = [];
    const store = new EncryptedAuthStore(makeTempDir(), xorSecretBox(true));
    const manager = new DesktopAuthManager({
      backendUrl,
      store,
      openVerificationUrl: (url) => {
        openedUrls.push(url);
      },
      onStateChanged: (state) => {
        states.push(state);
        for (const fn of listeners) fn(state);
      },
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
    });

    const started = await manager.startDeviceSignIn();
    expect(started.status).toBe("awaiting-approval");
    // Always opens the sign-in service's own /auth/device, never the untrusted response field.
    expect(openedUrls).toEqual([`${siteUrl}/auth/device`]);

    const signedIn = await waitForState(
      states,
      (s) => s.status === "signed-in",
      (fn) => listeners.push(fn),
    );
    expect(signedIn).toMatchObject({
      status: "signed-in",
      persisted: true,
      encryptionAvailable: true,
      reviewer: { id: "rev_123", name: "Dana", email: "dana@example.com", pictureUrl: null },
    });
    expect(JSON.stringify(signedIn)).not.toContain("refresh-super-secret");
    expect(JSON.stringify(manager.getPublicState())).not.toContain("refresh-super-secret");
    expect(sleepCalls).toEqual([1000, 1000, 6000]);
    expect(manager.getDeploymentUrls()).toEqual({ backendUrl, siteUrl, signInUrl: siteUrl });
    expect(await manager.getAccessToken()).toBeString();
    expect(revocations).toEqual([]);
  });

  test("revokes session if approval binding mismatches on token poll", async () => {
    const revocations: { origin: string | undefined; body: Record<string, unknown> }[] = [];
    const { backendUrl } = await startPairedMockBackend(async (req, res, backendOrigin, siteOrigin) => {
      if (req.url === "/critiqs/config") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ protocol: 5, signInUrl: siteOrigin, deviceSignIn: true, deviceSessions: true }));
        return;
      }
      if (req.url === "/auth/device/start") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            deviceCode: "dev-1",
            userCode: "BCDF-GHJK",
            expiresIn: 600,
            interval: 1,
            backend: backendOrigin,
            site: siteOrigin,
          }),
        );
        return;
      }
      if (req.url === "/auth/device/token") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            accessToken: fakeJwt({ sub: "rev_x", exp: Math.floor((Date.now() + 600_000) / 1000) }),
            refreshToken: "should-revoke",
            expiresAt: Date.now() + 600_000,
            backend: "https://other.example.com",
            site: siteOrigin,
          }),
        );
        return;
      }
      if (req.url === "/auth/sign-out") {
        revocations.push({ origin: req.headers.origin, body: await readJsonBody(req) });
        res.writeHead(204).end();
      }
    });

    const states: DesktopAuthState[] = [];
    const listeners: ((s: DesktopAuthState) => void)[] = [];
    const store = new EncryptedAuthStore(makeTempDir(), xorSecretBox(true));
    const manager = new DesktopAuthManager({
      backendUrl,
      store,
      openVerificationUrl: () => {},
      onStateChanged: (state) => {
        states.push(state);
        for (const fn of listeners) fn(state);
      },
      sleep: async () => {},
    });

    await manager.startDeviceSignIn();
    const failed = await waitForState(
      states,
      (s) => s.status === "signed-out" && s.error !== null,
      (fn) => listeners.push(fn),
    );
    expect(failed.status).toBe("signed-out");
    expect(store.load()).toBeNull();
    expect(revocations).toEqual([
      {
        origin: manager.getDeploymentUrls()?.signInUrl,
        body: { refreshToken: "should-revoke" },
      },
    ]);
  });

  test("allows legacy null binding ONLY for Critiqs Cloud", async () => {
    const cloudBackend = "https://brazen-snail-591.convex.cloud";
    const cloudSite = "https://brazen-snail-591.convex.site";
    const fetchFn = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === `${cloudSite}/critiqs/config`) {
        return Response.json({ protocol: 5, signInUrl: cloudSite, deviceSignIn: true, deviceSessions: true });
      }
      if (url === `${cloudSite}/auth/device/start`) {
        return Response.json({ deviceCode: "d1", userCode: "BCDF-GHJK", expiresIn: 600, interval: 1, backend: null, site: null });
      }
      if (url === `${cloudSite}/auth/device/token`) {
        return Response.json({
          accessToken: fakeJwt({ sub: "rev_cloud", name: "Dana", email: "dana@critiqs.app" }),
          refreshToken: "cloud-refresh",
          expiresAt: Date.now() + 600_000,
          sessionEndsAt: Date.now() + 86_400_000,
          reviewer: { name: "Dana", email: "dana@critiqs.app" },
          backend: null,
          site: null,
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const states: DesktopAuthState[] = [];
    const listeners: ((s: DesktopAuthState) => void)[] = [];
    const manager = new DesktopAuthManager({
      backendUrl: cloudBackend,
      store: new EncryptedAuthStore(makeTempDir(), xorSecretBox(true)),
      fetchFn,
      openVerificationUrl: () => {},
      onStateChanged: (s) => {
        states.push(s);
        for (const fn of listeners) fn(s);
      },
      sleep: async () => {},
    });

    await manager.startDeviceSignIn();
    const signedIn = await waitForState(
      states,
      (s) => s.status === "signed-in",
      (fn) => listeners.push(fn),
    );
    expect(signedIn.status).toBe("signed-in");

    // Non-cloud backend with null binding is rejected at start.
    const customFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://custom.convex.site/critiqs/config") {
        return Response.json({ protocol: 5, signInUrl: "https://custom.convex.site", deviceSignIn: true, deviceSessions: true });
      }
      if (url === "https://custom.convex.site/auth/device/start") {
        return Response.json({ deviceCode: "d2", userCode: "BCDF-GHJK", expiresIn: 600, interval: 1, backend: null, site: null });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const customManager = new DesktopAuthManager({
      backendUrl: "https://custom.convex.cloud",
      store: new EncryptedAuthStore(makeTempDir(), xorSecretBox(true)),
      fetchFn: customFetch,
      openVerificationUrl: () => {},
    });
    const refused = await customManager.startDeviceSignIn();
    expect(refused.status).toBe("signed-out");
    expect(refused.status === "signed-out" && refused.error).toContain("binding");
  });

  test("single-flight refresh pre-persists nextRefreshToken, retries idempotently after transient failure, handles 401, rename, and sign-out", async () => {
    const refreshCalls: { origin: string | undefined; body: Record<string, unknown> }[] = [];
    const profileCalls: { origin: string | undefined; body: Record<string, unknown> }[] = [];
    const signOutCalls: { origin: string | undefined; body: Record<string, unknown> }[] = [];
    let failMode: "none" | "500" | "401" = "500";
    let nowMs = 1_700_000_000_000;

    const { origin: signInOrigin } = await startServer(async (req, res) => {
      if (req.url === "/auth/refresh") {
        const body = await readJsonBody(req);
        refreshCalls.push({ origin: req.headers.origin, body });
        if (failMode === "500") {
          res.writeHead(500).end("boom");
          return;
        }
        if (failMode === "401") {
          res.writeHead(401).end("Signed out");
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            accessToken: fakeJwt({ sub: "rev_1", name: "Dana New", email: "dana@example.com" }),
            refreshToken: body.nextRefreshToken,
            expiresAt: nowMs + 900_000,
          }),
        );
        return;
      }
      if (req.url === "/auth/profile") {
        profileCalls.push({ origin: req.headers.origin, body: await readJsonBody(req) });
        res.writeHead(204).end();
        return;
      }
      if (req.url === "/auth/sign-out") {
        signOutCalls.push({ origin: req.headers.origin, body: await readJsonBody(req) });
        res.writeHead(204).end();
        return;
      }
      res.writeHead(404).end();
    });

    const store = new EncryptedAuthStore(makeTempDir(), xorSecretBox(true));
    store.save({
      accessToken: "old-access",
      refreshToken: "r1",
      expiresAt: nowMs + 30_000,
      sessionEndsAt: nowMs + 86_400_000,
      reviewer: { id: "rev_1", name: "Dana", email: "dana@example.com", pictureUrl: null },
      signInUrl: signInOrigin,
      backendUrl: "http://127.0.0.1:49999",
    });

    const manager = new DesktopAuthManager({
      backendUrl: "http://127.0.0.1:49999",
      store,
      openVerificationUrl: () => {},
      now: () => nowMs,
    });

    // Transient 500 keeps session and pre-persisted nextRefreshToken.
    expect(await manager.getAccessToken({ forceRefresh: true })).toBeNull();
    const afterFailure = store.load()?.session;
    expect(afterFailure?.refreshToken).toBe("r1");
    expect(afterFailure?.nextRefreshToken).toBeString();
    const pendingNext = afterFailure!.nextRefreshToken!;

    // Concurrent calls share one refresh request reusing the exact saved nextRefreshToken.
    failMode = "none";
    const [t1, t2] = await Promise.all([manager.getAccessToken(), manager.getAccessToken()]);
    expect(t1).toBe(t2);
    expect(refreshCalls).toHaveLength(2);
    expect(refreshCalls[0]).toEqual({ origin: signInOrigin, body: { refreshToken: "r1", nextRefreshToken: pendingNext } });
    expect(refreshCalls[1]).toEqual({ origin: signInOrigin, body: { refreshToken: "r1", nextRefreshToken: pendingNext } });
    expect(store.load()?.session.refreshToken).toBe(pendingNext);
    expect(store.load()?.session.nextRefreshToken).toBeUndefined();

    // setDisplayName posts /auth/profile with Origin and forces token refresh.
    expect(await manager.setDisplayName("Dana New")).toBe(true);
    expect(profileCalls).toEqual([{ origin: signInOrigin, body: { refreshToken: pendingNext, name: "Dana New" } }]);
    expect(refreshCalls).toHaveLength(3);
    const rotated = store.load()!.session.refreshToken;
    expect(manager.getPublicState()).toMatchObject({ status: "signed-in", reviewer: { name: "Dana New" } });

    // Force a transient failure so a new pending nextRefreshToken exists during signOut.
    failMode = "500";
    expect(await manager.getAccessToken({ forceRefresh: true })).toBeNull();
    const pendingOnSignOut = store.load()!.session.nextRefreshToken!;

    await manager.signOut();
    expect(manager.getPublicState().status).toBe("signed-out");
    expect(store.load()).toBeNull();
    expect(signOutCalls).toEqual([
      { origin: signInOrigin, body: { refreshToken: rotated } },
      { origin: signInOrigin, body: { refreshToken: pendingOnSignOut } },
    ]);

    // 401 clears session and emits signed-out.
    store.save({
      accessToken: "expiring",
      refreshToken: "r-dead",
      expiresAt: nowMs + 10_000,
      sessionEndsAt: nowMs + 86_400_000,
      reviewer: { id: "rev_1", name: "Dana", email: "dana@example.com", pictureUrl: null },
      signInUrl: signInOrigin,
      backendUrl: "http://127.0.0.1:49999",
    });
    const manager2 = new DesktopAuthManager({
      backendUrl: "http://127.0.0.1:49999",
      store,
      openVerificationUrl: () => {},
      now: () => nowMs,
    });
    failMode = "401";
    expect(await manager2.getAccessToken()).toBeNull();
    expect(manager2.getPublicState().status).toBe("signed-out");
    expect(store.load()).toBeNull();
  });

  test("refuses non-loopback HTTP targets, redirects, and cancels pending polling cleanly", async () => {
    const insecure = new DesktopAuthManager({
      backendUrl: "http://example.com",
      store: new EncryptedAuthStore(makeTempDir(), xorSecretBox(true)),
      openVerificationUrl: () => {},
    });
    const insecureState = await insecure.startDeviceSignIn();
    expect(insecureState.status).toBe("signed-out");
    expect(insecureState.status === "signed-out" && insecureState.error).toContain("HTTPS");

    const { backendUrl } = await startPairedMockBackend((req, res) => {
      if (req.url === "/critiqs/config") {
        res.writeHead(307, { Location: "http://127.0.0.1:1/evil" }).end();
        return;
      }
      res.writeHead(404).end();
    });
    const redirected = new DesktopAuthManager({
      backendUrl,
      store: new EncryptedAuthStore(makeTempDir(), xorSecretBox(true)),
      openVerificationUrl: () => {},
    });
    const redirectState = await redirected.startDeviceSignIn();
    expect(redirectState.status).toBe("signed-out");
    expect(redirectState.status === "signed-out" && redirectState.error).toContain("redirect");

    let cancelledDuringSleep = false;
    const cancelPair = await startPairedMockBackend((req, res, backendOrigin, siteOrigin) => {
      if (req.url === "/critiqs/config") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ protocol: 5, signInUrl: siteOrigin, deviceSignIn: true, deviceSessions: true }));
        return;
      }
      if (req.url === "/auth/device/start") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            deviceCode: "dev-cancel",
            userCode: "BCDF-GHJK",
            expiresIn: 600,
            interval: 5,
            backend: backendOrigin,
            site: siteOrigin,
          }),
        );
        return;
      }
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "authorization_pending" }));
    });
    const cancelManager = new DesktopAuthManager({
      backendUrl: cancelPair.backendUrl,
      store: new EncryptedAuthStore(makeTempDir(), xorSecretBox(true)),
      openVerificationUrl: () => {},
      sleep: (_ms, signal) =>
        new Promise((resolve) => {
          signal?.addEventListener("abort", () => {
            cancelledDuringSleep = true;
            resolve();
          });
        }),
    });
    expect((await cancelManager.startDeviceSignIn()).status).toBe("awaiting-approval");
    expect(cancelManager.cancelDeviceSignIn()).toEqual({
      status: "signed-out",
      encryptionAvailable: true,
      error: null,
    });
    expect(cancelledDuringSleep).toBe(true);
  });

  test("keeps session strictly in memory with persisted: false when encryption is unavailable", async () => {
    const dir = makeTempDir();
    const store = new EncryptedAuthStore(dir, xorSecretBox(false));
    const { backendUrl } = await startPairedMockBackend((req, res, backendOrigin, siteOrigin) => {
      if (req.url === "/critiqs/config") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ protocol: 5, signInUrl: siteOrigin, deviceSignIn: true, deviceSessions: true }));
        return;
      }
      if (req.url === "/auth/device/start") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            deviceCode: "dev-mem",
            userCode: "BCDF-GHJK",
            expiresIn: 600,
            interval: 1,
            backend: backendOrigin,
            site: siteOrigin,
          }),
        );
        return;
      }
      if (req.url === "/auth/device/token") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            accessToken: fakeJwt({ sub: "rev_mem", name: "Dana", email: "dana@example.com" }),
            refreshToken: "never-write-me",
            expiresAt: Date.now() + 600_000,
            sessionEndsAt: Date.now() + 86_400_000,
            reviewer: { name: "Dana", email: "dana@example.com" },
            backend: backendOrigin,
            site: siteOrigin,
          }),
        );
      }
    });
    const states: DesktopAuthState[] = [];
    const listeners: ((s: DesktopAuthState) => void)[] = [];
    const manager = new DesktopAuthManager({
      backendUrl,
      store,
      openVerificationUrl: () => {},
      onStateChanged: (state) => {
        states.push(state);
        for (const fn of listeners) fn(state);
      },
      sleep: async () => {},
    });

    await manager.startDeviceSignIn();
    const signedIn = await waitForState(
      states,
      (s) => s.status === "signed-in",
      (fn) => listeners.push(fn),
    );
    expect(signedIn).toMatchObject({ status: "signed-in", persisted: false, encryptionAvailable: false });
    expect(existsSync(join(dir, "auth-session.enc"))).toBe(false);
  });

  test("cancelling during /auth/device/start never emits awaiting-approval, opens browser, or polls", async () => {
    let browserOpened = false;
    let pollHits = 0;
    let resolveStart!: () => void;
    const startEntered = new Promise<void>((resolve) => {
      resolveStart = resolve;
    });
    let releaseStart!: () => void;
    const startGate = new Promise<void>((resolve) => {
      releaseStart = resolve;
    });
    const pair = await startPairedMockBackend(async (req, res, backendOrigin, siteOrigin) => {
      if (req.url === "/critiqs/config") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ protocol: 5, signInUrl: siteOrigin, deviceSignIn: true, deviceSessions: true }));
        return;
      }
      if (req.url === "/auth/device/start") {
        resolveStart();
        await startGate;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            deviceCode: "late-code",
            userCode: "BCDF-GHJK",
            expiresIn: 600,
            interval: 1,
            backend: backendOrigin,
            site: siteOrigin,
          }),
        );
        return;
      }
      if (req.url === "/auth/device/token") {
        pollHits += 1;
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "authorization_pending" }));
      }
    });

    const states: DesktopAuthState[] = [];
    const manager = new DesktopAuthManager({
      backendUrl: pair.backendUrl,
      store: new EncryptedAuthStore(makeTempDir(), xorSecretBox(true)),
      openVerificationUrl: () => {
        browserOpened = true;
      },
      onStateChanged: (state) => states.push(state),
      sleep: async () => {},
    });

    const startPromise = manager.startDeviceSignIn();
    await startEntered;
    manager.cancelDeviceSignIn();
    releaseStart();
    const result = await startPromise;

    expect(result.status).toBe("signed-out");
    expect(states.some((state) => state.status === "awaiting-approval")).toBe(false);
    expect(browserOpened).toBe(false);
    expect(pollHits).toBe(0);
  });

  test("setDisplayName completes pending nextRefreshToken, waits for refresh, and ignores stale 401", async () => {
    const refreshNextTokens: string[] = [];
    const profileTokens: string[] = [];
    let refreshAttempt = 0;
    const pair = await startPairedMockBackend(async (req, res, backendOrigin, siteOrigin) => {
      if (req.url === "/critiqs/config") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ protocol: 5, signInUrl: siteOrigin, deviceSignIn: true, deviceSessions: true }));
        return;
      }
      if (req.url === "/auth/refresh") {
        const body = await readJsonBody(req);
        refreshNextTokens.push(String(body.nextRefreshToken));
        refreshAttempt += 1;
        if (refreshAttempt === 1) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "invalid_request" }));
          return;
        }
        const next = String(body.nextRefreshToken);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            accessToken: fakeJwt({ sub: "rev_rn", name: "Renamed", email: "rn@example.com" }),
            refreshToken: next,
            expiresAt: Date.now() + 600_000,
            backend: backendOrigin,
            site: siteOrigin,
          }),
        );
        return;
      }
      if (req.url === "/auth/profile") {
        const body = await readJsonBody(req);
        profileTokens.push(String(body.refreshToken));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      }
    });

    const dir = makeTempDir();
    const box = xorSecretBox(true);
    const seedStore = new EncryptedAuthStore(dir, box);
    seedStore.save({
      accessToken: fakeJwt({ sub: "rev_rn", name: "Old", email: "rn@example.com" }),
      refreshToken: "rt-1",
      nextRefreshToken: "stale-next",
      expiresAt: Date.now() - 1000,
      sessionEndsAt: Date.now() + 86_400_000,
      reviewer: { id: "rev_rn", name: "Old", email: "rn@example.com", pictureUrl: null },
      backendUrl: pair.backendUrl,
      signInUrl: pair.siteUrl,
    });

    const manager = new DesktopAuthManager({
      backendUrl: pair.backendUrl,
      store: new EncryptedAuthStore(dir, box),
      openVerificationUrl: () => {},
    });

    // First refresh receives HTTP 400 -> must drop "stale-next".
    expect(await manager.getAccessToken({ forceRefresh: true })).toBeNull();
    expect(refreshNextTokens[0]).toBe("stale-next");

    // Second refresh generates a new nextRefreshToken and succeeds.
    expect(await manager.getAccessToken({ forceRefresh: true })).toBeString();
    expect(refreshNextTokens[1]).toBeDefined();
    expect(refreshNextTokens[1]).not.toBe("stale-next");

    // Rename succeeds using the rotated token.
    expect(await manager.setDisplayName("Renamed")).toBe(true);
    expect(profileTokens[0]).toBe(refreshNextTokens[1]);

    // Stale 401 when refreshToken rotates mid-request must NOT sign the user out.
    let releaseProfile!: () => void;
    let profileStarted!: () => void;
    const profileEntered = new Promise<void>((resolve) => {
      profileStarted = resolve;
    });
    const profileGate = new Promise<void>((resolve) => {
      releaseProfile = resolve;
    });
    let activeRaceToken = "rt-old";
    const racePair = await startPairedMockBackend(async (req, res, backendOrigin, siteOrigin) => {
      if (req.url === "/auth/profile") {
        const body = await readJsonBody(req);
        if (String(body.refreshToken) === "rt-old") {
          profileStarted();
          await profileGate;
        }
        if (String(body.refreshToken) !== activeRaceToken) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "unauthorized" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.url === "/auth/refresh") {
        const body = await readJsonBody(req);
        activeRaceToken = String(body.nextRefreshToken);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            accessToken: fakeJwt({ sub: "rev_race", name: "Race", email: "race@example.com" }),
            refreshToken: activeRaceToken,
            expiresAt: Date.now() + 600_000,
            backend: backendOrigin,
            site: siteOrigin,
          }),
        );
      }
    });
    const raceDir = makeTempDir();
    const raceStore = new EncryptedAuthStore(raceDir, box);
    raceStore.save({
      accessToken: fakeJwt({ sub: "rev_race", name: "Race", email: "race@example.com" }),
      refreshToken: "rt-old",
      expiresAt: Date.now() + 600_000,
      sessionEndsAt: Date.now() + 86_400_000,
      reviewer: { id: "rev_race", name: "Race", email: "race@example.com", pictureUrl: null },
      backendUrl: racePair.backendUrl,
      signInUrl: racePair.siteUrl,
    });
    const raceManager = new DesktopAuthManager({
      backendUrl: racePair.backendUrl,
      store: new EncryptedAuthStore(raceDir, box),
      openVerificationUrl: () => {},
    });
    const renamePromise = raceManager.setDisplayName("New Name");
    await profileEntered;
    await raceManager.getAccessToken({ forceRefresh: true });
    releaseProfile();
    expect(await renamePromise).toBe(true);
    expect(raceManager.getPublicState().status).toBe("signed-in");
  });

  test("setDisplayName survives 401 arriving before an overlapping refresh resolves and retries once", async () => {
    let profileCalls = 0;
    let signOutHits = 0;
    let firstProfileEntered!: () => void;
    const firstProfileStarted = new Promise<void>((resolve) => {
      firstProfileEntered = resolve;
    });
    let releaseFirstProfile!: () => void;
    const firstProfileGate = new Promise<void>((resolve) => {
      releaseFirstProfile = resolve;
    });
    let refreshEntered!: () => void;
    const refreshStarted = new Promise<void>((resolve) => {
      refreshEntered = resolve;
    });
    let releaseRefresh!: () => void;
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    let rotatedToken = "";

    const overlapPair = await startPairedMockBackend(async (req, res, backendOrigin, siteOrigin) => {
      if (req.url === "/auth/profile") {
        const body = await readJsonBody(req);
        profileCalls += 1;
        if (profileCalls === 1) {
          firstProfileEntered();
          await firstProfileGate;
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "unauthorized" }));
          return;
        }
        expect(String(body.refreshToken)).toBe(rotatedToken);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.url === "/auth/refresh") {
        const body = await readJsonBody(req);
        rotatedToken = String(body.nextRefreshToken);
        refreshEntered();
        await refreshGate;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            accessToken: fakeJwt({ sub: "rev_overlap", name: "Overlap Renamed", email: "ov@example.com" }),
            refreshToken: rotatedToken,
            expiresAt: Date.now() + 600_000,
            backend: backendOrigin,
            site: siteOrigin,
          }),
        );
        return;
      }
      if (req.url === "/auth/sign-out") {
        signOutHits += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      }
    });

    const box = xorSecretBox(true);
    const dir = makeTempDir();
    new EncryptedAuthStore(dir, box).save({
      accessToken: fakeJwt({ sub: "rev_overlap", name: "Old", email: "ov@example.com" }),
      refreshToken: "rt-old",
      expiresAt: Date.now() + 600_000,
      sessionEndsAt: Date.now() + 86_400_000,
      reviewer: { id: "rev_overlap", name: "Old", email: "ov@example.com", pictureUrl: null },
      backendUrl: overlapPair.backendUrl,
      signInUrl: overlapPair.siteUrl,
    });

    const manager = new DesktopAuthManager({
      backendUrl: overlapPair.backendUrl,
      store: new EncryptedAuthStore(dir, box),
      openVerificationUrl: () => {},
    });

    const renamePromise = manager.setDisplayName("Overlap Renamed");
    await firstProfileStarted;
    const refreshPromise = manager.getAccessToken({ forceRefresh: true });
    await refreshStarted;
    // Deliver 401 BEFORE /auth/refresh responds.
    releaseFirstProfile();
    await Promise.resolve();
    await Promise.resolve();
    releaseRefresh();

    expect(await refreshPromise).toBeString();
    expect(await renamePromise).toBe(true);
    expect(profileCalls).toBe(2);
    expect(signOutHits).toBe(0);
    expect(manager.getPublicState().status).toBe("signed-in");
  });

  test("setDisplayName aborts without calling /auth/profile when pending nextRefreshToken refresh fails", async () => {
    let profileHits = 0;
    const netFailPair = await startPairedMockBackend((req, res) => {
      if (req.url === "/auth/profile") {
        profileHits += 1;
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      if (req.url === "/auth/refresh") {
        res.destroy();
      }
    });

    const box = xorSecretBox(true);
    const dir = makeTempDir();
    new EncryptedAuthStore(dir, box).save({
      accessToken: fakeJwt({ sub: "rev_pending", name: "Pending", email: "p@example.com" }),
      refreshToken: "rt-1",
      nextRefreshToken: "pending-next",
      expiresAt: Date.now() + 600_000,
      sessionEndsAt: Date.now() + 86_400_000,
      reviewer: { id: "rev_pending", name: "Pending", email: "p@example.com", pictureUrl: null },
      backendUrl: netFailPair.backendUrl,
      signInUrl: netFailPair.siteUrl,
    });

    const manager = new DesktopAuthManager({
      backendUrl: netFailPair.backendUrl,
      store: new EncryptedAuthStore(dir, box),
      openVerificationUrl: () => {},
    });

    expect(await manager.setDisplayName("Should Wait")).toBe(false);
    expect(profileHits).toBe(0);
    expect(manager.getPublicState().status).toBe("signed-in");
  });
});

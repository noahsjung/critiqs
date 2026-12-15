import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accessTokenFor, beginSignIn, credentialsFile, legacyCredentialsFile, listMockups, listProjects, MAX_INLINE_IMAGE_BYTES, parseTime, postReply, readFilters, readMockup, readProject, readScreenshot, signOutComputer, threadIdOf } from "../bin/agent.mjs";
import { findElements } from "../bin/markup.mjs";
import { parseCommand } from "../bin/cli.mjs";
import { createTools, TOOLS } from "../bin/mcp.mjs";
import { startRemoteSignIn } from "../bin/setup.mjs";

// Reading feedback from the command line: where the sign-in is kept, filters,
// links, and refusals. The end-to-end flow against the real backend is in
// packages/backend/test/agent-tools-contract.test.ts.

const folders: string[] = [];
afterEach(() => folders.splice(0).forEach((folder) => rmSync(folder, { recursive: true, force: true })));
/** A sign-in approved for the backend at https://team.example, which serves its own screenshots. */
const TEAM_BINDING = { backend: "https://team.example", site: "https://team.example" };

const folder = () => {
  const made = mkdtempSync(join(tmpdir(), "critiqs-agent-cli-"));
  folders.push(made);
  return made;
};

test("the sign-in is kept in the user's configuration folder, or where CRITIQS_CONFIG_DIR says", () => {
  expect(credentialsFile({ CRITIQS_CONFIG_DIR: "/secure/critiqs" })).toBe("/secure/critiqs/sign-in.v2.json");
  expect(credentialsFile({ XDG_CONFIG_HOME: "/home/dana/.config-x" }, "linux")).toBe("/home/dana/.config-x/critiqs/sign-in.v2.json");
  expect(credentialsFile({}, "darwin")).toEndWith("/.config/critiqs/sign-in.v2.json");
  // Beside the file versions before format 2 kept, which they may still write.
  expect(legacyCredentialsFile(credentialsFile({ CRITIQS_CONFIG_DIR: "/secure/critiqs" }))).toBe("/secure/critiqs/sign-in.json");
  expect(credentialsFile({ APPDATA: "C:\\Users\\Dana\\AppData\\Roaming" }, "win32")).toContain("critiqs");
});

test("a computer that never signed in is told how to sign in, without asking the network", async () => {
  const env = { CRITIQS_CONFIG_DIR: folder() };
  const fetchFn = (async () => {
    throw new Error("No request expected");
  }) as unknown as typeof fetch;
  await expect(accessTokenFor("https://auth.example", { backendUrl: "https://brazen-snail-591.convex.cloud", env, fetchFn })).rejects.toThrow(
    "critiqs_sign_in tool, or run `npx critiqs sign-in`",
  );
  await expect(accessTokenFor("https://auth.example", { backendUrl: "https://team.example", env, fetchFn })).rejects.toThrow(
    "run `npx critiqs sign-in --backend 'https://team.example'`",
  );
});

test("a lock left by a process that died is taken over, so renewal doesn't hang", async () => {
  const config = folder();
  const env = { CRITIQS_CONFIG_DIR: config };
  writeFileSync(
    join(config, "sign-in.v2.json"),
    JSON.stringify({
      version: 2,
      services: {
        "https://auth.example": {
          origin: "https://auth.example",
          bindings: [{ backend: "https://team.example", site: "https://team.example" }],
          refreshToken: "r1",
          accessToken: "old",
          accessExpiresAt: 0,
        },
      },
    }),
  );
  const lock = join(config, "sign-in.v2.json.lock");
  writeFileSync(lock, "");
  const longAgo = new Date(Date.now() - 60_000);
  utimesSync(lock, longAgo, longAgo);
  const requests: { url: string; origin: string | null; body: string }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    requests.push({ url, origin: new Headers(init.headers).get("Origin"), body: String(init.body) });
    return Response.json({ accessToken: "new", refreshToken: "r2", expiresAt: Date.now() + 900_000 });
  }) as unknown as typeof fetch;
  expect(await accessTokenFor("https://auth.example", { backendUrl: "https://team.example", env, fetchFn })).toBe("new");
  expect(requests.map(({ body, ...request }) => ({ ...request, refreshToken: JSON.parse(body).refreshToken }))).toEqual([
    { url: "https://auth.example/auth/refresh", origin: "https://auth.example", refreshToken: "r1" },
  ]);
  expect(JSON.parse(readFileSync(join(config, "sign-in.v2.json"), "utf8")).services["https://auth.example"]).toMatchObject({ refreshToken: "r2", accessToken: "new" });
  expect(existsSync(lock)).toBe(false);
  // Fresh tokens are reused without asking again.
  expect(await accessTokenFor("https://auth.example", { backendUrl: "https://team.example", env, fetchFn })).toBe("new");
  expect(requests).toHaveLength(1);
});

test("a renewal that finishes after this computer signed out doesn't sign it back in, and ends the new session", async () => {
  const config = folder();
  const env = { CRITIQS_CONFIG_DIR: config };
  const file = join(config, "sign-in.v2.json");
  writeFileSync(file, JSON.stringify({ version: 2, services: { "https://auth.example": { origin: "https://auth.example", bindings: [TEAM_BINDING], refreshToken: "r1", accessToken: "old", accessExpiresAt: 0 } } }));
  const ended: string[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    if (url.endsWith("/auth/sign-out")) {
      ended.push(JSON.parse(String(init.body)).refreshToken);
      return new Response(null, { status: 204 });
    }
    // While this process waited (suspended past the lock's age), another signed this computer out.
    writeFileSync(file, JSON.stringify({ version: 2, services: {} }));
    return Response.json({ accessToken: "new", refreshToken: "r2", expiresAt: Date.now() + 900_000 });
  }) as unknown as typeof fetch;
  await expect(accessTokenFor("https://auth.example", { backendUrl: "https://team.example", env, fetchFn })).rejects.toThrow("isn't signed in");
  expect(JSON.parse(readFileSync(file, "utf8")).services).toEqual({});
  expect(ended).toEqual(["r2"]);
});

test("a renewal another process already finished with the same replacement is kept, not ended", async () => {
  const config = folder();
  const env = { CRITIQS_CONFIG_DIR: config };
  const file = join(config, "sign-in.v2.json");
  writeFileSync(file, JSON.stringify({ version: 2, services: { "https://auth.example": { origin: "https://auth.example", bindings: [TEAM_BINDING], refreshToken: "r1", accessToken: "old", accessExpiresAt: 0 } } }));
  const ended: string[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (url.endsWith("/auth/sign-out")) {
      ended.push(body.refreshToken);
      return new Response(null, { status: 204 });
    }
    // While this process was suspended, another took over the lock, repeated the same renewal, and saved it.
    const stored = JSON.parse(readFileSync(file, "utf8"));
    stored.services["https://auth.example"] = { origin: "https://auth.example", bindings: [TEAM_BINDING], refreshToken: body.nextRefreshToken, accessToken: "theirs", accessExpiresAt: Date.now() + 900_000 };
    writeFileSync(file, JSON.stringify(stored));
    return Response.json({ accessToken: "mine", refreshToken: body.nextRefreshToken, expiresAt: Date.now() + 900_000 });
  }) as unknown as typeof fetch;
  expect(await accessTokenFor("https://auth.example", { backendUrl: "https://team.example", env, fetchFn })).toBeString();
  expect(ended).toEqual([]);
  expect(JSON.parse(readFileSync(file, "utf8")).services["https://auth.example"].accessToken).toBe("theirs");
});

test("a renewal answered after another process renewed further ends its token only if still current", async () => {
  const config = folder();
  const env = { CRITIQS_CONFIG_DIR: config };
  const file = join(config, "sign-in.v2.json");
  writeFileSync(file, JSON.stringify({ version: 2, services: { "https://auth.example": { origin: "https://auth.example", bindings: [TEAM_BINDING], refreshToken: "r1", accessToken: "old", accessExpiresAt: 0 } } }));
  const signOuts: unknown[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (url.endsWith("/auth/sign-out")) {
      signOuts.push(body);
      return new Response(null, { status: 204 });
    }
    // While suspended, another process finished this renewal and then renewed again, to r3.
    const stored = JSON.parse(readFileSync(file, "utf8"));
    stored.services["https://auth.example"] = { origin: "https://auth.example", bindings: [TEAM_BINDING], refreshToken: "r3", accessToken: "theirs", accessExpiresAt: Date.now() + 900_000 };
    writeFileSync(file, JSON.stringify(stored));
    return Response.json({ accessToken: "mine", refreshToken: body.nextRefreshToken, expiresAt: Date.now() + 900_000 });
  }) as unknown as typeof fetch;
  expect(await accessTokenFor("https://auth.example", { backendUrl: "https://team.example", env, fetchFn })).toBe("theirs");
  expect(signOuts).toEqual([{ refreshToken: expect.any(String), onlyIfCurrent: true }]);
});

test("a sign-in service that can't keep a computer signed in yet is refused clearly, before any code is shown", async () => {
  const started: string[] = [];
  const fetchFn = (async (url: string) => {
    if (url.endsWith("/critiqs/config")) return Response.json({ protocol: 5, signInUrl: "https://auth.example", deviceSignIn: true });
    started.push(url);
    return Response.json({});
  }) as unknown as typeof fetch;
  await expect(startRemoteSignIn({ signInUrl: "https://auth.example", backendUrl: "https://team.example", fetchFn, keepSignedIn: true })).rejects.toThrow(
    "runs an older version that can't keep this computer signed in with a code yet. Its operator needs to deploy the current Critiqs backend",
  );
  expect(started).toEqual([]);
});

test("times are dates, date-times, or ages; a date alone ends a range at the end of that day", () => {
  const now = Date.parse("2026-11-09T12:00:00Z");
  expect(parseTime("2026-10-01", "since", now)).toBe(Date.parse("2026-10-01T00:00:00Z"));
  expect(parseTime("2026-10-01", "until", now, true)).toBe(Date.parse("2026-10-01T23:59:59.999Z"));
  expect(parseTime("2026-10-01T09:30:00+02:00", "since", now)).toBe(Date.parse("2026-10-01T07:30:00Z"));
  expect(parseTime("7d", "since", now)).toBe(now - 7 * 86_400_000);
  expect(parseTime("12h", "since", now)).toBe(now - 12 * 3_600_000);
  expect(parseTime("2w", "since", now)).toBe(now - 14 * 86_400_000);
  expect(parseTime("", "since", now)).toBeNull();
  expect(() => parseTime("yesterday", "since", now)).toThrow("since must be a date");
  expect(readFilters({}, now)).toEqual({ status: "open", since: null, until: null, limit: 50, author: null, tag: null, screen: null, text: null });
  expect(() => readFilters({ limit: 501 }, now)).toThrow("limit must be a whole number from 1 to 500");
});

test("threads are named by ID or by a Critiqs link to the thread or one of its messages", () => {
  expect(threadIdOf("k17abc")).toEqual({ threadId: "k17abc", messageId: null });
  expect(threadIdOf("https://planner.example/users/7?tab=roles&critiqs=k17abc.m22def#top")).toEqual({ threadId: "k17abc", messageId: "m22def" });
  expect(threadIdOf("http://localhost:5173/?critiqs=k17abc")).toEqual({ threadId: "k17abc", messageId: null });
  expect(() => threadIdOf("https://planner.example/users/7")).toThrow("no Critiqs thread");
  expect(() => threadIdOf("  ")).toThrow("Give a thread ID or a Critiqs link");
});

test("the command line signs a computer in and out, and the MCP server offers the reading tools", () => {
  expect(parseCommand(["sign-in"])).toMatchObject({ command: "sign-in", signIn: null, target: null });
  expect(parseCommand(["sign-in", "--remote", "--backend", "https://team.convex.cloud"])).toMatchObject({ signIn: "remote", target: "https://team.convex.cloud" });
  expect(parseCommand(["sign-out"])).toMatchObject({ command: "sign-out" });
  expect(parseCommand(["sign-in", "extra"])).toEqual({ error: "Unexpected argument extra." });
  const names = TOOLS.map((tool) => tool.name);
  for (const name of ["critiqs_projects", "critiqs_project", "critiqs_comments", "critiqs_thread", "critiqs_screenshot", "critiqs_mockups", "critiqs_mockup", "critiqs_sign_in", "critiqs_sign_in_finish", "critiqs_sign_out"]) {
    expect(names).toContain(name);
  }
  const projects = TOOLS.find((tool) => tool.name === "critiqs_projects")!;
  expect(projects.annotations).toEqual({ readOnlyHint: true });
  const project = TOOLS.find((tool) => tool.name === "critiqs_project")!;
  expect((project.inputSchema as { required: string[] }).required).toEqual(["projectId"]);
  expect(project.annotations).toEqual({ readOnlyHint: true });
  const comments = TOOLS.find((tool) => tool.name === "critiqs_comments")!;
  expect((comments.inputSchema as { required: string[] }).required).toEqual(["projectId"]);
  expect(comments.annotations).toEqual({ readOnlyHint: true });
});

// A team backend whose sign-in service is itself, as the tools see it over HTTP.
const TEAM = "https://team.convex.cloud";
const TEAM_SITE = "https://team.convex.site";
/** What a current sign-in service says its approval page names for TEAM. */
const SHOWN = { backend: TEAM, site: TEAM_SITE };

function team(handle: (path: string, init: RequestInit) => Response | Promise<Response | undefined> | undefined) {
  const requests: { path: string; body: string }[] = [];
  const fetchFn = (async (url: string, init: RequestInit = {}) => {
    const { pathname, search } = new URL(url);
    requests.push({ path: `${pathname}${search}`, body: String(init.body ?? "") });
    const answer = await handle(pathname, init);
    if (answer !== undefined) return answer;
    if (pathname === "/critiqs/config") return Response.json({ protocol: 5, signInUrl: TEAM_SITE, deviceSignIn: true, deviceSessions: true });
    throw new Error(`Unexpected ${url}`);
  }) as unknown as typeof fetch;
  return { fetchFn, requests };
}

function signedIn(config: string, entry: Record<string, unknown> = {}) {
  writeFileSync(
    join(config, "sign-in.v2.json"),
    JSON.stringify({ version: 2, services: { [TEAM_SITE]: { origin: TEAM_SITE, bindings: [{ backend: TEAM, site: TEAM_SITE }], refreshToken: "r1", accessToken: "a1", accessExpiresAt: Date.now() + 600_000, reviewer: { name: "Dana", email: "dana@example.com" }, ...entry } } }),
  );
}
const saved = (config: string) => JSON.parse(readFileSync(join(config, "sign-in.v2.json"), "utf8")).services[TEAM_SITE];

test("signing out forgets the sign-in only once the service confirms it ended", async () => {
  const config = folder();
  const env = { CRITIQS_CONFIG_DIR: config };
  signedIn(config);
  for (const failure of [() => new Response("Unavailable", { status: 503 }), () => Promise.reject(new TypeError("fetch failed"))]) {
    const { fetchFn } = team((path) => (path === "/auth/sign-out" ? (failure() as Response) : undefined));
    await expect(signOutComputer({ backendUrl: TEAM, env, fetchFn })).rejects.toThrow("didn't confirm signing out, so this computer is still signed in");
    expect(saved(config)).toMatchObject({ refreshToken: "r1" });
  }
  const { fetchFn, requests } = team((path) => (path === "/auth/sign-out" ? new Response(null, { status: 204 }) : undefined));
  expect(await signOutComputer({ backendUrl: TEAM, env, fetchFn })).toEqual({ reviewer: { name: "Dana", email: "dana@example.com" }, found: true });
  expect(requests.find((request) => request.path === "/auth/sign-out")?.body).toBe('{"refreshToken":"r1"}');
  expect(saved(config)).toBeUndefined();
});

test("every sign-in, with or without a desktop, is the code approval that says the computer stays signed in", async () => {
  for (const [method, env] of [["browser", {}], ["auto", { DISPLAY: ":0" }], ["remote", {}]] as const) {
    const { fetchFn, requests } = team((path) =>
      path === "/auth/device/start"
        ? Response.json({ deviceCode: "secret", userCode: "BCDF-GHJK", verificationUrl: `${TEAM_SITE}/auth/device`, expiresIn: 600, interval: 5, ...SHOWN })
        : undefined,
    );
    const pending = await beginSignIn({ backendUrl: TEAM, method, env: { ...env, CRITIQS_CONFIG_DIR: folder() }, fetchFn, sleep: () => new Promise(() => {}) });
    pending.cancel();
    expect({ url: pending.url, userCode: pending.userCode }).toEqual({ url: `${TEAM_SITE}/auth/device`, userCode: "BCDF-GHJK" });
    expect(pending.method).toBe(method === "auto" ? "browser" : method);
    // The approval page names the backend the sign-in is for.
    expect(requests.find((request) => request.path === "/auth/device/start")?.body).toBe(`{"keepSignedIn":true,"backend":"${TEAM}","site":"${TEAM_SITE}"}`);
  }
});

test("a renewal refused because another process already renewed keeps that process's sign-in", async () => {
  const config = folder();
  const env = { CRITIQS_CONFIG_DIR: config };
  signedIn(config, { accessExpiresAt: 0 });
  const { fetchFn } = team((path) => {
    if (path !== "/auth/refresh") return undefined;
    // Meanwhile, another process (whose lock was taken over) renewed with the same token.
    signedIn(config, { refreshToken: "r2", accessToken: "a2" });
    return new Response("Signed out", { status: 401 });
  });
  expect(await accessTokenFor(TEAM_SITE, { backendUrl: TEAM, env, fetchFn })).toBe("a2");
  expect(saved(config)).toMatchObject({ refreshToken: "r2", accessToken: "a2" });
});

test("a holder whose lock another process took over neither releases it nor writes until that one is done, and keeps the new refresh token", async () => {
  const config = folder();
  const env = { CRITIQS_CONFIG_DIR: config };
  signedIn(config, { accessExpiresAt: 0 });
  const lock = join(config, "sign-in.v2.json.lock");
  const seen: string[] = [];
  const { fetchFn } = team((path) => {
    if (path !== "/auth/refresh") return undefined;
    // Another process took the lock over meanwhile; it is still working.
    rmSync(lock, { recursive: true, force: true });
    mkdirSync(lock);
    writeFileSync(join(lock, "owner"), "another-owner");
    setTimeout(() => {
      seen.push(`other done: lock ${readFileSync(join(lock, "owner"), "utf8")}, refresh token ${saved(config).refreshToken}`);
      rmSync(lock, { recursive: true, force: true });
    }, 300);
    return Response.json({ accessToken: "a2", refreshToken: "r2", expiresAt: Date.now() + 900_000 });
  });
  expect(await accessTokenFor(TEAM_SITE, { backendUrl: TEAM, env, fetchFn })).toBe("a2");
  expect(seen).toEqual(["other done: lock another-owner, refresh token r1"]);
  expect(saved(config)).toMatchObject({ refreshToken: "r2", accessToken: "a2" });
  expect(existsSync(lock)).toBe(false);
});

test("a screenshot too large to return is refused unless it can be saved to a file", async () => {
  const config = folder();
  const env = { CRITIQS_CONFIG_DIR: config };
  signedIn(config);
  const large = new Uint8Array(MAX_INLINE_IMAGE_BYTES + 1);
  const { fetchFn } = team((path, init) => {
    if (path === "/api/query") {
      const page = { _id: "t1", projectId: "p1", capture: { status: "captured" }, anchor: { evidence: { url: "https://p.example/", viewport: { width: 1, height: 1 }, marker: null } }, page: [], isDone: true, continueCursor: "" };
      return JSON.parse(String(init.body)).path === "threads:get" ? Response.json({ status: "success", value: page }) : undefined;
    }
    return path === "/capture" ? new Response(large, { headers: { "Content-Type": "image/png" } }) : undefined;
  });
  await expect(readScreenshot({ thread: "t1", backend: TEAM }, { env, fetchFn, cwd: config })).rejects.toThrow("too large to return here. Ask again with file");
  const result = await readScreenshot({ thread: "t1", backend: TEAM, file: "big.png" }, { env, fetchFn, cwd: config });
  expect({ image: result.image, bytes: result.bytes, file: result.file }).toEqual({ image: null, bytes: large.length, file: join(config, "big.png") });
  expect(readFileSync(join(config, "big.png")).length).toBe(large.length);
});

test("readScreenshot returns image/webp captures with base64 payload and mimeType", async () => {
  const config = folder();
  const env = { CRITIQS_CONFIG_DIR: config };
  signedIn(config);
  const webp = new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x12, 0x00, 0x00, 0x00,
    0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c,
    0x05, 0x00, 0x00, 0x00, 0x2f, 0x00, 0x00, 0x00, 0x00, 0x00,
  ]);
  const { fetchFn } = team((path, init) => {
    if (path === "/api/query") {
      const page = { _id: "t1", projectId: "p1", capture: { status: "captured" }, anchor: { evidence: { url: "https://p.example/", viewport: { width: 1, height: 1 }, marker: null } }, page: [], isDone: true, continueCursor: "" };
      return JSON.parse(String(init.body)).path === "threads:get" ? Response.json({ status: "success", value: page }) : undefined;
    }
    return path === "/capture" ? new Response(webp, { headers: { "Content-Type": "image/webp" } }) : undefined;
  });
  const result = await readScreenshot({ thread: "t1", backend: TEAM, file: "shot.webp" }, { env, fetchFn, cwd: config });
  expect(result.mimeType).toBe("image/webp");
  expect(result.bytes).toBe(webp.byteLength);
  expect(result.image).toBe(Buffer.from(webp).toString("base64"));
  expect(new Uint8Array(readFileSync(join(config, "shot.webp")))).toEqual(webp);
});

test("an approval that arrives after the sign-in was cancelled ends that session instead of keeping it", async () => {
  const config = folder();
  let pending: Awaited<ReturnType<typeof beginSignIn>> | null = null;
  const { fetchFn, requests } = team((path) => {
    if (path === "/auth/device/start") {
      return Response.json({ deviceCode: "secret", userCode: "BCDF-GHJK", verificationUrl: `${TEAM_SITE}/auth/device`, expiresIn: 600, interval: 1, ...SHOWN });
    }
    if (path === "/auth/device/token") {
      // Signing out cancels while this poll is in flight; the approval still arrives.
      pending!.cancel();
      return Response.json({ accessToken: "a1", refreshToken: "late", expiresAt: Date.now() + 900_000, sessionEndsAt: Date.now() + 90 * 86_400_000, ...SHOWN });
    }
    if (path === "/auth/sign-out") return new Response(null, { status: 204 });
    return undefined;
  });
  pending = await beginSignIn({ backendUrl: TEAM, method: "remote", env: { CRITIQS_CONFIG_DIR: config }, fetchFn, sleep: async () => {} });
  await expect(pending.finish()).rejects.toThrow("This sign-in was cancelled");
  expect(requests.find((request) => request.path === "/auth/sign-out")?.body).toBe('{"refreshToken":"late"}');
  expect(existsSync(join(config, "sign-in.v2.json"))).toBe(false);
});

test("a sign-in cancelled while it waits for the lock doesn't save, and ends its session", async () => {
  const config = folder();
  const lock = join(config, "sign-in.v2.json.lock");
  let pending: Awaited<ReturnType<typeof beginSignIn>> | null = null;
  const { fetchFn, requests } = team((path) => {
    if (path === "/auth/device/start") {
      return Response.json({ deviceCode: "secret", userCode: "BCDF-GHJK", verificationUrl: `${TEAM_SITE}/auth/device`, expiresIn: 600, interval: 1, ...SHOWN });
    }
    if (path === "/auth/device/token") {
      // Another process (signing out) holds the lock when the approval arrives…
      writeFileSync(lock, "sign-out");
      // …and cancels this sign-in before releasing it.
      setTimeout(() => {
        pending!.cancel();
        rmSync(lock);
      }, 120);
      return Response.json({ accessToken: "a1", refreshToken: "late", expiresAt: Date.now() + 900_000, ...SHOWN });
    }
    if (path === "/auth/sign-out") return new Response(null, { status: 204 });
    return undefined;
  });
  pending = await beginSignIn({ backendUrl: TEAM, method: "remote", env: { CRITIQS_CONFIG_DIR: config }, fetchFn, sleep: async () => {} });
  await expect(pending.finish()).rejects.toThrow("This sign-in was cancelled");
  expect(requests.find((request) => request.path === "/auth/sign-out")?.body).toBe('{"refreshToken":"late"}');
  expect(existsSync(join(config, "sign-in.v2.json"))).toBe(false);
});

test("signing out while a sign-in is still starting cancels it", async () => {
  const config = folder();
  let release!: () => void;
  const started = new Promise<void>((done) => (release = done));
  const { fetchFn, requests } = team(async (path) => {
    if (path !== "/auth/device/start") return undefined;
    await started;
    return Response.json({ deviceCode: "secret", userCode: "BCDF-GHJK", verificationUrl: `${TEAM_SITE}/auth/device`, expiresIn: 600, interval: 1, ...SHOWN });
  });
  const tools = createTools({ cwd: config, env: { CRITIQS_CONFIG_DIR: config }, fetchFn, open: () => {}, sleep: async () => {} });
  const signingIn = tools.call("critiqs_sign_in", { signIn: "remote", backend: TEAM });
  await new Promise((done) => setTimeout(done, 20));
  expect((await tools.call("critiqs_sign_out", { backend: TEAM })).content[0]!.text).toBe("This computer wasn't signed in to Critiqs.");
  release();
  const result = await signingIn;
  expect(result.isError).toBe(true);
  expect(result.content[0]!.text).toContain("cancelled before it started");
  // It stopped waiting for the approval, and nothing was saved.
  const polls = () => requests.filter((request) => request.path === "/auth/device/token").length;
  const before = polls();
  await new Promise((done) => setTimeout(done, 50));
  expect(polls()).toBe(before);
  expect((await tools.call("critiqs_sign_in_finish", {})).content[0]!.text).toContain("No sign-in is waiting");
  expect(existsSync(join(config, "sign-in.v2.json"))).toBe(false);
});

test("approval messages name sign-in for `critiqs sign-in`, and setup for setup", async () => {
  for (const [keepSignedIn, error, expected] of [
    [true, "expired_token", "The sign-in code expired before it was approved. Run sign-in again."],
    [true, "access_denied", "Sign-in was denied in the browser. Run sign-in again to retry."],
    [false, "expired_token", "The setup code expired before it was approved. Run setup again."],
    [false, "access_denied", "Setup was denied in the browser. Run setup again to retry."],
  ] as const) {
    const fetchFn = (async (url: string) => {
      const { pathname } = new URL(url);
      if (pathname === "/critiqs/config") return Response.json({ protocol: 5, signInUrl: TEAM_SITE, deviceSignIn: true, deviceSessions: true });
      if (pathname === "/auth/device/start") {
        return Response.json({ deviceCode: "secret", userCode: "BCDF-GHJK", verificationUrl: `${TEAM_SITE}/auth/device`, expiresIn: 600, interval: 1, ...SHOWN });
      }
      return Response.json({ error }, { status: 400 });
    }) as unknown as typeof fetch;
    const approval = await startRemoteSignIn({ signInUrl: TEAM_SITE, backendUrl: TEAM, fetchFn, sleep: async () => {}, keepSignedIn });
    await expect(approval.tokens).rejects.toThrow(expected);
  }
});

test("an agent reply to an older backend is refused before anything is posted", async () => {
  const config = folder();
  signedIn(config);
  const { fetchFn, requests } = team((path) =>
    path === "/critiqs/config" ? Response.json({ protocol: 5, signInUrl: TEAM_SITE, deviceSignIn: true, deviceSessions: true }) : undefined,
  );
  await expect(postReply({ thread: "t1", body: "Fixed", backend: TEAM }, { env: { CRITIQS_CONFIG_DIR: config }, fetchFn })).rejects.toThrow(
    "runs an older version that can't post agent replies yet",
  );
  expect(requests.some((request) => request.path.startsWith("/api/"))).toBe(false);
});

test("reading mockups from an older backend is refused before anything is read", async () => {
  const config = folder();
  signedIn(config);
  const { fetchFn, requests } = team(() => undefined);
  const services = { env: { CRITIQS_CONFIG_DIR: config }, fetchFn };
  const refusal = "runs an older version that has no mockups yet. Its operator needs to deploy the current Critiqs backend";
  await expect(listMockups({ projectId: "p1", backend: TEAM }, services)).rejects.toThrow(refusal);
  await expect(readMockup({ mockup: "m1", backend: TEAM }, services)).rejects.toThrow(refusal);
  expect(requests.some((request) => request.path.startsWith("/api/") || request.path.startsWith("/mockup/"))).toBe(false);
});

test("saved page copies never leave the folder they are saved to", async () => {
  const config = folder();
  signedIn(config);
  const detail = {
    _id: "../outside",
    projectId: "p1",
    title: "Escape",
    source: { url: "https://proto.example", screen: "home", viewState: {}, revision: null, persona: null },
    createdAt: 1,
    updatedAt: 1,
    createdByName: "Dana",
    versionCount: 0,
    threadCount: 0,
    threads: [],
    snapshots: [{ _id: "s1", width: 1440, height: 900, capturedAt: 1, createdByName: "Dana" }],
    linkedThreadIds: [],
    versions: [],
  };
  const answers: Record<string, unknown> = { "mockups:get": detail, "projects:get": { name: "Pilot", reviewUrl: null }, "mockups:threads": [] };
  const { fetchFn } = team((path, init) => {
    if (path === "/critiqs/config") return Response.json({ protocol: 5, signInUrl: TEAM_SITE, mockups: true });
    if (path === "/mockup/snapshot") return new Response("<html></html>");
    if (path === "/api/query") return Response.json({ status: "success", value: answers[JSON.parse(String(init.body)).path] });
    return undefined;
  });
  const cwd = join(config, "project");
  await expect(readMockup({ mockup: "../outside", saveCopies: "copies", backend: TEAM }, { cwd, env: { CRITIQS_CONFIG_DIR: config }, fetchFn })).rejects.toThrow(
    "can't be used as file names",
  );
  expect(existsSync(join(config, "outside"))).toBe(false);
  expect(existsSync(join(cwd, "copies"))).toBe(false);
});

test("a page copy's elements are found by number in its HTML, as the copy has them", () => {
  const html =
    '<!DOCTYPE html><html><head><style>p::before { content: "<b data-critiqs-node=\'2\'>" }</style><title data-critiqs-node="9">Settings</title></head>' +
    '<body data-critiqs-node="1"><!-- <i> > <b data-critiqs-node="2">old</b> -->' +
    '<section data-critiqs-node="2" data-critiqs-id="settings"><p data-critiqs-node="3" title="say &quot;hi&quot; > there" style="color: red">Hello <b data-critiqs-node="4">big</b>&nbsp;world &amp; more</p>' +
    `<img data-critiqs-node="5" alt="Avatar" src="data:image/png;base64,${"A".repeat(200)}">` +
    '<textarea data-critiqs-node="6">a <b> isn\'t markup</textarea><svg data-critiqs-node="7"><path data-critiqs-node="8" d="M0 0"></path></svg></section>' +
    '<p data-critiqs-node="10">data-critiqs-node="11" is only text</p></body></html>';
  const { elements, highest } = findElements(html, [2, 3, 4, 5, 6, 8, 9, 11, 12]);
  expect(highest).toBe(10);
  expect(elements.get(2)).toEqual({ tag: "section", markup: '<section data-critiqs-id="settings">', text: "Hello big world & morea <b> isn't markup", purposeId: "settings" });
  expect(elements.get(3)).toEqual({ tag: "p", markup: '<p title="say &quot;hi&quot; > there" style="color: red">', text: "Hello big world & more", purposeId: "settings" });
  expect(elements.get(4)).toMatchObject({ markup: "<b>", text: "big" });
  expect(elements.get(5)!.markup).toBe(`<img alt="Avatar" src="data:image/png;base64,${"A".repeat(57)}…">`);
  expect(elements.get(6)).toMatchObject({ tag: "textarea", text: "a <b> isn't markup" });
  expect(elements.get(8)).toEqual({ tag: "path", markup: '<path d="M0 0">', text: "", purposeId: "settings" });
  expect(elements.get(9)).toMatchObject({ tag: "title", text: "Settings", purposeId: null });
  // Text that looks like markup, and numbers past the copy's highest, aren't elements.
  expect(elements.has(11)).toBe(false);
  expect(elements.has(12)).toBe(false);
  // Long text is shortened.
  const long = findElements(`<p data-critiqs-node="1">${"word ".repeat(100)}</p>`, [1], { textChars: 20 }).elements.get(1)!;
  expect(long.text).toBe("word word word word…");
});

test("critiqs_projects refuses older backends without workspace support before querying", async () => {
  const config = folder();
  signedIn(config);
  const { fetchFn, requests } = team(() => undefined);
  await expect(listProjects({ backend: TEAM }, { env: { CRITIQS_CONFIG_DIR: config }, fetchFn })).rejects.toThrow(
    "runs an older version that can't list your projects yet. Its operator needs to deploy the current Critiqs backend",
  );
  expect(requests.some((request) => request.path.startsWith("/api/"))).toBe(false);
});

test("critiqs_projects sorts newest activity first, filters by org/text/limit, fetches activity only for returned projects, and handles signed-out state", async () => {
  const config = folder();
  const env = { CRITIQS_CONFIG_DIR: config };
  const workspaceProjects = [
    { _id: "p_none_old", name: "Legacy App", tags: ["Bug"], createdAt: 100, reviewUrl: null, isOwner: true, organization: { id: "o1", name: "Acme", role: "admin" }, reviewAccess: "organization", lastActivityAt: null },
    { _id: "p_active_old", name: "Beta Portal", tags: ["Bug"], createdAt: 300, reviewUrl: "https://beta.acme.example/app", isOwner: false, organization: { id: "o2", name: "Design Co", role: "member" }, reviewAccess: "organization", lastActivityAt: 500 },
    { _id: "p_active_new", name: "Alpha Planner", tags: ["Bug", "UX"], createdAt: 200, reviewUrl: "https://planner.example/review", isOwner: true, organization: { id: "o1", name: "Acme", role: "admin" }, reviewAccess: "anyone", lastActivityAt: 900 },
    { _id: "p_none_new", name: "Gamma Draft", tags: [], createdAt: 400, reviewUrl: "https://gamma.example", isOwner: true, organization: { id: "o2", name: "Design Co", role: "member" }, reviewAccess: "organization", lastActivityAt: null },
  ];
  const activityCalls: string[] = [];
  const { fetchFn } = team((path, init) => {
    if (path === "/critiqs/config") return Response.json({ protocol: 5, signInUrl: TEAM_SITE, deviceSignIn: true, deviceSessions: true, workspace: true, sites: true });
    if (path === "/api/query") {
      const body = JSON.parse(String(init.body));
      if (body.path === "projects:workspace") return Response.json({ status: "success", value: { projects: workspaceProjects, complete: true } });
      if (body.path === "projects:activity") {
        activityCalls.push(body.args.projectId);
        if (body.args.projectId === "p_none_old") {
          return Response.json({ status: "error", errorData: { code: "not-found", message: "This project does not exist." } });
        }
        if (body.args.projectId === "p_none_new") {
          return new Response("Bad Gateway", { status: 502 });
        }
        return Response.json({ status: "success", value: { open: body.args.projectId === "p_active_new" ? 3 : 1, unread: 1, partial: false } });
      }
    }
    return undefined;
  });
  const tools = createTools({ cwd: config, env, fetchFn, open: () => {} });

  // Signed out gives the same sign-in prompt as critiqs_comments.
  const signedOut = await tools.call("critiqs_projects", { backend: TEAM });
  expect(signedOut.isError).toBe(true);
  expect(signedOut.content[0]!.text).toContain("isn't signed in");
  expect(signedOut.content[0]!.text).toContain(`npx critiqs sign-in --backend '${TEAM}'`);
  expect(activityCalls).toEqual([]);

  // Signed in: sorted newest activity first, then projects without activity by newest createdAt.
  signedIn(config);
  const all = await tools.call("critiqs_projects", { backend: TEAM });
  expect(all.isError).toBeUndefined();
  expect(all.content[0]!.text).toBe("4 projects.");
  const allData = all.structuredContent as any;
  expect(allData.projects.map((project: any) => project.id)).toEqual(["p_active_new", "p_active_old", "p_none_new", "p_none_old"]);
  expect(allData.projects[0]).toMatchObject({
    id: "p_active_new",
    name: "Alpha Planner",
    organization: { id: "o1", name: "Acme", role: "admin" },
    isOwner: true,
    reviewAccess: "anyone",
    reviewUrl: "https://planner.example/review",
    activity: { open: 3, unread: 1, partial: false },
  });
  // Projects whose activity query returns not-found or a transient 502 degrade to activity: null instead of failing the list.
  expect(allData.projects[2].activity).toBeNull();
  expect(allData.projects[3].activity).toBeNull();

  // Org filter (by name and by ID), text filter (by name and reviewUrl), and limit (fetches activity only for returned projects).
  activityCalls.length = 0;
  const byOrgName = (await tools.call("critiqs_projects", { org: "design co", backend: TEAM })).structuredContent as any;
  expect(byOrgName.projects.map((project: any) => project.id)).toEqual(["p_active_old", "p_none_new"]);
  expect(activityCalls).toEqual(["p_active_old", "p_none_new"]);

  const byOrgId = (await tools.call("critiqs_projects", { org: "o1", backend: TEAM })).structuredContent as any;
  expect(byOrgId.projects.map((project: any) => project.id)).toEqual(["p_active_new", "p_none_old"]);

  const byText = (await tools.call("critiqs_projects", { text: "ACME.EXAMPLE", backend: TEAM })).structuredContent as any;
  expect(byText.projects.map((project: any) => project.id)).toEqual(["p_active_old"]);

  activityCalls.length = 0;
  const limited = await tools.call("critiqs_projects", { limit: 1, backend: TEAM });
  expect(limited.content[0]!.text).toBe("1 of 4 projects.");
  expect(limited.structuredContent).toMatchObject({ total: 4, returned: 1, truncated: true, complete: true });
  expect(activityCalls).toEqual(["p_active_new"]);

  const unmatchedOrg = (await tools.call("critiqs_projects", { org: "Unknown Org", backend: TEAM })).structuredContent as any;
  expect(unmatchedOrg).toMatchObject({ total: 0, returned: 0, truncated: false, projects: [] });

  for (const badLimit of [0, 201, 1.5]) {
    const refused = await tools.call("critiqs_projects", { limit: badLimit, backend: TEAM });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("limit must be a whole number from 1 to 200");
  }
});

test("critiqs_projects refuses an ambiguous organization name with both IDs and reports incomplete workspaces", async () => {
  const config = folder();
  signedIn(config);
  const { fetchFn } = team((path, init) => {
    if (path === "/critiqs/config") return Response.json({ protocol: 5, signInUrl: TEAM_SITE, workspace: true });
    if (path === "/api/query") {
      const body = JSON.parse(String(init.body));
      if (body.path === "projects:workspace") {
        return Response.json({
          status: "success",
          value: {
            projects: [
              { _id: "p1", name: "One", tags: [], createdAt: 1, reviewUrl: null, isOwner: true, organization: { id: "o1", name: "Acme", role: "admin" }, lastActivityAt: 10 },
              { _id: "p2", name: "Two", tags: [], createdAt: 2, reviewUrl: null, isOwner: true, organization: { id: "o2", name: "Acme", role: "member" }, lastActivityAt: 20 },
            ],
            complete: false,
          },
        });
      }
      if (body.path === "projects:activity") return Response.json({ status: "success", value: { open: 0, unread: 0, partial: false } });
    }
    return undefined;
  });
  const tools = createTools({ cwd: config, env: { CRITIQS_CONFIG_DIR: config }, fetchFn, open: () => {} });
  const ambiguous = await tools.call("critiqs_projects", { org: "acme", backend: TEAM });
  expect(ambiguous.isError).toBe(true);
  expect(ambiguous.content[0]!.text).toContain('2 organizations are named "acme"');
  expect(ambiguous.content[0]!.text).toContain("o1");
  expect(ambiguous.content[0]!.text).toContain("o2");

  const incomplete = await tools.call("critiqs_projects", { backend: TEAM });
  expect(incomplete.content[0]!.text).toContain("workspace list reached its limit");
  expect(incomplete.structuredContent).toMatchObject({ total: 2, returned: 2, truncated: true, complete: false });
});

test("critiqs_project gracefully degrades restricted or unsupported sub-queries and skips owner-only queries for members", async () => {
  const config = folder();
  signedIn(config);
  const env = { CRITIQS_CONFIG_DIR: config };

  // 1. Member (isOwner: false) does not call projects:addressEntries; restricted sub-queries returning forbidden degrade to null.
  const memberCalls: string[] = [];
  const memberBackend = team((path, init) => {
    if (path === "/critiqs/config") return Response.json({ protocol: 5, signInUrl: TEAM_SITE, workspace: true, sites: true, addressLists: true });
    if (path === "/api/query") {
      const body = JSON.parse(String(init.body));
      memberCalls.push(body.path);
      if (body.path === "projects:get") {
        return Response.json({ status: "success", value: { _id: "p1", name: "Member App", tags: ["Bug"], createdAt: 100, reviewUrl: "https://app.example", isOwner: false, organization: { id: "o1", name: "Acme", role: "member" }, reviewAccess: "organization" } });
      }
      if (body.path === "projects:activity") return Response.json({ status: "success", value: { open: 2, unread: 1, partial: false } });
      if (body.path === "projects:sites") return Response.json({ status: "error", errorData: { code: "forbidden", message: "Forbidden" } });
      if (body.path === "tags:list") return Response.json({ status: "success", value: { tags: [], groups: [], canOrganize: false } });
      if (body.path === "projects:participants") return Response.json({ status: "success", value: [{ _id: "u2", name: "Lee", imageUrl: null }] });
    }
    return undefined;
  });
  const memberResult = await readProject({ projectId: "p1", backend: TEAM }, { env, fetchFn: memberBackend.fetchFn });
  expect(memberCalls).not.toContain("projects:addressEntries");
  expect(memberCalls).not.toContain("projects:addresses");
  expect(memberResult).toMatchObject({
    project: { id: "p1", name: "Member App", isOwner: false, reviewAccess: "organization", defaultSite: null, presetTags: ["Bug"] },
    activity: { open: 2, unread: 1, partial: false },
    sites: null,
    addresses: null,
    canOrganizeTags: false,
    participants: [{ id: "u2", name: "Lee" }],
  });

  // 2. Older backend without workspace/sites flags, with addressLists fallback for owners.
  const olderCalls: string[] = [];
  const olderBackend = team((path, init) => {
    if (path === "/critiqs/config") return Response.json({ protocol: 5, signInUrl: TEAM_SITE, addressLists: true });
    if (path === "/api/query") {
      const body = JSON.parse(String(init.body));
      olderCalls.push(body.path);
      if (body.path === "projects:get") {
        return Response.json({ status: "success", value: { _id: "p1", name: "Older App", tags: ["Bug"], createdAt: 100, reviewUrl: null, isOwner: true } });
      }
      if (body.path === "projects:addresses") return Response.json({ status: "success", value: ["https://*.example.com"] });
      if (body.path === "tags:list") return Response.json({ status: "success", value: { tags: [], groups: [], canOrganize: true } });
      if (body.path === "projects:participants") return Response.json({ status: "success", value: [] });
    }
    return undefined;
  });
  const olderResult = await readProject({ projectId: "p1", backend: TEAM }, { env, fetchFn: olderBackend.fetchFn });
  expect(olderCalls).not.toContain("projects:activity");
  expect(olderCalls).not.toContain("projects:sites");
  expect(olderCalls).toContain("projects:addresses");
  expect(olderResult).toMatchObject({
    project: { id: "p1", name: "Older App", isOwner: true, reviewAccess: "anyone" },
    activity: null,
    sites: null,
    addresses: [{ address: "https://*.example.com", name: null, hidden: false, site: null, forms: null }],
    canOrganizeTags: true,
    participants: [],
  });

  // 3. Partial activity summary formats "+" suffixes and unreachable /critiqs/config on readProject falls back cleanly.
  const partialTools = createTools({
    cwd: config,
    env,
    open: () => {},
    fetchFn: team((path, init) => {
      if (path === "/critiqs/config") return Response.json({ protocol: 5, signInUrl: TEAM_SITE, workspace: true, sites: true });
      if (path === "/api/query") {
        const body = JSON.parse(String(init.body));
        if (body.path === "projects:get") return Response.json({ status: "success", value: { _id: "p1", name: "Busy App", tags: [], createdAt: 1, reviewUrl: null, isOwner: false, reviewAccess: "organization" } });
        if (body.path === "projects:activity") return Response.json({ status: "success", value: { open: 100, unread: 12, partial: true } });
        if (body.path === "projects:sites") return Response.json({ status: "success", value: [] });
        if (body.path === "tags:list") return Response.json({ status: "success", value: { tags: [], groups: [], canOrganize: false } });
        if (body.path === "projects:participants") return Response.json({ status: "success", value: [] });
      }
      return undefined;
    }).fetchFn,
  });
  const partialRes = await partialTools.call("critiqs_project", { projectId: "p1", backend: TEAM });
  expect(partialRes.isError).toBeUndefined();
  expect(partialRes.content[0]!.text).toContain("100+ open (12+ unread)");

  let configHits = 0;
  const flakyConfig = team((path, init) => {
    if (path === "/critiqs/config") {
      configHits++;
      return configHits === 1 ? Response.json({ protocol: 5, signInUrl: TEAM_SITE }) : new Response("Unavailable", { status: 503 });
    }
    if (path === "/api/query") {
      const body = JSON.parse(String(init.body));
      if (body.path === "projects:get") return Response.json({ status: "success", value: { _id: "p1", name: "Flaky Config App", tags: ["Bug"], createdAt: 1, reviewUrl: null, isOwner: true } });
      if (body.path === "tags:list") return Response.json({ status: "success", value: { tags: [], groups: [], canOrganize: true } });
      if (body.path === "projects:participants") return Response.json({ status: "success", value: [] });
    }
    return undefined;
  });
  const flakyResult = await readProject({ projectId: "p1", backend: TEAM }, { env, fetchFn: flakyConfig.fetchFn });
  expect(flakyResult).toMatchObject({ project: { id: "p1", name: "Flaky Config App" }, activity: null, sites: null, addresses: null, tags: [], tagGroups: [], participants: [] });

  // 4. Missing projectId points to critiqs_projects.
  await expect(readProject({ backend: TEAM }, { env, fetchFn: olderBackend.fetchFn })).rejects.toThrow("critiqs_projects");
});

test("project discovery handles denied, missing, empty, invited, and partial results without leaking metadata or running supplementary queries", async () => {
  const config = folder();
  signedIn(config);
  const env = { CRITIQS_CONFIG_DIR: config };

  // 1. Empty workspace list returns cleanly with 0 projects.
  const emptyTools = createTools({
    cwd: config,
    env,
    open: () => {},
    fetchFn: team((path, init) => {
      if (path === "/critiqs/config") return Response.json({ protocol: 5, signInUrl: TEAM_SITE, workspace: true });
      if (path === "/api/query" && JSON.parse(String(init.body)).path === "projects:workspace") {
        return Response.json({ status: "success", value: { projects: [], complete: true } });
      }
      return undefined;
    }).fetchFn,
  });
  const emptyRes = await emptyTools.call("critiqs_projects", { backend: TEAM });
  expect(emptyRes.isError).toBeUndefined();
  expect(emptyRes.content[0]!.text).toBe("0 projects.");
  expect(emptyRes.structuredContent).toMatchObject({ total: 0, returned: 0, truncated: false, complete: true, projects: [] });

  // 2. HTTP 403 and 404 on projects:get produce errors with no structuredContent and zero supplementary sub-queries.
  for (const [status, body, expected] of [
    [403, "Forbidden", "403"],
    [404, "Not Found", "404"],
  ] as const) {
    const queryCalls: string[] = [];
    const deniedTools = createTools({
      cwd: config,
      env,
      open: () => {},
      fetchFn: team((path, init) => {
        if (path === "/critiqs/config") return Response.json({ protocol: 5, signInUrl: TEAM_SITE, workspace: true, sites: true, addressLists: true });
        if (path === "/api/query") {
          const fn = JSON.parse(String(init.body)).path;
          queryCalls.push(fn);
          if (fn === "projects:get") return new Response(body, { status });
        }
        return undefined;
      }).fetchFn,
    });
    const res = await deniedTools.call("critiqs_project", { projectId: "p_denied", backend: TEAM });
    expect(res.isError).toBe(true);
    expect(res.structuredContent).toBeUndefined();
    expect(res.content[0]!.text).toContain(expected);
    expect(queryCalls).toEqual(["projects:get"]);
  }

  // 3. Invite-only project summary agrees with structured reviewAccess: "invited", and failed optional queries degrade to null.
  const invitedTools = createTools({
    cwd: config,
    env,
    open: () => {},
    fetchFn: team((path, init) => {
      if (path === "/critiqs/config") return Response.json({ protocol: 5, signInUrl: TEAM_SITE, workspace: true, sites: true, addressLists: true });
      if (path === "/api/query") {
        const fn = JSON.parse(String(init.body)).path;
        if (fn === "projects:get") {
          return Response.json({
            status: "success",
            value: {
              _id: "p_inv",
              name: "Vault",
              tags: ["Bug"],
              createdAt: 100,
              reviewUrl: "https://vault.example",
              isOwner: false,
              organization: { id: "o1", name: "Acme", role: "member" },
              reviewAccess: "invited",
            },
          });
        }
        return Response.json({ status: "error", errorData: { code: "forbidden", message: "Forbidden" } });
      }
      return undefined;
    }).fetchFn,
  });
  const invitedRes = await invitedTools.call("critiqs_project", { projectId: "p_inv", backend: TEAM });
  expect(invitedRes.isError).toBeUndefined();
  expect(invitedRes.content[0]!.text).toContain('Project "Vault" (p_inv) in "Acme": invited people only.');
  expect(invitedRes.content[0]!.text).not.toContain("anyone with link");
  expect(invitedRes.structuredContent).toMatchObject({
    project: { id: "p_inv", name: "Vault", reviewAccess: "invited", defaultSite: null },
    activity: null,
    sites: null,
    addresses: null,
    tags: null,
    tagGroups: null,
    participants: null,
  });
});

test("device sign-in still succeeds and keeps the saved session when best-effort users:sync fails", async () => {
  for (const mode of ["http-500", "network-error"] as const) {
    const config = folder();
    const env = { CRITIQS_CONFIG_DIR: config };
    let syncHits = 0;
    const { fetchFn } = team((path, init) => {
      if (path === "/critiqs/config") return Response.json({ protocol: 5, signInUrl: TEAM_SITE, deviceSignIn: true, deviceSessions: true });
      if (path === "/auth/device/start") {
        return Response.json({ deviceCode: "d1", userCode: "BCDF-GHJK", verificationUrl: `${TEAM_SITE}/auth/device`, expiresIn: 600, interval: 1, backend: TEAM, site: TEAM_SITE });
      }
      if (path === "/auth/device/token") {
        return Response.json({
          accessToken: "e30.eyJzdWIiOiJkYW5hIn0.sig",
          refreshToken: "r1",
          expiresAt: Date.now() + 900_000,
          reviewer: { name: "Dana", email: "dana@example.com" },
          backend: TEAM,
          site: TEAM_SITE,
        });
      }
      if (path === "/api/mutation" && JSON.parse(String(init.body)).path === "users:sync") {
        syncHits++;
        if (mode === "network-error") throw new Error("socket hang up");
        return new Response("Internal Server Error", { status: 500 });
      }
      return undefined;
    });
    const pending = await beginSignIn({ backendUrl: TEAM, method: "remote", env, fetchFn, sleep: async () => {} });
    const finished = await pending.finish();
    expect(syncHits).toBe(1);
    expect(finished.reviewer).toEqual({ name: "Dana", email: "dana@example.com" });
    expect(existsSync(credentialsFile(env))).toBe(true);
  }
});

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_TOKEN_HEADER, startLocalSqliteServer, type LocalSqliteServer } from "../src/main/local-sqlite-server.ts";
import { ProjectStore } from "../src/main/project-store.ts";

const tempDirs: string[] = [];
const activeServers: LocalSqliteServer[] = [];

afterEach(async () => {
  await Promise.all(activeServers.splice(0).map((server) => server.close()));
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "critiqs-local-sqlite-"));
  tempDirs.push(dir);
  return dir;
}

describe("startLocalSqliteServer", () => {
  test("rejects direct HTTP requests without the exact in-memory secret token and serves valid proxyFetch calls", async () => {
    const dir = makeTempDir();
    const store = new ProjectStore(dir);
    const server = await startLocalSqliteServer({
      userDataDir: dir,
      databasePath: ":memory:",
      projectStore: store,
    });
    activeServers.push(server);

    const baseUrl = server.getBaseUrl();
    expect(baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/critiqs$/);

    const missingToken = await fetch(`${baseUrl}/critiqs/config`);
    expect(missingToken.status).toBe(403);

    const wrongToken = await fetch(`${baseUrl}/critiqs/config`, {
      headers: { [LOCAL_TOKEN_HEADER]: "wrong-token" },
    });
    expect(wrongToken.status).toBe(403);

    const proxied = await server.proxyFetch({
      method: "GET",
      pathAndQuery: "/critiqs/critiqs/config",
      headers: {
        Origin: "https://untrusted.example.com",
        [LOCAL_TOKEN_HEADER]: "spoofed",
      },
      body: null,
    });
    expect(proxied.status).toBe(200);
    const config = JSON.parse(Buffer.from(proxied.bodyBase64, "base64").toString("utf8")) as Record<string, unknown>;
    expect(config.transport).toBe("http");
    expect(config.signIn).toBe("host");

    const meResponse = await server.proxyFetch({
      method: "GET",
      pathAndQuery: "/critiqs/me",
      headers: {},
      body: null,
    });
    expect(meResponse.status).toBe(200);
    const me = JSON.parse(Buffer.from(meResponse.bodyBase64, "base64").toString("utf8")) as {
      reviewer: { name: string; email: string };
    };
    expect(me.reviewer.name).toBe("Local Reviewer");
    expect(me.reviewer.email).toBe("local@critiqs.local");
  });

  test("rejects proxyFetch path traversal, scheme injection, CRLF, and non-/critiqs/ paths", async () => {
    const dir = makeTempDir();
    const server = await startLocalSqliteServer({
      userDataDir: dir,
      databasePath: ":memory:",
      projectStore: new ProjectStore(dir),
    });
    activeServers.push(server);

    const badPaths = [
      "/other/endpoint",
      "//127.0.0.1/critiqs/me",
      "/critiqs/../secret",
      "/critiqs/%2e%2e/secret",
      "/critiqs/me\r\nX-Injected: 1",
      "http://evil.example/critiqs/me",
      "/critiqs/me#frag",
      "/critiqs//me",
    ];
    for (const pathAndQuery of badPaths) {
      await expect(
        server.proxyFetch({ method: "GET", pathAndQuery, headers: {}, body: null }),
      ).rejects.toThrow();
    }
  });

  test("creates local SQLite projects, persists across restarts, counts activity, uses reviewer callback, and deletes", async () => {
    const dir = makeTempDir();
    const store = new ProjectStore(dir);
    let currentReviewer = {
      id: "rev_desktop",
      name: "Dana Reviewer",
      email: "dana@example.com",
      pictureUrl: null,
    };

    const server1 = await startLocalSqliteServer({
      userDataDir: dir,
      projectStore: store,
      getReviewer: () => currentReviewer,
    });
    activeServers.push(server1);

    const created = await server1.createLocalProject({
      name: "Local Prototype",
      previewUrl: "http://localhost:3000",
      framework: "nextjs",
    });
    expect(created.id).toMatch(/^p_[0-9a-f]{32}$/);
    expect(created.name).toBe("Local Prototype");
    expect(store.listLocalProjects()).toHaveLength(1);

    // Create a thread through proxyFetch (with an untrusted Origin header that proxyFetch must strip).
    const threadRes = await server1.proxyFetch({
      method: "POST",
      pathAndQuery: "/critiqs/api/createThread",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:3000",
      },
      body: JSON.stringify({
        projectId: created.id,
        body: "Tighten spacing here",
        tags: [],
        capture: { status: "failed", failureReason: "test" },
        anchor: {
          screen: "home",
          viewState: {},
          scope: "shared",
          target: { purposeId: "hero.cta", recordKey: null, clues: { tagName: "button", role: "button", label: "Start", path: "body > button" } },
          evidence: {
            url: "http://localhost:3000/",
            viewport: { width: 1280, height: 720 },
            marker: null,
            capturedAt: 1_700_000_000_000,
            revision: null,
            userAgent: null,
            persona: null,
          },
        },
      }),
    });
    expect(threadRes.status).toBe(200);

    // Confirm creator sees open count and lastActivityAt.
    const listed1 = await server1.listLocalProjectsWithActivity();
    expect(listed1).toHaveLength(1);
    expect(listed1[0]?.openCount).toBe(1);
    expect(listed1[0]?.unreadCount).toBe(0);
    expect(listed1[0]?.lastActivityAt).toBeNumber();

    await server1.close();
    activeServers.pop();

    // Restart against the same SQLite file and ProjectStore.
    const server2 = await startLocalSqliteServer({
      userDataDir: dir,
      projectStore: new ProjectStore(dir),
      getReviewer: () => currentReviewer,
    });
    activeServers.push(server2);

    const listed2 = await server2.listLocalProjectsWithActivity();
    expect(listed2).toHaveLength(1);
    expect(listed2[0]?.id).toBe(created.id);
    expect(listed2[0]?.openCount).toBe(1);

    await server2.deleteLocalProject(created.id);
    expect(await server2.listLocalProjectsWithActivity()).toEqual([]);
  });

  test("rejects proxyFetch request bodies exceeding 25 MiB", async () => {
    const dir = makeTempDir();
    const server = await startLocalSqliteServer({
      userDataDir: dir,
      projectStore: new ProjectStore(dir),
    });
    activeServers.push(server);

    const oversized = "a".repeat(25 * 1024 * 1024 + 1);
    await expect(
      server.proxyFetch({
        method: "POST",
        pathAndQuery: "/critiqs/api/createThread",
        headers: { "Content-Type": "application/json" },
        body: oversized,
      }),
    ).rejects.toThrow("25 MiB");
  });

  test("keeps local projects accessible and deletable across cloud sign-in and sign-out", async () => {
    const dir = makeTempDir();
    const store = new ProjectStore(dir);
    let signedInReviewer: { id: string; name: string; email: string; pictureUrl: string | null } | null = null;

    const server = await startLocalSqliteServer({
      userDataDir: dir,
      projectStore: store,
      getReviewer: () => signedInReviewer,
    });
    activeServers.push(server);

    // Create project while signed out.
    const created = await server.createLocalProject({ name: "Offline Project" });

    // Sign into a Critiqs Cloud account with a different reviewer ID.
    signedInReviewer = {
      id: "rev_cloud_999",
      name: "Alex Cloud",
      email: "alex@example.com",
      pictureUrl: null,
    };

    // Reading threads and listing projects must still succeed (not 403), using the signed-in display name.
    const meRes = await server.proxyFetch({ method: "GET", pathAndQuery: "/critiqs/me", headers: {}, body: null });
    expect(meRes.status).toBe(200);
    const me = JSON.parse(Buffer.from(meRes.bodyBase64, "base64").toString("utf8")) as {
      reviewer: { name: string; email: string };
    };
    expect(me.reviewer.name).toBe("Alex Cloud");

    const listed = await server.listLocalProjectsWithActivity();
    expect(listed.map((p) => p.id)).toEqual([created.id]);

    // Deleting while signed in actually deletes the SQLite project, so signing out does not bring it back.
    await server.deleteLocalProject(created.id);
    signedInReviewer = null;
    expect(await server.listLocalProjectsWithActivity()).toEqual([]);

    // Metadata-only / already-deleted project (not-found) still clears cleanly from store.
    store.addLocalProjectMeta({ ...created, id: "p_00000000000000000000000000000000" });
    await server.deleteLocalProject("p_00000000000000000000000000000000");
    expect(store.listLocalProjects()).toEqual([]);
  });
});

import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import { bunDriver } from "@critiqs/server/sqlite";
import { anchor } from "@critiqs/server/contract";
import { createCritiqsHandler } from "@critiqs/server/http";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Deployment } from "../src/deployment.ts";
import { CookieSession } from "../src/http/session.ts";
import { httpTransport, POLL_MS } from "../src/http/transport.tsx";
import type { CritiqsTransport } from "../src/transport.ts";

// What a page loads after its own changes, against the real server on SQLite. A person's own change reloads
// everything once; what other people do in the same moment always shows, on that reload or the next check.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SITE = "http://localhost:3000";
const VERSION = "X-Critiqs-Version";
const deployment: Deployment = { backendUrl: `${SITE}/critiqs`, siteUrl: `${SITE}/critiqs`, signInUrl: `${SITE}/critiqs`, transport: "http", signIn: "host" };
const people = { alice: { id: "1", name: "Alice", email: "alice@acme.test" }, bob: { id: "2", name: "Bob", email: "bob@acme.test" } };
const ONCE = { project: 1, tags: 1, thread: 1, threads: 1 };
const TWICE = { project: 2, tags: 2, thread: 2, threads: 2 };

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Alice's page, open on a thread, and Bob, who works elsewhere. */
async function withPage(
  run: (page: {
    transport: CritiqsTransport;
    projectId: string;
    threadId: string;
    database: Database;
    store: Awaited<ReturnType<typeof createCritiqsHandler>>["store"];
    /** The comments Alice's open thread shows. */
    shown: () => string[];
    bobReplies: (body: string) => Promise<void>;
    /** How often each query loaded since the last call. */
    loads: () => Record<string, number>;
    /** Hides the tab, lets the time between checks pass, and shows it again, which checks for changes at once. */
    check: () => Promise<void>;
    settle: () => Promise<void>;
    /** Puts `wrap` between Alice's page and the server; null removes it. */
    network: (wrap: ((url: string, init: RequestInit | undefined, server: Fetch) => Promise<Response>) | null) => void;
  }) => Promise<void>,
) {
  const database = new Database(":memory:");
  const handler = await createCritiqsHandler({
    database: bunDriver(database),
    identify: (request) => people[request.headers.get("X-Test-Person") as keyof typeof people] ?? null,
  });
  const as =
    (person: keyof typeof people): Fetch =>
    (url, init) =>
      handler.fetch(new Request(url, { ...init, headers: { ...(init?.headers as Record<string, string>), "X-Test-Person": person } }));
  const api = async (person: keyof typeof people, name: string, args: unknown) => {
    const response = await as(person)(`${SITE}/critiqs/api/${name}`, {
      method: "POST",
      headers: { "X-Critiqs-Request": "1", "Content-Type": "application/json" },
      body: JSON.stringify(args),
    });
    expect(response.status).toBe(200);
    return ((await response.json()) as { value: string }).value;
  };
  const projectId = await api("alice", "createProject", { name: "Pilot", reviewAccess: "anyone" });
  const threadId = await api("alice", "createThread", { projectId, anchor, body: "First", tags: [], capture: { status: "failed", failureReason: "x" } });

  let wrap: Parameters<Parameters<typeof run>[0]["network"]>[0] = null;
  let counts: Record<string, number> = {};
  const fetchFn: Fetch = (url, init) => {
    const name = url.slice(url.lastIndexOf("/") + 1);
    if (["project", "threads", "thread", "tags"].includes(name)) counts[name] = (counts[name] ?? 0) + 1;
    return wrap === null ? as("alice")(url, init) : wrap(url, init, as("alice"));
  };
  let comments: string[] = [];
  const transport = httpTransport(deployment, new CookieSession(deployment.backendUrl, "host", fetchFn), fetchFn);
  function Page() {
    transport.useProject(projectId);
    transport.useThreads(projectId);
    transport.useTags(projectId);
    const thread = transport.useThread(threadId);
    if (thread.status === "ready" && thread.data !== null) comments = thread.data.messages.map((message) => message.body);
    return null;
  }
  const settle = () => act(async () => Bun.sleep(25));
  const setTab = (state: "hidden" | "visible") => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
    document.dispatchEvent(new Event("visibilitychange"));
  };
  const realNow = Date.now.bind(Date);
  let passed = 0;
  const clock = spyOn(Date, "now").mockImplementation(() => realNow() + passed);
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<Page />));
    await settle();
    expect(comments).toEqual(["First"]);
    counts = {};
    await run({
      transport,
      projectId,
      threadId,
      database,
      store: handler.store,
      shown: () => comments,
      bobReplies: async (body) => void (await api("bob", "reply", { threadId, body, revision: null, mentions: [] })),
      loads: () => {
        const since = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
        counts = {};
        return since;
      },
      check: async () => {
        setTab("hidden");
        passed += POLL_MS;
        setTab("visible");
        await settle();
      },
      settle,
      network: (next) => (wrap = next),
    });
  } finally {
    await act(async () => root.unmount());
    clock.mockRestore();
    Reflect.deleteProperty(document, "visibilityState");
    handler.close();
  }
}

/** A promise, and the function that settles it. */
function gate(): { opened: Promise<void>; open: () => void } {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

test("a person's own change reloads everything once, even when the tab is hidden and shown right after it", async () => {
  await withPage(async ({ transport, threadId, shown, loads, check, settle }) => {
    let messageId = "";
    for (const change of [
      async () => void (messageId = await transport.reply({ threadId, body: "Mine", revision: null, mentions: [] })),
      () => transport.toggleReaction({ messageId, emoji: "👍" }),
      () => transport.setStatus({ threadId, status: "resolved" }),
      () => transport.markUnread(threadId),
      () => transport.markRead({ threadId, seenThrough: Date.now() }),
    ]) {
      await act(async () => void (await change()));
      await settle();
      expect(loads()).toEqual(ONCE);
      await check();
      await check();
      expect(loads()).toEqual({});
    }
    expect(shown()).toEqual(["First", "Mine"]);
  });
});

test("someone else's comment that arrives while a call that isn't a change runs shows on the next check, whatever version that call's answer names", async () => {
  await withPage(async ({ transport, projectId, threadId, shown, bobReplies, loads, check, settle, network }) => {
    // Names the newest version on every answer, as no server should: calls that reload nothing must not believe it.
    network(async (url, init, server) => {
      const response = await server(url, init);
      const { version } = (await (await server(`${SITE}/critiqs/changes`)).json()) as { version: number };
      response.headers.set(VERSION, String(version));
      return response;
    });
    const expected = ["First"];
    for (const [name, call] of Object.entries<() => Promise<unknown>>({
      search: () => transport.search({ projectId, question: "First", scope: "feedback" } as never),
      recordProjectOpened: () => transport.recordProjectOpened(projectId),
      threadPageKey: () => transport.threadPageKey(threadId),
      sync: () => transport.syncReviewer(),
      listAiModels: () => transport.listAiModels(projectId),
      testAiConnection: () => transport.testAiConnection(projectId),
    })) {
      await bobReplies(`Bob, during ${name}`);
      expected.push(`Bob, during ${name}`);
      // Some of these are refused here, without AI; the answer still arrives.
      await act(async () => void (await call().catch(() => {})));
      await settle();
      expect(loads()).toEqual({});
      await check();
      expect(shown()).toEqual(expected);
      expect(loads()).toEqual(ONCE);
    }
  });
});

test("someone else's comment saved between a person's change and the version its answer names shows on the one reload", async () => {
  await withPage(async ({ transport, threadId, store, shown, bobReplies, loads, check, settle }) => {
    const readVersion = store.readVersion.bind(store);
    const reading = spyOn(store, "readVersion").mockImplementationOnce(async () => {
      await bobReplies("Bob, just after");
      return await readVersion();
    });
    try {
      await act(async () => void (await transport.setStatus({ threadId, status: "resolved" })));
    } finally {
      reading.mockRestore();
    }
    await settle();
    expect(shown()).toEqual(["First", "Bob, just after"]);
    await check();
    expect(loads()).toEqual(ONCE);
  });
});

test("two changes answered out of order reload once each, and someone else's later comment still shows", async () => {
  await withPage(async ({ transport, threadId, shown, bobReplies, loads, check, settle, network }) => {
    const late = gate();
    network(async (url, init, server) => {
      const response = await server(url, init);
      if (url.endsWith("/api/setStatus")) await late.opened;
      return response;
    });
    const first = transport.setStatus({ threadId, status: "resolved" });
    await settle();
    await act(async () => void (await transport.reply({ threadId, body: "Mine", revision: null, mentions: [] })));
    await settle();
    late.open();
    await act(async () => void (await first));
    await settle();
    expect(loads()).toEqual(TWICE);
    await check();
    expect(loads()).toEqual({});
    await bobReplies("Bob, later");
    await check();
    expect(shown()).toEqual(["First", "Mine", "Bob, later"]);
    expect(loads()).toEqual(ONCE);
  });
});

test("a slow check answered after an own change brings back neither the older version nor a second reload, and hides nothing", async () => {
  await withPage(async ({ transport, threadId, shown, bobReplies, loads, check, settle, network }) => {
    const late = gate();
    network(async (url, init, server) => {
      const response = await server(url, init);
      if (url.endsWith("/changes")) await late.opened;
      return response;
    });
    await check();
    await act(async () => void (await transport.reply({ threadId, body: "Mine", revision: null, mentions: [] })));
    await settle();
    expect(loads()).toEqual(ONCE);
    await bobReplies("Bob, meanwhile");
    late.open();
    await settle();
    expect(loads()).toEqual({});
    await check();
    expect(shown()).toEqual(["First", "Mine", "Bob, meanwhile"]);
    expect(loads()).toEqual(ONCE);
    await check();
    expect(loads()).toEqual({});
  });
});

test("an answer without a whole number for a version, as from an older server or through a proxy, reloads again on the next check, as before", async () => {
  await withPage(async ({ transport, threadId, shown, bobReplies, loads, check, settle, network }) => {
    // `v` is the version the server named: nothing beside it is guessed around.
    for (const named of [null, "", "abc", "0", "-v", "v.0", "v, v", "vabc", "0xv", "99999999999999999999"]) {
      network(async (url, init, server) => {
        const response = await server(url, init);
        if (named === null) response.headers.delete(VERSION);
        else if (response.headers.has(VERSION)) response.headers.set(VERSION, named.replaceAll("v", response.headers.get(VERSION)!));
        return response;
      });
      await act(async () => void (await transport.markUnread(threadId)));
      await act(async () => void (await transport.markRead({ threadId, seenThrough: Date.now() })));
      await settle();
      loads();
      await check();
      expect([named, loads()]).toEqual([named, ONCE]);
      await check();
      expect([named, loads()]).toEqual([named, {}]);
    }
    await bobReplies("Bob, at last");
    await check();
    expect(shown()).toEqual(["First", "Bob, at last"]);
  });
});

test("a change that was saved but never answered shows on the next check", async () => {
  await withPage(async ({ transport, threadId, shown, check, settle, network }) => {
    let lost = false;
    network(async (url, init, server) => {
      const response = await server(url, init);
      if (url.endsWith("/api/reply")) lost = true;
      // The reload right after it is lost too.
      if (lost && !url.endsWith("/changes") && !url.endsWith("/me")) throw new TypeError("network down");
      return response;
    });
    await act(async () => void (await transport.reply({ threadId, body: "Mine", revision: null, mentions: [] }).catch(() => {})));
    await settle();
    expect(lost).toBe(true);
    expect(shown()).toEqual(["First"]);
    network(null);
    await check();
    expect(shown()).toEqual(["First", "Mine"]);
  });
});

test("a database restored to an earlier version still reloads, before and after an own change", async () => {
  await withPage(async ({ transport, threadId, database, shown, bobReplies, loads, check, settle }) => {
    const restore = (version: number) => database.query("UPDATE settings SET value = ? WHERE key = 'revision'").run(String(version));
    restore(1);
    await bobReplies("Bob, after the restore");
    await check();
    expect(shown()).toEqual(["First", "Bob, after the restore"]);
    expect(loads()).toEqual(ONCE);

    await bobReplies("Bob, again");
    await bobReplies("Bob, and again");
    await check();
    loads();
    restore(1);
    await act(async () => void (await transport.reply({ threadId, body: "Mine", revision: null, mentions: [] })));
    await bobReplies("Bob, last");
    await settle();
    await check();
    expect(shown()).toEqual(["First", "Bob, after the restore", "Bob, again", "Bob, and again", "Mine", "Bob, last"]);
    loads();
    await check();
    expect(loads()).toEqual({});
  });
});

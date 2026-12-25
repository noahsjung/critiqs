import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { createCritiqsHandler, type CritiqsHandler, type CritiqsHandlerOptions } from "../src/http/index.ts";
import type { MailMessage } from "../src/signin.ts";
import { bunDriver, type SqlDriver } from "../src/sqlite/index.ts";
import { anchor } from "./contract.ts";
import { browser, signIn, SITE } from "./http-browser.ts";

// Who asked is looked up in the transaction that reads the answer: on SQLite, how many transactions each call
// takes, and what an ended session can still see. `postgres.test.ts` has the races only several connections can have.

const handlers: CritiqsHandler[] = [];
afterEach(() => {
  for (const handler of handlers.splice(0)) handler.close();
});

const capture = { status: "failed", failureReason: "x" } as const;
const NOWHERE = "p_00000000000000000000000000000000";

async function server(options: Partial<CritiqsHandlerOptions> = {}) {
  const database = new Database(":memory:");
  const sent: MailMessage[] = [];
  const statements: string[] = [];
  const driver = bunDriver(database);
  const seen = <T extends unknown[], R>(run: (sql: string, ...rest: T) => R) => (sql: string, ...rest: T) => (statements.push(sql), run(sql, ...rest));
  const traced = { exec: seen(driver.exec), run: seen(driver.run), get: seen(driver.get), all: seen(driver.all) } as SqlDriver;
  const handler = await createCritiqsHandler({ database: traced, mailer: { send: async (message) => void sent.push(message) }, ...options });
  handlers.push(handler);
  /** The statements `call` ran, one list for each transaction. */
  const transactions = async (call: () => Promise<unknown>) => {
    statements.length = 0;
    await call();
    const list: string[][] = [];
    for (const sql of statements) {
      if (sql.startsWith("BEGIN")) list.push([]);
      else if (!/^(COMMIT|ROLLBACK)/.test(sql)) list.at(-1)?.push(sql);
    }
    return list;
  };
  return { handler, sent, database, statements, transactions };
}

/** Dana's project with one thread with an image, open to anyone signed in. */
async function reviewed(options: Partial<CritiqsHandlerOptions> = {}) {
  const made = await server(options);
  const dana = await signIn(made.handler, made.sent, "dana@example.com", "Dana");
  const projectId = (await dana.api("createProject", { name: "Pilot", reviewAccess: "anyone" })).body.value as string;
  const fileId = await made.handler.store.saveFile(new Uint8Array([137, 80, 78, 71]), "image/png");
  const threadId = (await dana.api("createThread", { projectId, anchor, body: "Before", tags: [], capture })).body.value as string;
  made.database.query("UPDATE threads SET capture = ? WHERE id = ?").run(JSON.stringify({ status: "captured", fileId }), threadId);
  // A new thread's webhooks go out behind its answer.
  await made.handler.deliverWebhooks();
  return { ...made, dana, projectId, threadId };
}

const me = async (b: ReturnType<typeof browser>) => {
  const response = await b.request("/critiqs/me");
  return { status: response.status, body: await response.json() };
};

const signOut = (b: ReturnType<typeof browser>) =>
  b.request("/critiqs/auth/sign-out", { method: "POST", headers: { "X-Critiqs-Request": "1", Origin: SITE } });

test("a signed-in read looks its session up in the transaction that answers it, once", async () => {
  const { dana, projectId, threadId, transactions } = await reviewed();
  const calls: Record<string, () => Promise<{ status: number }>> = {
    project: () => dana.api("project", { projectId }),
    threads: () => dana.api("threads", { projectId }),
    thread: () => dana.api("thread", { threadId }),
    myProjects: () => dana.api("myProjects"),
    capture: () => dana.request(`/critiqs/capture?threadId=${threadId}`),
    me: () => dana.request("/critiqs/me"),
  };
  for (const [name, call] of Object.entries(calls)) {
    const ran = await transactions(async () => expect([name, (await call()).status]).toEqual([name, 200]));
    expect([name, ran.length]).toEqual([name, 1]);
    expect(ran[0]![0]).toContain("FROM sessions");
    expect(ran.flat().filter((sql) => sql.includes("sessions"))).toHaveLength(1);
  }
  // The poll every open tab repeats reads the session and its person, and writes nothing.
  expect(await transactions(calls.me!)).toEqual([[expect.stringMatching(/^SELECT .*FROM sessions/), expect.stringMatching(/^SELECT .*FROM users/)]]);
});

test("changes, calls that run in several transactions, signed-out calls, and the host app's sign-in take the transactions they took", async () => {
  const { handler, dana, projectId, threadId, transactions } = await reviewed();
  // Its own lookup, then the call, which never reads the sessions: on Postgres, everyone signing in would conflict with it.
  const others = { setStatus: { threadId, status: "resolved" }, recordProjectOpened: { projectId }, markRead: { threadId, seenThrough: 0 } };
  for (const [name, args] of Object.entries(others)) {
    const ran = await transactions(async () => expect([name, (await dana.api(name, args)).status]).toEqual([name, 200]));
    expect([name, ran.map((sql) => sql.some((one) => one.includes("sessions")))]).toEqual([name, [true, false]]);
  }
  const stranger = browser(handler);
  expect(await transactions(() => me(stranger))).toEqual([]);
  expect(await transactions(() => stranger.api("project", { projectId }))).toEqual([[]]);

  const host = await server({
    identify: () => {
      host.statements.push("identify");
      return { id: "42", name: "Lee", email: "lee@example.com" };
    },
  });
  const lee = browser(host.handler);
  // Even with a session cookie, the host app says who someone is, before any transaction.
  lee.jar.set("critiqs_session", dana.jar.get("critiqs_session")!);
  const answers = [await me(lee), await lee.api("project", { projectId }), await lee.request("/critiqs/capture?threadId=t_nowhere")];
  expect(answers.map(({ status }) => status)).toEqual([200, 404, 404]);
  expect(host.statements.filter((sql) => /^(identify|BEGIN)/.test(sql)).slice(-6)).toEqual(Array(3).fill(["identify", "BEGIN IMMEDIATE"]).flat());
  expect(host.statements.filter((sql) => /^SELECT .*FROM sessions/.test(sql))).toEqual([]);
});

test("what a session sees never comes from after it ended: by signing out, expiring, or its person's deletion", async () => {
  const ends: Record<string, (made: Awaited<ReturnType<typeof reviewed>>) => void> = {
    "signed out": ({ database }) => void database.exec("DELETE FROM sessions"),
    expired: ({ database }) => void database.query("UPDATE sessions SET ends_at = ?").run(Date.now()),
    deleted: ({ database }) => void database.exec("DELETE FROM users WHERE name = 'Dana'"),
  };
  for (const [how, end] of Object.entries(ends)) {
    const made = await reviewed();
    const { handler, dana, projectId, threadId, database } = made;
    // So a person can be deleted while their session is still stored.
    database.exec("PRAGMA foreign_keys = OFF");
    // Each request is waiting for the database when the session ends and, right after, a thread changes.
    let release!: () => void;
    const held = handler.store.transaction(() => new Promise<void>((resolve) => (release = resolve)));
    const asked = Promise.all([
      dana.api("threads", { projectId }),
      dana.api("thread", { threadId }),
      dana.request(`/critiqs/capture?threadId=${threadId}`),
      me(dana),
    ]);
    await Bun.sleep(20);
    const ended = handler.store.transaction(async () => {
      end(made);
      database.exec("UPDATE messages SET body = 'After'");
    });
    const late = Promise.all([
      dana.api("threads", { projectId }),
      dana.api("thread", { threadId }),
      dana.api("reply", { threadId, body: "Too late", revision: null }),
      dana.request(`/critiqs/capture?threadId=${threadId}`),
      me(dana),
    ]);
    release();
    await Promise.all([held, ended]);
    // Asked before: answered whole, from before.
    const [threads, thread, image, who] = await asked;
    expect([how, threads.body.value[0].preview.body, thread.body.value.messages[0].body, image.status, who.body.reviewer.name]).toEqual([how, "Before", "Before", 200, "Dana"]);
    // Asked after: nothing.
    const [threads2, thread2, reply2, image2, who2] = await late;
    for (const refused of [threads2, thread2, reply2]) {
      expect([how, refused]).toEqual([how, { status: 401, body: { error: { code: "unauthenticated", message: "Sign in to view feedback." } } }]);
    }
    expect([how, image2.status, who2]).toEqual([how, 401, { status: 200, body: { reviewer: null } }]);
    expect(database.query("SELECT count(*) AS n FROM messages").get()).toEqual({ n: 1 });
  }
});

test("when both the session and the request are bad, the same one is reported as before", async () => {
  const { handler, dana, database } = await reviewed();
  const raw = (b: ReturnType<typeof browser>, name: string, body: string, headers: Record<string, string> = { "X-Critiqs-Request": "1" }) =>
    b.request(`/critiqs/api/${name}`, { method: "POST", headers, body }).then(async (response) => [response.status, (await response.json()).error.code]);
  const forged = browser(handler);
  forged.jar.set("critiqs_session", "not-a-session");
  const expect401 = async (b: ReturnType<typeof browser>) => {
    // The request is checked first,
    expect(await raw(b, "project", "{}", {})).toEqual([403, "forbidden"]);
    expect(await raw(b, "nothing", "{}")).toEqual([404, "not-found"]);
    expect(await raw(b, "project", "{")).toEqual([400, "invalid"]);
    expect(await raw(b, "project", "{}")).toEqual([400, "invalid"]);
    // then who made it, then what they asked for.
    expect(await raw(b, "project", JSON.stringify({ projectId: NOWHERE }))).toEqual([401, "unauthenticated"]);
    expect(await raw(b, "createThread", JSON.stringify({ projectId: NOWHERE, anchor, body: "", tags: [], capture }))).toEqual([401, "unauthenticated"]);
    expect((await b.request("/critiqs/capture?threadId=t_nowhere")).status).toBe(401);
  };
  await expect401(forged);
  await expect401(browser(handler));
  // Someone signed in without an email address is told to verify it, before anything about the project.
  database.exec("UPDATE users SET email = NULL");
  const unverified = { error: { code: "email-unverified", message: "Verify your email address first." } };
  expect(await me(dana)).toEqual({ status: 403, body: unverified });
  expect(await dana.api("project", { projectId: NOWHERE })).toEqual({ status: 403, body: unverified });
  expect((await dana.request("/critiqs/capture?threadId=t_nowhere")).status).toBe(403);
  database.exec("DELETE FROM sessions");
  await expect401(dana);
});

test("a rename shows on the next check, and signing out ends every kind of answer", async () => {
  const { handler, sent, dana, projectId } = await reviewed();
  const before = (await me(dana)).body.reviewer;
  expect(before).toEqual({ id: expect.stringMatching(/^u_/), name: "Dana", email: "dana@example.com", pictureUrl: null });
  const other = await signIn(handler, sent, "dana@example.com", "Dana");
  await other.request("/critiqs/auth/profile", { method: "POST", headers: { "X-Critiqs-Request": "1", Origin: SITE }, body: JSON.stringify({ name: "Dana Kim" }) });
  expect((await me(dana)).body.reviewer).toEqual({ ...before, name: "Dana Kim" });
  const copy = browser(handler);
  for (const [name, value] of dana.jar) copy.jar.set(name, value);
  await signOut(dana);
  expect(await me(copy)).toEqual({ status: 200, body: { reviewer: null } });
  expect((await copy.api("project", { projectId })).status).toBe(401);
  // Only that session ended.
  expect((await me(other)).body.reviewer.name).toBe("Dana Kim");
});

test("the first person signed in still claims the server's project, whichever call they make first", async () => {
  const project = { id: "p_0123456789abcdef0123456789abcdef", name: "Pilot" };
  const firsts: Record<string, (b: ReturnType<typeof browser>) => Promise<unknown>> = {
    me,
    project: (b) => b.api("project", { projectId: project.id }),
    capture: (b) => b.request("/critiqs/capture?threadId=t_nowhere"),
  };
  for (const [name, first] of Object.entries(firsts)) {
    const { handler, sent, transactions } = await server({ project });
    // Asked signed out, which claims nothing.
    await first(browser(handler));
    const dana = await signIn(handler, sent, "dana@example.com", "Dana");
    // The lookup, the claim's own write, then the call.
    expect([name, (await transactions(() => first(dana))).length]).toEqual([name, 3]);
    expect([name, (await dana.api("project", { projectId: project.id })).body.value?.isOwner]).toEqual([name, true]);
    expect([name, (await transactions(() => first(dana))).length]).toEqual([name, 1]);
  }
});

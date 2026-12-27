import { expect, test } from "bun:test";
import * as operations from "../src/operations.ts";
import { inviteMember, ORGANIZATION_ONLY, removeMember } from "../src/organizations.ts";
import { deleteProject } from "../src/project-deletion.ts";
import type { ServerStore } from "../src/server-store.ts";
import type { Identity, Store, ThreadOrder } from "../src/store.ts";
import { anchor, reviewer } from "./contract.ts";

const dana = reviewer("Dana");
const riley = reviewer("Riley");
const capture = { status: "failed" as const, failureReason: "x" };
/** What the check reads for a member of a project limited to its organization, in order. */
const CHECK = ["users", "projects_with_access", "organizations", "memberships_with_scope"];

/** Every thread as the server read them before `listAllThreads`: a checked page at a time, in the transaction it is given. */
export async function pagedThreads(store: Store, who: Identity | null, args: { projectId: string; order?: ThreadOrder }) {
  const threads = [];
  let cursor: string | null = null;
  for (;;) {
    const result = await operations.listThreads(store, who, args, { numItems: operations.PAGE_SIZE, cursor });
    threads.push(...result.page);
    if (result.isDone) return threads;
    cursor = result.continueCursor;
  }
}

/** Dana's project, limited to her organization, which Riley has joined. */
export async function membersOnly(store: Pick<ServerStore, "transaction">) {
  return await store.transaction(async (s) => {
    const projectId = await operations.createProject(s, dana, { name: "Members only" });
    const organizationId = (await operations.getProject(s, dana, { projectId })).organization!.id;
    await inviteMember(s, dana, { organizationId, email: riley.email!, role: "member" }, Date.now());
    await operations.syncReviewer(s, riley);
    const userId = (await s.users.byToken(riley.tokenIdentifier))!._id;
    return { projectId, removeRiley: { organizationId, userId } };
  });
}

/** Adds threads in one transaction, which is much faster on Postgres. */
export async function addThreads(store: Pick<ServerStore, "transaction">, projectId: string, count: number, people: Identity[] = [dana]) {
  await store.transaction(async (s) => {
    for (let i = 0; i < count; i++) await operations.createThread(s, people[i % people.length]!, { projectId, anchor, body: `Thread ${i}`, tags: [], capture });
  });
}

/**
 * Reading all of a project's threads in one transaction on a SQL store: who may, and that access is checked once, first.
 * `statements` is where the store's driver adds each statement it is given.
 */
export function defineSqlThreadListTests(name: string, open: () => Promise<{ store: Pick<ServerStore, "transaction">; statements: string[] }>) {
  test(`${name}: reading every thread checks access once, before any thread, however many pages there are`, async () => {
    const { store, statements } = await open();
    const { projectId } = await membersOnly(store);
    let count = 0;
    for (const [total, pages] of [[0, 1], [40, 1], [41, 1], [121, 1], [200, 1], [201, 2], [405, 3]] as const) {
      await addThreads(store, projectId, total - count);
      count = total;
      statements.length = 0;
      const all = await store.transaction((s) => operations.listAllThreads(s, riley, { projectId }));
      const tables = statements.flatMap((sql) => /\bFROM (\w+)/.exec(sql)?.[1] ?? []);
      expect(tables.slice(0, CHECK.length + 1)).toEqual([...CHECK, "threads"]);
      expect(tables.filter((table) => table === "projects_with_access" || table === "organizations" || table === "memberships_with_scope")).toHaveLength(3);
      expect(statements.filter((sql) => sql.startsWith("SELECT * FROM threads WHERE project_id"))).toHaveLength(pages);
      // For each page: its threads, then their first messages, Riley's read states, and their authors, in one statement each.
      expect(statements.filter((sql) => /^SELECT/.test(sql))).toHaveLength(CHECK.length + pages * (total === 0 ? 1 : 4));
      expect(all).toHaveLength(total);
      expect(JSON.stringify(all)).toBe(JSON.stringify(await store.transaction((s) => pagedThreads(s, riley, { projectId }))));
    }
  }, 30_000);

  test(`${name}: reading every thread refuses whoever a page of them refuses, with the same error, before reading any`, async () => {
    const { store, statements } = await open();
    const { projectId, removeRiley } = await membersOnly(store);
    await addThreads(store, projectId, 41);
    const refusal = async (who: Identity | null, id = projectId) => {
      const errors = [];
      for (const read of [operations.listAllThreads, pagedThreads]) {
        statements.length = 0;
        const error = await store.transaction((s) => read(s, who, { projectId: id })).then(() => null, (caught: { code: string; message: string }) => ({ code: caught.code, message: caught.message }));
        if (error !== null) expect(statements.filter((sql) => /\bFROM (threads|messages|read_states)\b/.test(sql))).toEqual([]);
        errors.push(error);
      }
      expect(errors[0]).toEqual(errors[1]!);
      return errors[0];
    };
    const outside = { code: "forbidden", message: ORGANIZATION_ONLY };
    expect(await refusal(null)).toEqual({ code: "unauthenticated", message: "Sign in to view feedback." });
    expect(await refusal({ ...riley, emailVerified: false })).toEqual({ code: "email-unverified", message: "Verify your email address first." });
    expect(await refusal(reviewer("Sam"))).toEqual(outside);
    expect(await refusal(riley, "not-a-project")).toMatchObject({ code: "not-found" });

    // Access that ends between two requests: the next one is refused.
    expect(await refusal(riley)).toBeNull();
    await store.transaction((s) => removeMember(s, dana, removeRiley));
    expect(await refusal(riley)).toEqual(outside);

    // Open to anyone, it is anyone's who signed in, even before their first change; closed again, it isn't.
    await store.transaction((s) => operations.setReviewAccess(s, dana, { projectId, reviewAccess: "anyone" }));
    for (const who of [riley, reviewer("Newcomer")]) expect(await refusal(who)).toBeNull();
    expect(await refusal(null)).toMatchObject({ code: "unauthenticated" });
    await store.transaction((s) => operations.setReviewAccess(s, dana, { projectId, reviewAccess: "organization" }));
    expect(await refusal(riley)).toEqual(outside);

    expect(await refusal(dana)).toBeNull();
    await store.transaction((s) => deleteProject(s, dana, { projectId }));
    expect(await refusal(dana)).toEqual({ code: "not-found", message: "This project does not exist." });
  });

  test(`${name}: a page cursor from another project never shows that project's threads`, async () => {
    const { store } = await open();
    const mine = (await membersOnly(store)).projectId;
    const theirs = await store.transaction((s) => operations.createProject(s, reviewer("Sam"), { name: "Sam's" }));
    // In turns, so either project's cursor falls between the other's threads.
    for (let i = 0; i < 5; i++) {
      await addThreads(store, mine, 10);
      await addThreads(store, theirs, 10, [reviewer("Sam")]);
    }
    const all = (await store.transaction((s) => operations.listAllThreads(s, riley, { projectId: mine }))).map((thread) => thread._id);
    expect(all).toHaveLength(50);
    const { continueCursor } = await store.transaction((s) => operations.listThreads(s, reviewer("Sam"), { projectId: theirs }, { numItems: 15, cursor: null }));
    // Sam's 15th thread was made after 20 of Dana's.
    const after = await store.transaction((s) => operations.listThreads(s, riley, { projectId: mine }, { numItems: 40, cursor: continueCursor }));
    expect(after.page.map((thread) => thread._id)).toEqual(all.slice(20));
    await expect(store.transaction((s) => operations.listThreads(s, riley, { projectId: theirs }, { numItems: 40, cursor: continueCursor }))).rejects.toThrow(ORGANIZATION_ONLY);
  });

  test(`${name}: reading every thread gives exactly what reading a checked page at a time does, over random projects`, async () => {
    const { store } = await open();
    let seed = 20261225;
    const random = (below: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % below;
    const people = [dana, riley, reviewer("Sam"), reviewer("Lee")];
    let longest = 0;
    for (let round = 0; round < 4; round++) {
      const { projectId } = await membersOnly(store);
      // Written straight to the store, which is much faster on Postgres; several threads share each time.
      await store.transaction(async (s) => {
        const users: string[] = [];
        for (const person of people) users.push((await operations.requireUser(s, person))._id);
        // Every other project has more than one page of 200, even without its deleted threads.
        const total = round % 2 ? 250 + random(30) : random(100);
        for (let i = 0; i < total; i++) {
          const at = 1_000 + Math.floor(i / 3);
          const status = random(9) === 0 ? "deleted" : random(6) === 0 ? "resolved" : "open";
          const messages = random(12) === 0 ? 0 : 1 + random(2);
          const threadId = await s.threads.insert({ projectId, status, anchor, tags: random(2) ? ["Bug"] : [], capture, createdBy: users[random(4)]!, createdAt: at, lastMessageAt: at, messageCount: messages });
          for (let m = 0; m < messages; m++) await s.messages.insert({ threadId, authorId: users[random(4)]!, body: `Message ${i}.${m}`, createdAt: at, editedAt: null, revision: null, projectId });
          if (random(4) === 0) await s.readStates.insert({ userId: users[random(4)]!, threadId, lastReadAt: at - random(2), manualUnread: random(5) === 0 });
        }
      });
      if (round < 2) await store.transaction((s) => operations.setReviewAccess(s, dana, { projectId, reviewAccess: "anyone" }));
      for (const who of [...people, reviewer("Newcomer")])
        for (const order of [undefined, "newest"] as const) {
          const answer = (read: typeof pagedThreads) =>
            store.transaction((s) => read(s, who, { projectId, order })).then((threads) => ((longest = Math.max(longest, threads.length)), JSON.stringify(threads)), (error: { code: string; message: string }) => `${error.code}: ${error.message}`);
          expect(await answer(operations.listAllThreads)).toBe(await answer(pagedThreads));
        }
    }
    expect(longest).toBeGreaterThan(200);
  }, 30_000);
}

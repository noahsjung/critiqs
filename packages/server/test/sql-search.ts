import { expect } from "bun:test";
import { authorizeSearch, finalizeSearch, prepareSearch, retrieveSearch, runSearch, SEARCH_RESULTS } from "../src/ai/search.ts";
import * as operations from "../src/operations.ts";
import type { ServerStore } from "../src/server-store.ts";
import { anchor, reviewer } from "./contract.ts";
import { deployment } from "./contract-ai.ts";

/**
 * Proves a search on a SQL store takes a bounded number of statements, however many threads it finds. `statements` is
 * where the store's driver adds each statement it is given, without the ones that begin, set up, or end a transaction.
 */
export async function expectBatchedSearch(store: Pick<ServerStore, "transaction">, statements: string[]): Promise<void> {
  const people = ["Dana", "Lee", "Sam", "Riley"].map((name) => reviewer(name));
  const dana = people[0]!;
  const projectId = await store.transaction((s) => operations.createProject(s, dana, { name: "Searched", reviewAccess: "anyone" }));
  // In one transaction, which is much faster on Postgres.
  await store.transaction(async (s) => {
    for (let i = 0; i < SEARCH_RESULTS + 5; i++) {
      const threadId = await operations.createThread(s, people[i % 4]!, { projectId, anchor, body: `Move the button ${i} #layout`, tags: [], capture: { status: "failed", failureReason: "x" } });
      await operations.reply(s, people[(i + 1) % 4]!, { threadId, body: `Which button, ${i}?`, revision: null });
    }
  });
  for (const question of ["button", "#layout", "all"]) {
    statements.length = 0;
    const found = await runSearch({
      prepare: () => store.transaction((s) => prepareSearch(s, dana, { projectId, question, scope: { status: "all", screen: null } }, deployment, Date.now())),
      authorize: () => store.transaction((s) => authorizeSearch(s, dana, { projectId })),
      retrieve: (query, groups) => store.transaction((s) => retrieveSearch(s, dana, { projectId, query, groups })),
      finalize: (response) => store.transaction((s) => finalizeSearch(s, dana, { projectId, response })),
      reserve: () => Promise.reject(new Error("No AI expected")),
      settle: () => Promise.reject(new Error("No AI expected")),
      model: () => {
        throw new Error("No AI expected");
      },
      deployment,
      now: Date.now(),
    });
    expect(found.results).toHaveLength(SEARCH_RESULTS);
    expect(statements.length).toBeGreaterThan(0);
    expect(statements.length).toBeLessThanOrEqual(35);
  }
}

import { defineContract, type ContractBackend, reviewer } from "@critiqs/server/contract";
import { defineAddressContract } from "@critiqs/server/contract-addresses";
import { defineWorkspaceContract } from "@critiqs/server/contract-workspace";
import { defineProjectAccessContract } from "@critiqs/server/contract-project-access";
import { defineProjectDeletionContract } from "@critiqs/server/contract-project-deletion";
import { defineSitesContract } from "@critiqs/server/contract-sites";
import { defineThumbnailsContract } from "@critiqs/server/contract-thumbnails";
import { defineWebhooksContract } from "@critiqs/server/contract-webhooks";
import { defineAiContract } from "@critiqs/server/contract-ai";
import { defineDeveloperEmailContract, defineOnboardingContract } from "@critiqs/server/contract-onboarding";
import { defineTicketContract } from "@critiqs/server/contract-tickets";
import { defineTicketLinkContract } from "@critiqs/server/contract-ticket-links";
import { defineTicketDraftContract } from "@critiqs/server/contract-ticket-drafts";
import { defineTicketStatusContract } from "@critiqs/server/contract-ticket-status";
import { operations, readImageHeader, type Plan } from "@critiqs/server";
import { afterEach, expect, test } from "bun:test";
import type { Id } from "../convex/_generated/dataModel";
import { convexStore } from "../convex/lib/store";
import { anchor, setup } from "./harness";

afterEach(() => {
  delete process.env.CRITIQS_PLANS;
});

function convexBackend(plans?: Record<string, Plan>): ContractBackend {
  // Convex's per-transaction limits apply, as on a deployment.
  const t = setup({ limits: true });
  const ready =
    plans === undefined
      ? Promise.resolve()
      : t.run(async (ctx) => {
          for (const plan of Object.values(plans)) await ctx.db.insert("plans", plan);
        });
  // Critiqs Cloud turns plans on for its whole deployment.
  const withEnv = async <T,>(work: () => Promise<T>) => {
    await ready;
    if (plans !== undefined) process.env.CRITIQS_PLANS = "enabled";
    else delete process.env.CRITIQS_PLANS;
    return await work();
  };
  let uploader: Promise<{ projectId: Id<"projects">; uploadedBy: Id<"users"> }> | undefined;
  return {
    run: (operation) => withEnv(() => t.run((ctx) => operation(convexStore(ctx)))),
    saveFile: (contentType, content = 64) =>
      withEnv(async () => {
        const data = typeof content === "number" ? new Uint8Array(content) : content;
        const storageId = await t.run((ctx) => ctx.storage.store(new Blob([data], contentType === null ? {} : { type: contentType })));
        // The upload route records what an image's bytes are on its reservation; here an uploader's own project holds them.
        const image = readImageHeader(data);
        if (image !== null) {
          const { projectId, uploadedBy } = await (uploader ??= t.run(async (ctx) => {
            const store = convexStore(ctx);
            const who = reviewer("Uploader");
            const projectId = await operations.createProject(store, who, { name: "Uploads" });
            return { projectId: projectId as Id<"projects">, uploadedBy: (await operations.requireUser(store, who))._id as Id<"users"> };
          }));
          await t.run((ctx) => ctx.db.insert("uploads", { projectId, uploadedBy, purpose: "capture", status: "ready", storageId, size: data.byteLength, image, createdAt: Date.now() }));
        }
        return storageId;
      }),
    storeFile: (data) => withEnv(() => t.run((ctx) => ctx.storage.store(data))),
    readFile: async (fileId) => {
      const bytes = await t.run(async (ctx) => (await (await ctx.storage.get(fileId as Id<"_storage">))?.arrayBuffer()) ?? null);
      return bytes === null ? null : new Blob([bytes]);
    },
    withPlans: (next) => convexBackend(next),
    changePlans: async (next) => {
      await t.run(async (ctx) => {
        for (const plan of await ctx.db.query("plans").collect()) await ctx.db.delete(plan._id);
        for (const plan of Object.values(next)) await ctx.db.insert("plans", plan);
      });
    },
    deleteUser: async (userId) => {
      await t.run(async (ctx) => {
        await ctx.db.delete(userId as Id<"users">);
      });
    },
  };
}

defineContract("Convex", () => convexBackend());
defineAiContract("Convex", () => convexBackend());
defineOnboardingContract("Convex", () => convexBackend());
defineDeveloperEmailContract("Convex", () => convexBackend());
defineAddressContract("Convex", () => convexBackend());
defineWorkspaceContract("Convex", () => convexBackend());
defineProjectAccessContract("Convex", () => convexBackend());
defineProjectDeletionContract("Convex", () => convexBackend());
defineSitesContract("Convex", () => convexBackend());
defineThumbnailsContract("Convex", () => convexBackend());
defineWebhooksContract("Convex", () => convexBackend());
defineTicketContract("Convex", () => convexBackend());
defineTicketLinkContract("Convex", () => convexBackend());
defineTicketDraftContract("Convex", () => convexBackend());
defineTicketStatusContract("Convex", () => convexBackend());

test("Convex: opening and exporting a thread read each person at most once without adding reads for a one-comment thread", async () => {
  const t = setup({ limits: true });
  const people = ["Dana", "Lee", "Sam", "Riley"].map((name) => reviewer(name));
  const dana = people[0]!;
  const failed = { status: "failed" as const, failureReason: "x" };
  const projectId = await t.run((ctx) => operations.createProject(convexStore(ctx), dana, { name: "Convex Batched", reviewAccess: "anyone" }));
  const userIds: string[] = [];
  for (const person of people) {
    await t.run((ctx) => operations.createThread(convexStore(ctx), person, { projectId, anchor, body: `Seed ${person.name}`, tags: [], capture: failed }));
    userIds.push((await t.run((ctx) => convexStore(ctx).users.byToken(person.tokenIdentifier)))!._id);
  }
  const ownOne = await t.run((ctx) => operations.createThread(convexStore(ctx), dana, { projectId, anchor, body: "Solo", tags: [], capture: failed }));
  const otherOne = await t.run((ctx) => operations.createThread(convexStore(ctx), people[1]!, { projectId, anchor, body: "Lee solo", tags: [], capture: failed }));
  const longThread = await t.run((ctx) =>
    operations.createThread(convexStore(ctx), dana, {
      projectId,
      anchor,
      body: "Start",
      tags: [],
      capture: failed,
      mentions: people.slice(1).map((p, i) => ({ userId: userIds[i + 1]!, label: p.name! })),
    }),
  );
  for (let i = 1; i < 50; i++) {
    const mentionIdx = (i + 1) % people.length;
    await t.run((ctx) =>
      operations.reply(convexStore(ctx), people[i % people.length]!, {
        threadId: longThread,
        body: `Reply ${i}`,
        revision: null,
        mentions: [{ userId: userIds[mentionIdx]!, label: people[mentionIdx]!.name! }],
      }),
    );
  }
  await t.run((ctx) => operations.setStatus(convexStore(ctx), people[1]!, { threadId: longThread, status: "resolved" }));

  const countUserGets = async <T,>(run: (store: ReturnType<typeof convexStore>) => Promise<T>) => {
    let userGets = 0;
    const result = await t.run(async (ctx) => {
      const origGet = ctx.db.get.bind(ctx.db);
      const db = new Proxy(ctx.db, {
        get(target, prop, receiver) {
          if (prop === "get") {
            return async (id: unknown) => {
              const doc = await origGet(id as never);
              if (doc !== null && typeof doc === "object" && "tokenIdentifier" in doc) userGets++;
              return doc;
            };
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      return await run(convexStore({ ...ctx, db }));
    });
    return { result, userGets };
  };

  // One-comment threads: 0 user db.get when viewer is the author, 1 when another person is.
  expect((await countUserGets((s) => operations.getThread(s, dana, { threadId: ownOne }, { numItems: 40, cursor: null }))).userGets).toBe(0);
  expect((await countUserGets((s) => operations.getThread(s, dana, { threadId: otherOne }, { numItems: 40, cursor: null }))).userGets).toBe(1);

  // statusChangedByTickets hides statusChangedBy without reading that user's record.
  await t.run((ctx) => convexStore(ctx).threads.patch(ownOne, { status: "resolved", statusChangedBy: userIds[1]!, statusChangedByTickets: true }));
  const byTicket = await countUserGets((s) => operations.getThread(s, dana, { threadId: ownOne }, { numItems: 40, cursor: null }));
  expect(byTicket.result.statusChangedByName).toBeNull();
  expect(byTicket.result.resolvedByTickets).toBe(true);
  expect(byTicket.userGets).toBe(0);

  // 50-comment thread across 4 people (Dana is viewer): only the 3 other users read once per page.
  const page1 = await countUserGets((s) => operations.getThread(s, dana, { threadId: longThread }, { numItems: 40, cursor: null }));
  expect(page1.result.page).toHaveLength(40);
  expect(page1.userGets).toBe(3);
  const page2 = await countUserGets((s) => operations.getThread(s, dana, { threadId: longThread }, { numItems: 40, cursor: page1.result.continueCursor }));
  expect(page2.result.page).toHaveLength(10);
  expect(page2.userGets).toBe(3);

  const exp1 = await countUserGets((s) => operations.exportThreads(s, dana, { projectId, threadIds: [longThread], threadIndex: 0 }, { numItems: 40, cursor: null }));
  expect(exp1.result.page).toHaveLength(40);
  expect(exp1.userGets).toBe(3);
});

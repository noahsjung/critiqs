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
import { afterEach } from "bun:test";
import type { Id } from "../convex/_generated/dataModel";
import { convexStore } from "../convex/lib/store";
import { setup } from "./harness";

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

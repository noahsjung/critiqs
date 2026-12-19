import type { LocalSearchPlan, LocalSearchRetrieved, SearchResponse } from "@critiqs/core";
import {
  authorizeSearch,
  finalizeSearch,
  prepareLocalSearch,
  prepareSearch,
  retrieveSearch,
  validateLocalSearchGroups,
  validateLocalSearchQuery,
  validateLocalSearchResponse,
} from "@critiqs/server";
import { v } from "convex/values";
import { internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { deployment } from "./lib/ai";
import { convexStore, identityOf, run } from "./lib/store";

// The steps of a search, each its own transaction, run by the `ai.search`
// action with the model called between them. Each checks the reviewer's
// access again. Public `*Local` endpoints run the same checks for
// client-assisted Local AI without returning any connection or secret.

const searchStatus = v.union(v.literal("open"), v.literal("resolved"), v.literal("all"));
const scope = v.object({ status: searchStatus, screen: v.union(v.string(), v.null()) });
const searchQueryValidator = v.object({
  terms: v.array(v.string()),
  tags: v.array(v.string()),
  groupIds: v.array(v.string()),
  status: searchStatus,
  screen: v.union(v.string(), v.null()),
  since: v.union(v.number(), v.null()),
  until: v.union(v.number(), v.null()),
});
const searchGroupValidator = v.object({
  id: v.string(),
  name: v.optional(v.string()),
  tagKeys: v.array(v.string()),
  partial: v.optional(v.boolean()),
});
const searchResultValidator = v.object({
  threadId: v.string(),
  status: v.union(v.literal("open"), v.literal("resolved")),
  screen: v.string(),
  tags: v.array(v.string()),
  lastMessageAt: v.number(),
  messageCount: v.number(),
  preview: v.union(v.object({ body: v.string(), authorName: v.string() }), v.null()),
  matches: v.array(v.object({ messageId: v.string(), excerpt: v.string() })),
});
const insightValidator = v.object({
  title: v.string(),
  detail: v.string(),
  threadIds: v.array(v.string()),
});
const searchResponseValidator = v.object({
  mode: v.union(v.literal("ai"), v.literal("basic")),
  notice: v.union(v.string(), v.null()),
  noticeCode: v.optional(v.literal("setup-ai")),
  query: searchQueryValidator,
  results: v.array(searchResultValidator),
  truncated: v.boolean(),
  insights: v.array(insightValidator),
  insightNotice: v.union(v.string(), v.null()),
});

export const prepare = internalMutation({
  args: { projectId: v.string(), question: v.string(), scope },
  handler: async (ctx, args) => run(async () => prepareSearch(convexStore(ctx), await identityOf(ctx), args, deployment(), Date.now())),
});

/** Checks access again right before each request to the model (see `authorizeSearch`). */
export const authorize = internalQuery({
  args: { projectId: v.string() },
  handler: async (ctx, args) => run(async () => authorizeSearch(convexStore(ctx), await identityOf(ctx), args)),
});

export const retrieve = internalQuery({
  args: { projectId: v.string(), query: v.any(), groups: v.any() },
  handler: async (ctx, args) => run(async () => retrieveSearch(convexStore(ctx), await identityOf(ctx), args)),
});

export const finalize = internalQuery({
  args: { projectId: v.string(), response: v.any() },
  handler: async (ctx, args) => run(async () => finalizeSearch(convexStore(ctx), await identityOf(ctx), args)),
});

/** Prepares a client-assisted Local AI search without returning any connection or secret. */
export const prepareLocal = mutation({
  args: { projectId: v.id("projects"), question: v.string(), scope },
  handler: async (ctx, args): Promise<LocalSearchPlan> =>
    run(async () => prepareLocalSearch(convexStore(ctx), await identityOf(ctx), args, Date.now())),
});

/** Retrieves matching threads and insight candidates for a client-interpreted Local AI query. */
export const retrieveLocal = query({
  args: { projectId: v.id("projects"), query: searchQueryValidator, groups: v.array(searchGroupValidator) },
  handler: async (ctx, args): Promise<LocalSearchRetrieved> =>
    run(async () =>
      retrieveSearch(convexStore(ctx), await identityOf(ctx), {
        projectId: args.projectId,
        query: validateLocalSearchQuery(args.query),
        groups: validateLocalSearchGroups(args.groups),
      }),
    ),
});

/** Re-checks access and thread visibility before returning a client-assisted Local AI search response. */
export const finalizeLocal = query({
  args: { projectId: v.id("projects"), response: searchResponseValidator },
  handler: async (ctx, args): Promise<SearchResponse> =>
    run(async () =>
      finalizeSearch(convexStore(ctx), await identityOf(ctx), {
        projectId: args.projectId,
        response: validateLocalSearchResponse(args.response),
      }),
    ),
});

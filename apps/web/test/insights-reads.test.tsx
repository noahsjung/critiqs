import { expect, test } from "bun:test";
import type { MockupSummary, ThreadSummary } from "@critiqs/core";
import { ConvexProvider, type ConvexReactClient } from "convex/react";
import { getFunctionName } from "convex/server";
import { act } from "react";
import { type BackendFeatures, convexBackend } from "../src/backend.ts";
import { render, rerender } from "./render.tsx";

// What the insights page asks a Convex backend for: on one that reports
// `insights`, only the pages it shows, newest created first, and every
// screen's mockups by name; on an older one, every page, ordered here.

const FEATURES: BackendFeatures = { createKeys: false, addressEdits: false, developerResends: false, workspace: true, sites: true, siteLookup: false, thumbnails: false, customThumbnails: false, mockups: true, insights: true, projectDeletion: false, startupVisibility: false, reviewLinks: null };

type Args = { paginationOpts: { numItems: number; cursor: string | null }; order?: string; scope?: unknown };

/** A Convex client whose lists hold `total` items, a page from each cursor; it sees which pages are subscribed and with what. */
function fakeClient(total: number, failAt: number | null = null) {
  const watched = new Map<string, { name: string; args: Args }>();
  /** Each page subscribed, by its cursor, in order: a page read again is listed again. */
  const subscribed: (string | null)[] = [];
  let failing = failAt;
  const listeners = new Set<() => void>();
  const client = {
    watchQuery(query: unknown, args: Args) {
      const name = getFunctionName(query as never);
      const key = `${name} ${JSON.stringify(args)}`;
      const start = Number(args.paginationOpts.cursor ?? 0);
      const end = Math.min(total, start + args.paginationOpts.numItems);
      const page = Array.from({ length: end - start }, (_, i) => item(name, start + i));
      const result = { page, continueCursor: String(end), isDone: end === total };
      return {
        localQueryResult: () => {
          if (start === failing) throw new Error("Something went wrong.");
          return result;
        },
        onUpdate: (callback: () => void) => {
          watched.set(key, { name, args });
          subscribed.push(args.paginationOpts.cursor);
          listeners.add(callback);
          return () => {
            watched.delete(key);
            listeners.delete(callback);
          };
        },
        journal: () => undefined,
      };
    },
  };
  return {
    client: client as unknown as ConvexReactClient,
    watched,
    subscribed,
    /** The failing page loads from now on. */
    heal: () => void (failing = null),
  };
}

/** The `index`th item of a list, made and active later the further along it is. */
function item(name: string, index: number): ThreadSummary | MockupSummary {
  return { _id: `${name}-${index}`, createdAt: 1_000 + index, lastMessageAt: 1_000 + index, listedAt: 1_000 + index, updatedAt: 1_000 + index } as unknown as ThreadSummary;
}

async function shown<T>(read: (count: number) => { status: string; data?: { items: { _id: string }[]; complete: boolean } }, client: ConvexReactClient, count: number) {
  let latest: ReturnType<typeof read> | null = null;
  function Probe() {
    latest = read(count);
    return null;
  }
  await render(
    <ConvexProvider client={client}>
      <Probe />
    </ConvexProvider>,
  );
  await act(async () => {});
  return latest as unknown as { status: string; data?: { items: { _id: string }[]; complete: boolean }; message?: string } & T;
}

test("on a backend with insights, the first screen of comments subscribes one page, newest created first; Show more subscribes the next", async () => {
  const { client, watched } = fakeClient(801);
  const backend = convexBackend(client, null, { siteUrl: "https://example.invalid", getToken: async () => null }, FEATURES);
  const first = await shown((count) => backend.useThreads("p1", count, 0), client, 20);
  expect([...watched.values()].map((one) => [one.name, one.args.order, one.args.paginationOpts])).toEqual([["threads:list", "newest", { numItems: 20, cursor: null }]]);
  expect([first.status, first.data?.items.length, first.data?.complete]).toEqual(["ready", 20, false]);
  const more = await shown((count) => backend.useThreads("p1", count, 0), client, 40);
  expect([...watched.values()].map((one) => one.args.paginationOpts.cursor)).toEqual([null, "20"]);
  expect([more.data?.items.length, more.data?.complete]).toEqual([40, false]);
});

test("on a backend with insights, mockups are read by every screen's scope, a page at a time", async () => {
  const { client, watched } = fakeClient(25);
  const backend = convexBackend(client, null, { siteUrl: "https://example.invalid", getToken: async () => null }, FEATURES);
  const first = await shown((count) => backend.useMockups("p1", count, 0), client, 20);
  expect([...watched.values()].map((one) => [one.name, one.args.scope, one.args.paginationOpts.numItems])).toEqual([["mockups:listPage", { all: true }, 20]]);
  expect([first.data?.items.length, first.data?.complete]).toEqual([20, false]);
  const all = await shown((count) => backend.useMockups("p1", count, 0), client, 40);
  expect([all.data?.items.length, all.data?.complete]).toEqual([25, true]);
});

test("an older backend is read whole, without the arguments it would refuse, and ordered newest created first here", async () => {
  const { client, watched } = fakeClient(45);
  const backend = convexBackend(client, null, { siteUrl: "https://example.invalid", getToken: async () => null }, { ...FEATURES, insights: false });
  const threads = await shown((count) => backend.useThreads("p1", count, 0), client, 20);
  expect([...watched.values()].every((one) => one.args.order === undefined)).toBe(true);
  expect(threads.data?.items.map((one) => one._id).slice(0, 2)).toEqual(["threads:list-44", "threads:list-43"]);
  expect([threads.data?.items.length, threads.data?.complete]).toEqual([20, false]);
  const mockups = await shown((count) => backend.useMockups("p1", count, 0), client, 20);
  expect([...watched.values()].filter((one) => one.name === "mockups:listPage").map((one) => one.args.scope)).toContainEqual({ otherThan: "\u0000" });
  expect(mockups.data?.items[0]?._id).toBe("mockups:listPage-44");
});

type Read = { status: string; message?: string; data?: { items: { _id: string }[]; complete: boolean; failed: string | null } };

/** A page reading `read(attempt)`, live, and a way to render it again with another attempt. */
async function reading(client: ConvexReactClient, read: (attempt: number) => Read) {
  const latest: { value: Read | null } = { value: null };
  function Probe({ attempt }: { attempt: number }) {
    latest.value = read(attempt);
    return null;
  }
  const view = (attempt: number) => (
    <ConvexProvider client={client}>
      <Probe attempt={attempt} />
    </ConvexProvider>
  );
  await render(view(0));
  await act(async () => {});
  return {
    latest: () => latest.value!,
    retry: async (attempt: number) => {
      await rerender(view(attempt));
      await act(async () => {});
    },
  };
}

test("a later page that fails keeps the pages before it and says it failed, never a shorter list that looks complete; Try again reads only that page again", async () => {
  const fake = fakeClient(60, 20);
  const backend = convexBackend(fake.client, null, { siteUrl: "https://example.invalid", getToken: async () => null }, FEATURES);
  const page = await reading(fake.client, (attempt) => backend.useThreads("p1", 40, attempt));
  expect([page.latest().status, page.latest().data?.items.length, page.latest().data?.complete, page.latest().data?.failed]).toEqual(["ready", 20, false, "Something went wrong. Try again."]);
  fake.heal();
  await page.retry(1);
  expect([page.latest().status, page.latest().data?.items.length, page.latest().data?.failed]).toEqual(["ready", 40, null]);
  // The first page was subscribed once and stayed; only the failed one was read again.
  expect(fake.subscribed).toEqual([null, "20", "20"]);
});

test("a first page that fails fails the read; Try again reads it again", async () => {
  const fake = fakeClient(60, 0);
  const backend = convexBackend(fake.client, null, { siteUrl: "https://example.invalid", getToken: async () => null }, FEATURES);
  const page = await reading(fake.client, (attempt) => backend.useThreads("p1", 20, attempt));
  expect([page.latest().status, page.latest().message]).toEqual(["error", "Something went wrong. Try again."]);
  fake.heal();
  await page.retry(1);
  expect([page.latest().status, page.latest().data?.items.length]).toEqual(["ready", 20]);
});

test("an older backend's whole read fails as a whole; Try again reads only the page that failed", async () => {
  // Its pages are 40 long: the second fails.
  const fake = fakeClient(60, 40);
  const older = convexBackend(fake.client, null, { siteUrl: "https://example.invalid", getToken: async () => null }, { ...FEATURES, insights: false });
  const page = await reading(fake.client, (attempt) => older.useThreads("p1", 20, attempt));
  expect(page.latest().status).toBe("error");
  fake.heal();
  await page.retry(1);
  expect([page.latest().status, page.latest().data?.items.length, page.latest().data?.complete]).toEqual(["ready", 20, false]);
  expect(fake.subscribed).toEqual([null, "40", "40"]);
});

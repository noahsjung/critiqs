import { useQueries } from "convex/react";
import { type FunctionArgs, type FunctionReference, type FunctionReturnType, getFunctionName, type PaginationResult } from "convex/server";
import { useEffect, useMemo, useRef, useState } from "react";
import { pageChain } from "../../../packages/react/src/page-chain.ts";
import { describeError, type QueryState } from "./shared.ts";

type RequestForQueries = Parameters<typeof useQueries>[0];

/** The first items of a list read a page at a time, and whether they are all of it. */
export interface FirstItems<T> {
  items: T[];
  complete: boolean;
  /** More pages were asked for and haven't arrived yet; `items` are those before them. */
  loadingMore: boolean;
  /**
   * The page after `items` failed to load, and why: `items` are the pages
   * before it, which still show, and the list is not complete. Raising the
   * read's `attempt` reads that page again. Null when nothing failed.
   */
  failed: string | null;
}

/**
 * The first `pageCount` live pages of a paginated query, `numItems` each, in
 * the query's order: only those pages are subscribed, so a long list costs
 * what it shows. Raising `pageCount` subscribes the next page, and the pages
 * already shown stay while it loads.
 *
 * A first page that fails fails the read. A later one gives the pages before
 * it with `failed`, never a shorter list that looks complete. Raising
 * `attempt` (Try again) drops the failed page and those after it for one
 * render, so they are subscribed afresh, and keeps the pages before it
 * subscribed: only what failed is read again.
 */
export function useFirstPages<Query extends FunctionReference<"query", "public", { paginationOpts: unknown }, PaginationResult<unknown>>>(
  query: Query,
  args: Omit<FunctionArgs<Query>, "paginationOpts"> | "skip",
  pageCount: number,
  numItems: number,
  attempt: number,
): QueryState<FirstItems<FunctionReturnType<Query>["page"][number]>> {
  type Item = FunctionReturnType<Query>["page"][number];
  const name = getFunctionName(query);
  const key = args === "skip" ? "skip" : JSON.stringify(args);
  const [chain, setChain] = useState<{ key: string; cursors: (string | null)[] }>({ key, cursors: [null] });
  // The page Try again is reading afresh: it and those after it are left out until the next commit.
  const [retry, setRetry] = useState<{ attempt: number; from: number | null }>({ attempt, from: null });
  const cursors = (chain.key === key ? chain.cursors : [null]).slice(0, Math.max(1, pageCount));
  const requests = useMemo(
    (): RequestForQueries =>
      args === "skip"
        ? {}
        : Object.fromEntries(
            cursors.flatMap((cursor, i) => (retry.from !== null && i >= retry.from ? [] : [[String(i), { query, args: { ...args, paginationOpts: { numItems, cursor } } }]])),
          ),
    [name, key, numItems, JSON.stringify(cursors), retry.from],
  );
  const results = useQueries(requests) as Record<string, PaginationResult<Item> | Error | undefined>;
  const { pages, next, failure, complete } = pageChain<PaginationResult<Item>>(cursors, results);
  // The page that failed: the one that answered with an error, or the one whose cursor didn't advance.
  const failedAt = failure === null ? null : results[String(pages.length)] instanceof Error ? pages.length : Math.max(0, pages.length - 1);
  if (retry.attempt !== attempt) setRetry({ attempt, from: failedAt });
  useEffect(() => {
    if (retry.from !== null) setRetry({ attempt: retry.attempt, from: null });
  }, [retry.attempt, retry.from]);
  // Only the pages asked for: the one after them waits for Show more.
  const wanted = next.slice(0, Math.max(1, pageCount));
  const wantedKey = JSON.stringify(wanted);
  useEffect(() => {
    if (args === "skip") {
      if (chain.key !== key) setChain({ key, cursors: [null] });
      return;
    }
    if (failure === null && (chain.key !== key || JSON.stringify(chain.cursors) !== wantedKey)) setChain({ key, cursors: wanted });
  }, [key, wantedKey, failure]);
  const settled = useRef<{ key: string; data: FirstItems<Item> } | null>(null);
  if (args === "skip") {
    settled.current = null;
    return { status: "loading" };
  }
  if (failure !== null && failedAt !== null) {
    if (failedAt === 0) return describeError(failure);
    return { status: "ready", data: { items: pages.slice(0, failedAt).flatMap((page) => page.page), complete: false, loadingMore: false, failed: describeError(failure).message } };
  }
  const loaded = complete || pages.length >= pageCount;
  if (loaded) settled.current = { key, data: { items: pages.flatMap((page) => page.page), complete, loadingMore: false, failed: null } };
  // While the next page loads, the pages already shown stay; never another list's.
  if (settled.current?.key !== key) return { status: "loading" };
  return { status: "ready", data: loaded ? settled.current.data : { ...settled.current.data, loadingMore: true } };
}

/**
 * A list an older backend gives whole, read with `useFirstPages` (every page,
 * `numItems` each), newest first by `at`, cut to the first `count`: loading
 * until every page is read, and failed when any page fails, since a part of
 * it can't be ordered. `attempt` reads a failed page again, as there.
 */
export function useWholeNewestFirst<Query extends FunctionReference<"query", "public", { paginationOpts: unknown }, PaginationResult<unknown>>>(
  query: Query,
  args: Omit<FunctionArgs<Query>, "paginationOpts"> | "skip",
  at: (item: FunctionReturnType<Query>["page"][number]) => number,
  count: number,
  attempt: number,
): QueryState<FirstItems<FunctionReturnType<Query>["page"][number]>> {
  const whole = useFirstPages(query, args, Number.POSITIVE_INFINITY, 40, attempt);
  if (whole.status !== "ready") return whole;
  if (whole.data.failed !== null) return { status: "error", code: "error", message: whole.data.failed };
  // Every page is read, or a list read whole before still shows while the pages it grew by load.
  const sorted = [...whole.data.items].sort((a, b) => at(b) - at(a));
  return { status: "ready", data: { items: sorted.slice(0, count), complete: sorted.length <= count, loadingMore: false, failed: null } };
}

import { pageChain, sameCursors } from "../page-chain.ts";
import { describeError, type QueryState } from "../transport.ts";
import { useQueries } from "convex/react";
import { type FunctionArgs, type FunctionReference, type FunctionReturnType, getFunctionName } from "convex/server";

import { useEffect, useMemo, useRef, useState } from "react";

type RequestForQueries = Parameters<typeof useQueries>[0];

const LOADING: QueryState<never> = { status: "loading" };

/**
 * Like `useQuery`, but reports Critiqs's errors (signed out, deleted thread,
 * unknown project) as values the interface can explain, instead of throwing.
 */
export function useQueryState<Query extends FunctionReference<"query">>(
  query: Query,
  args: FunctionArgs<Query> | "skip",
): QueryState<FunctionReturnType<Query>> {
  // `api.*` references are proxies that differ on every access, so key on the function's name.
  const name = getFunctionName(query);
  const key = args === "skip" ? "skip" : JSON.stringify(args);
  const queries = useMemo(
    (): RequestForQueries => (args === "skip" ? {} : { result: { query, args } }),
    [name, key],
  );
  const result = useQueries(queries).result;
  if (args === "skip" || result === undefined) return LOADING;
  if (result instanceof Error) return describeError(result);
  return { status: "ready", data: result };
}

/** Loads bounded live pages in order. A failed page never becomes a partial success. */
export function useAllPages<Query extends FunctionReference<"query">>(
  query: Query,
  args: Omit<FunctionArgs<Query>, "paginationOpts"> | "skip",
): QueryState<FunctionReturnType<Query>[]> {
  const name = getFunctionName(query);
  const argsKey = args === "skip" ? "skip" : JSON.stringify(args);
  const queryKey = args === "skip" ? "skip" : `${name}\0${argsKey}`;
  const lastComplete = useRef<{
    key: string;
    cursors: readonly (string | null)[];
    data: FunctionReturnType<Query>[];
  } | null>(null);
  const [chain, setChain] = useState<{ key: string; cursors: (string | null)[] }>({ key: queryKey, cursors: [null] });
  const cursors = chain.key === queryKey ? chain.cursors : [null];
  const cursorsKey = JSON.stringify(cursors);
  const requests = useMemo(
    (): RequestForQueries =>
      args === "skip"
        ? {}
        : Object.fromEntries(
            cursors.map((cursor, i) => [String(i), { query, args: { ...args, paginationOpts: { numItems: 40, cursor } } }]),
          ),
    [name, argsKey, cursorsKey],
  );
  const results = useQueries(requests);
  const previous =
    lastComplete.current?.key === queryKey
      ? { cursors: lastComplete.current.cursors, pages: lastComplete.current.data }
      : undefined;
  const { pages, next, failure, complete } = pageChain<FunctionReturnType<Query>>(cursors, results, previous);
  const nextKey = JSON.stringify(next);
  const skipped = args === "skip";
  useEffect(() => {
    if (skipped) {
      if (chain.key !== queryKey) setChain({ key: queryKey, cursors: [null] });
      return;
    }
    if (failure === null && (chain.key !== queryKey || !sameCursors(chain.cursors, next))) {
      setChain({ key: queryKey, cursors: next });
    }
  }, [queryKey, skipped, nextKey, failure]);

  if (failure === null) {
    if (skipped) lastComplete.current = null;
    else if (
      complete &&
      (lastComplete.current === null ||
        lastComplete.current.key !== queryKey ||
        lastComplete.current.data !== pages ||
        !sameCursors(lastComplete.current.cursors, next))
    ) {
      lastComplete.current = { key: queryKey, cursors: next, data: pages };
    }
  }

  // Keep the current sidebar/pins and a discussion's draft mounted while a
  // live boundary update loads replacement pages. Never reuse another project.
  const readyData =
    failure === null && !skipped && lastComplete.current?.key === queryKey ? lastComplete.current.data : null;
  const readyState = useMemo(
    (): QueryState<FunctionReturnType<Query>[]> =>
      readyData === null ? LOADING : { status: "ready", data: readyData },
    [readyData],
  );
  if (failure !== null) return describeError(failure);
  return readyState;
}

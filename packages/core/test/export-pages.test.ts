import { expect, test } from "bun:test";
import { type ExportPageLoader, loadExport } from "../src/export-pages.ts";

type RequestArgs = Parameters<ExportPageLoader>[0];

function client(query: (args: Record<string, any>) => Promise<any>): ExportPageLoader {
  return async (args) => query(args);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function trackUnhandledRejections(run: () => Promise<void>): Promise<unknown[]> {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);
  try {
    await run();
    await Bun.sleep(20);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
  return unhandled;
}

test("export assembles every message page, deduplicates selected threads and omits deleted ones", async () => {
  const requests: RequestArgs[] = [];
  const service = client(async args => {
    requests.push(args as RequestArgs);
    if (args.threadIndex === 1) return { projectName: "Pilot", thread: null, page: [], isDone: true, continueCursor: "" };
    return { projectName: "Pilot", thread: { _id: "a" },
      page: [{ _id: args.paginationOpts.cursor === null ? "first" : "last", body: "Text" }],
      isDone: args.paginationOpts.cursor !== null, continueCursor: "next" };
  });
  const data = await loadExport(service, "project", ["a", "a", "deleted"], () => false);
  expect(data.projectName).toBe("Pilot");
  expect(data.threads).toHaveLength(1);
  expect(data.threads[0]?._id).toBe("a");
  expect(data.threads[0]?.messages.map(message => String(message._id))).toEqual(["first", "last"]);
  expect(requests).toHaveLength(3);
  expect(requests.every(args => args.paginationOpts.numItems === 40)).toBe(true);
  expect(requests.every(args => JSON.stringify(args.threadIds) === JSON.stringify(["a", "deleted"]))).toBe(true);
  expect(requests.filter(args => args.threadIndex === 0).map(args => args.paginationOpts.cursor)).toEqual([null, "next"]);
  expect(requests.filter(args => args.threadIndex === 1).map(args => args.paginationOpts.cursor)).toEqual([null]);
});

test("a failure on a later export page rejects the collection instead of returning partial history", async () => {
  const service = client(async args => {
    if (args.paginationOpts.cursor !== null) throw new Error("network failed");
    return { projectName: "Pilot", thread: { _id: "a" }, page: [{ body: "First" }], isDone: false, continueCursor: "next" };
  });
  await expect(loadExport(service, "project", ["a"], () => false)).rejects.toThrow("network failed");
});

test("a thread deleted between export pages is omitted entirely", async () => {
  const service = client(async args => ({ projectName: "Pilot", thread: args.paginationOpts.cursor === null ? { _id: "a" } : null,
    page: [{ body: "First" }], isDone: args.paginationOpts.cursor !== null, continueCursor: "next" }));
  expect((await loadExport(service, "project", ["a"], () => false)).threads).toEqual([]);
});

test("a repeated export cursor fails and closing the dialog cancels further requests", async () => {
  const service = client(async () => ({ projectName: "Pilot", thread: { _id: "a" }, page: [], isDone: false, continueCursor: "same" }));
  await expect(loadExport(service, "project", ["a"], () => false)).rejects.toThrow("did not advance");
  await expect(loadExport(service, "project", ["a"], () => true)).rejects.toThrow("cancelled");
});

test("keeps selected thread order when answers arrive out of order and pages each thread sequentially", async () => {
  const ids = ["t0", "t1", "t2", "t3", "t4", "t5"];
  const delays: Record<string, number> = { t0: 45, t1: 15, t2: 35, t3: 5, t4: 25, t5: 10 };
  const activeForThread = new Set<number>();
  const cursorsByThread = new Map<number, (string | null)[]>();
  const requests: RequestArgs[] = [];

  const service = client(async (args) => {
    requests.push(args as RequestArgs);
    const index: number = args.threadIndex;
    const id: string = args.threadIds[index];
    const cursor: string | null = args.paginationOpts.cursor;
    expect(activeForThread.has(index)).toBe(false);
    activeForThread.add(index);
    const seen = cursorsByThread.get(index) ?? [];
    seen.push(cursor);
    cursorsByThread.set(index, seen);
    try {
      await Bun.sleep(delays[id]!);
      if (id === "t1") {
        const pageNum = cursor === null ? 1 : 2;
        return {
          projectName: "Pilot",
          thread: { _id: id },
          page: [{ _id: `${id}-m${pageNum}`, body: `Page ${pageNum}` }],
          isDone: pageNum === 2,
          continueCursor: pageNum === 1 ? "p2" : "",
        };
      }
      if (id === "t4") {
        const pageNum = cursor === null ? 1 : cursor === "p2" ? 2 : 3;
        return {
          projectName: "Pilot",
          thread: { _id: id },
          page: [{ _id: `${id}-m${pageNum}`, body: `Page ${pageNum}` }],
          isDone: pageNum === 3,
          continueCursor: pageNum === 1 ? "p2" : pageNum === 2 ? "p3" : "",
        };
      }
      return {
        projectName: "Pilot",
        thread: { _id: id },
        page: [{ _id: `${id}-m1`, body: "Only" }],
        isDone: true,
        continueCursor: "",
      };
    } finally {
      activeForThread.delete(index);
    }
  });

  const data = await loadExport(service, "project", ids, () => false);
  expect(data.projectName).toBe("Pilot");
  expect(data.threads.map((thread) => thread._id)).toEqual(ids);
  expect(data.threads[1]?.messages.map((message) => message._id)).toEqual(["t1-m1", "t1-m2"]);
  expect(data.threads[4]?.messages.map((message) => message._id)).toEqual(["t4-m1", "t4-m2", "t4-m3"]);
  expect(cursorsByThread.get(1)).toEqual([null, "p2"]);
  expect(cursorsByThread.get(4)).toEqual([null, "p2", "p3"]);
  expect(requests.every((args) => JSON.stringify(args.threadIds) === JSON.stringify(ids))).toBe(true);
});

test("loads four threads concurrently and never opens more than four requests at once", async () => {
  const ids = Array.from({ length: 10 }, (_, i) => `t${i}`);
  let open = 0;
  let peak = 0;
  const pending: { args: RequestArgs; gate: ReturnType<typeof deferred<any>> }[] = [];

  const service = client((args) => {
    open++;
    peak = Math.max(peak, open);
    const gate = deferred<any>();
    pending.push({ args: args as RequestArgs, gate });
    return gate.promise.finally(() => {
      open--;
    });
  });

  const exportPromise = loadExport(service, "project", ids, () => false);
  await Bun.sleep(0);
  expect(open).toBe(4);
  expect(peak).toBe(4);

  while (pending.length > 0) {
    // Resolve in reverse order to exercise out-of-order completion alongside the concurrency cap.
    const next = pending.pop()!;
    const id = next.args.threadIds[next.args.threadIndex]!;
    next.gate.resolve({
      projectName: "Pilot",
      thread: { _id: id },
      page: [{ _id: `${id}-m1`, body: "Text" }],
      isDone: true,
      continueCursor: "",
    });
    await Bun.sleep(0);
    expect(open).toBeLessThanOrEqual(4);
  }

  const data = await exportPromise;
  expect(peak).toBe(4);
  expect(data.threads.map((thread) => thread._id)).toEqual(ids);
});

test("first failure starts no more requests, surfaces the same error, and leaves no unhandled rejection", async () => {
  const ids = Array.from({ length: 8 }, (_, i) => `t${i}`);
  const pending: { args: RequestArgs; gate: ReturnType<typeof deferred<any>> }[] = [];

  const service = client((args) => {
    const gate = deferred<any>();
    pending.push({ args: args as RequestArgs, gate });
    return gate.promise;
  });

  const unhandled = await trackUnhandledRejections(async () => {
    const exportPromise = loadExport(service, "project", ids, () => false);
    await Bun.sleep(0);
    expect(pending).toHaveLength(4);

    // Fail one in-flight thread first; export rejects immediately with that error.
    pending[1]!.gate.reject(new Error("network failed"));
    await expect(exportPromise).rejects.toThrow("network failed");

    // Settling the remaining in-flight requests (including another rejection and a non-final page)
    // must neither start new requests nor trigger unhandled rejections.
    pending[0]!.gate.resolve({
      projectName: "Pilot",
      thread: { _id: "t0" },
      page: [{ _id: "m1", body: "Page 1" }],
      isDone: false,
      continueCursor: "next",
    });
    pending[2]!.gate.reject(new Error("secondary failure"));
    pending[3]!.gate.resolve({
      projectName: "Pilot",
      thread: { _id: "t3" },
      page: [{ _id: "m1", body: "Only" }],
      isDone: true,
      continueCursor: "",
    });
  });

  expect(pending).toHaveLength(4);
  expect(unhandled).toEqual([]);
});

test("cancelling mid-export starts no more requests and leaves no unhandled rejection", async () => {
  const ids = Array.from({ length: 8 }, (_, i) => `t${i}`);
  let isCancelled = false;
  const pending: { args: RequestArgs; gate: ReturnType<typeof deferred<any>> }[] = [];

  const service = client((args) => {
    const gate = deferred<any>();
    pending.push({ args: args as RequestArgs, gate });
    return gate.promise;
  });

  const unhandled = await trackUnhandledRejections(async () => {
    const exportPromise = loadExport(service, "project", ids, () => isCancelled);
    await Bun.sleep(0);
    expect(pending).toHaveLength(4);

    isCancelled = true;
    pending[0]!.gate.resolve({
      projectName: "Pilot",
      thread: { _id: "t0" },
      page: [{ _id: "m1", body: "Page 1" }],
      isDone: false,
      continueCursor: "next",
    });
    await expect(exportPromise).rejects.toThrow("Export cancelled");

    pending[1]!.gate.reject(new Error("late failure after cancel"));
    pending[2]!.gate.resolve({
      projectName: "Pilot",
      thread: { _id: "t2" },
      page: [],
      isDone: true,
      continueCursor: "",
    });
    pending[3]!.gate.resolve({
      projectName: "Pilot",
      thread: { _id: "t3" },
      page: [],
      isDone: true,
      continueCursor: "",
    });
  });

  expect(pending).toHaveLength(4);
  expect(unhandled).toEqual([]);
});

test("omits threads deleted immediately or between pages while preserving surrounding order", async () => {
  const ids = ["t0", "deleted-p1", "t2", "deleted-p2", "t4"];
  const delays: Record<string, number> = { t0: 30, "deleted-p1": 5, t2: 20, "deleted-p2": 10, t4: 1 };

  const service = client(async (args) => {
    const id: string = args.threadIds[args.threadIndex];
    const cursor: string | null = args.paginationOpts.cursor;
    await Bun.sleep(delays[id]!);
    if (id === "deleted-p1") {
      return { projectName: "Pilot", thread: null, page: [], isDone: true, continueCursor: "" };
    }
    if (id === "deleted-p2") {
      return {
        projectName: "Pilot",
        thread: cursor === null ? { _id: id } : null,
        page: cursor === null ? [{ _id: "partial", body: "Should be dropped" }] : [],
        isDone: cursor !== null,
        continueCursor: "next",
      };
    }
    return {
      projectName: "Pilot",
      thread: { _id: id },
      page: [{ _id: `${id}-m1`, body: id }],
      isDone: true,
      continueCursor: "",
    };
  });

  const data = await loadExport(service, "project", ids, () => false);
  expect(data.threads.map((thread) => thread._id)).toEqual(["t0", "t2", "t4"]);
});

test("preserves the full threadIds list so 201 threads is still refused", async () => {
  const ids = Array.from({ length: 201 }, (_, i) => `t${i}`);
  const requests: RequestArgs[] = [];

  const service = client(async (args) => {
    requests.push(args as RequestArgs);
    if (args.threadIds.length > 200) throw new Error("Export up to 200 threads at a time.");
    return { projectName: "Pilot", thread: { _id: args.threadIds[args.threadIndex] }, page: [], isDone: true, continueCursor: "" };
  });

  const unhandled = await trackUnhandledRejections(async () => {
    await expect(loadExport(service, "project", ids, () => false)).rejects.toThrow("Export up to 200 threads at a time.");
  });

  expect(requests.length).toBeLessThanOrEqual(4);
  expect(requests.every((args) => args.threadIds.length === 201)).toBe(true);
  expect(unhandled).toEqual([]);
});

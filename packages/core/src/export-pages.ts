import type { ExportData, ExportedThread, ExportPage, PageRequest } from "./protocol.ts";

/** Four concurrent threads keeps exports fast without filling HTTP/1.1's six-connection-per-origin budget. */
const EXPORT_CONCURRENCY = 4;

/** Requests one page of one selected thread's export. */
export type ExportPageLoader = (request: {
  projectId: string;
  threadIds: string[];
  threadIndex: number;
  paginationOpts: PageRequest;
}) => Promise<ExportPage>;

/** Never return/download a partial collection when one of its pages fails. */
export async function loadExport(
  loadPage: ExportPageLoader,
  projectId: string,
  threadIds: string[],
  cancelled: () => boolean,
): Promise<ExportData> {
  const ids = [...new Set(threadIds)];
  const entries: (ExportedThread | null)[] = Array.from({ length: ids.length }, () => null);
  let projectName = "";
  let nextIndex = 0;
  let stopped = false;

  async function worker(): Promise<void> {
    try {
      while (!stopped) {
        const threadIndex = nextIndex++;
        if (threadIndex >= ids.length) return;
        let cursor: string | null = null;
        let entry: ExportedThread | null = null;
        while (!stopped) {
          if (cancelled()) throw new Error("Export cancelled");
          const result: ExportPage = await loadPage({
            projectId,
            threadIds: ids,
            threadIndex,
            paginationOpts: { numItems: 40, cursor },
          });
          if (stopped) return;
          if (cancelled()) throw new Error("Export cancelled");
          projectName = result.projectName;
          // A deleted/inaccessible thread is omitted in full, including earlier pages.
          if (result.thread === null) {
            entry = null;
            break;
          }
          entry ??= { ...result.thread, messages: [] };
          entry.messages.push(...result.page);
          if (result.isDone) break;
          if (result.continueCursor === cursor) throw new Error("Export pagination did not advance.");
          cursor = result.continueCursor;
        }
        if (!stopped) entries[threadIndex] = entry;
      }
    } catch (error) {
      stopped = true;
      throw error;
    }
  }

  await Promise.all(Array.from({ length: Math.min(EXPORT_CONCURRENCY, ids.length) }, () => worker()));
  return {
    projectName,
    threads: entries.filter((entry): entry is ExportedThread => entry !== null),
  };
}

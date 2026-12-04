// How SQL stores run Critiqs's operations in transactions, the same for SQLite
// and Postgres: work an operation starts joins its transaction, the operation
// must await it, and a store kept after its transaction ended refuses calls.

export const ENDED = "This Critiqs store's transaction has ended.";

/** An open transaction, as work started inside it sees it. */
export interface OpenTransaction {
  open: boolean;
  /** Work started inside the operation that joined its transaction. */
  joined: { settled: boolean; failed: boolean }[];
}

/** Runs `work` inside `current`'s transaction, recording whether it finished and how. */
export function join<T>(current: OpenTransaction, work: () => Promise<T>): Promise<T> {
  const joined = { settled: false, failed: false };
  current.joined.push(joined);
  return work().then(
    (result) => {
      joined.settled = true;
      return result;
    },
    (error: unknown) => {
      joined.settled = true;
      joined.failed = true;
      throw error;
    },
  );
}

/**
 * Runs an operation that owns `transaction`, then closes it: its joined work
 * must have finished, and succeeded, or the operation fails so its caller
 * rolls back. The transaction is closed either way, before the caller commits.
 */
export async function finish<T>(transaction: OpenTransaction, operation: () => Promise<T>): Promise<T> {
  try {
    const result = await operation();
    if (transaction.joined.some((joined) => !joined.settled)) {
      throw new Error("A Critiqs operation finished before work it started in its transaction.");
    }
    if (transaction.joined.some((joined) => joined.failed)) {
      throw new Error("Work joined to this Critiqs transaction failed.");
    }
    return result;
  } finally {
    transaction.open = false;
  }
}

/** An object of functions (nested any depth) whose every call fails once `isOpen` turns false. */
export function guard<T extends object>(target: T, isOpen: () => boolean): T {
  return Object.fromEntries(
    Object.entries(target).map(([key, value]) => [
      key,
      typeof value === "function"
        ? (...args: unknown[]) => {
            if (!isOpen()) throw new Error(ENDED);
            return value(...args);
          }
        : guard(value as object, isOpen),
    ]),
  ) as T;
}

import type { ReviewDirectory } from "./directory.ts";

// Where a shared build's files come from: the backend that holds them, and
// nowhere else. The proxy asks the backend which file a request is on every
// request (so a deleted or expired build stops at once), then reads the
// file's bytes, by their SHA-256, from a cache or from the backend. Nothing
// here can open a connection to any other address: there is no egress.

export interface BuildFile {
  status: 200 | 404;
  contentType: string;
  sha256: string;
  body: Uint8Array<ArrayBuffer>;
}

export interface BuildSource {
  /** The file a frame host's path stands for now, or null when the host serves nothing or no file matches. */
  file(label: string, path: string, signal?: AbortSignal): Promise<BuildFile | null>;
}

interface PendingBlob {
  promise: Promise<Uint8Array<ArrayBuffer> | null>;
  waiters: number;
  cancel: () => void;
}

const DEFAULT_READ_TIMEOUT_MS = 30_000;

/**
 * A build source over the backend's directory, keeping up to `maxBytes` of
 * file bodies by SHA-256. A body is reused only after the backend has said,
 * for this request, that this host's build holds a file with that SHA-256.
 */
export function buildSource(
  directory: Pick<ReviewDirectory, "buildFile" | "buildBlob">,
  options: { maxBytes?: number; readTimeoutMs?: number } = {},
): BuildSource {
  const maxBytes = options.maxBytes ?? 64 * 1024 * 1024;
  const readTimeoutMs = options.readTimeoutMs ?? DEFAULT_READ_TIMEOUT_MS;
  const bodies = new Map<string, Uint8Array<ArrayBuffer>>();
  const inFlight = new Map<string, PendingBlob>();
  let held = 0;
  const keep = (sha256: string, body: Uint8Array<ArrayBuffer>) => {
    if (body.byteLength > maxBytes) return;
    const previous = bodies.get(sha256);
    if (previous !== undefined) {
      bodies.delete(sha256);
      held -= previous.byteLength;
    }
    bodies.set(sha256, body);
    held += body.byteLength;
    for (const [key, value] of bodies) {
      if (held <= maxBytes) break;
      bodies.delete(key);
      held -= value.byteLength;
    }
  };
  const startBlobRead = (key: string, label: string, sha256: string): PendingBlob => {
    const controller = new AbortController();
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let rejectPending: ((error: unknown) => void) | undefined;
    let entry: PendingBlob | undefined;
    const promise = new Promise<Uint8Array<ArrayBuffer> | null>((resolve, reject) => {
      rejectPending = reject;
      const finish = (outcome: () => void) => {
        if (done) return;
        done = true;
        if (timer !== undefined) clearTimeout(timer);
        if (entry !== undefined && inFlight.get(key) === entry) inFlight.delete(key);
        outcome();
      };
      timer = setTimeout(() => {
        const error = new Error("The shared build read took too long.");
        controller.abort(error);
        finish(() => reject(error));
      }, readTimeoutMs);
      let raw: Promise<Uint8Array<ArrayBuffer> | null>;
      try {
        raw = directory.buildBlob(label, sha256, controller.signal);
      } catch (error) {
        finish(() => reject(error));
        return;
      }
      raw.then(
        (value) => finish(() => resolve(value)),
        (error) => finish(() => reject(error)),
      );
    });
    entry = {
      promise,
      waiters: 0,
      cancel() {
        if (done) return;
        done = true;
        if (timer !== undefined) clearTimeout(timer);
        if (inFlight.get(key) === entry) inFlight.delete(key);
        const error = new Error("The shared build read was cancelled.");
        controller.abort(error);
        rejectPending?.(error);
      },
    };
    // Prevent unhandled rejections if every waiter aborts before the read settles.
    promise.catch(() => undefined);
    if (!done) inFlight.set(key, entry);
    return entry;
  };
  const readBlob = (label: string, sha256: string, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer> | null> => {
    if (signal?.aborted) return Promise.reject(signal.reason);
    const key = `${label}\0${sha256}`;
    const entry = inFlight.get(key) ?? startBlobRead(key, label, sha256);
    entry.waiters++;
    let settled = false;
    return new Promise<Uint8Array<ArrayBuffer> | null>((resolve, reject) => {
      const release = () => {
        if (settled) return false;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        entry.waiters--;
        if (entry.waiters === 0) entry.cancel();
        return true;
      };
      const onAbort = () => {
        if (release()) reject(signal?.reason);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      entry.promise.then(
        (value) => {
          if (release()) resolve(value);
        },
        (error) => {
          if (release()) reject(error);
        },
      );
    });
  };
  return {
    async file(label, path, signal) {
      const answer = await directory.buildFile(label, path, signal);
      if (answer === null) return null;
      let body = bodies.get(answer.sha256) ?? null;
      if (body !== null) {
        // Most recently used last.
        bodies.delete(answer.sha256);
        bodies.set(answer.sha256, body);
      } else {
        body = await readBlob(label, answer.sha256, signal);
        if (body === null || body.byteLength !== answer.size) return null;
        keep(answer.sha256, body);
      }
      return { status: answer.status, contentType: answer.contentType, sha256: answer.sha256, body };
    },
  };
}

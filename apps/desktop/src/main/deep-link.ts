import { PROJECT_ID_PATTERN } from "@critiqs/core";
import type { DeepLinkTarget } from "../shared/types.ts";

const THREAD_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

function sanitizePreviewUrl(raw: string | null): string | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username !== "" || parsed.password !== "") return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function sanitizeProjectId(raw: string | null): string | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  return PROJECT_ID_PATTERN.test(trimmed) ? trimmed : null;
}

function sanitizeThreadId(raw: string | null): string | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  return THREAD_ID_PATTERN.test(trimmed) ? trimmed : null;
}

/** Parses and validates a `critiqs://open` deep link, returning null for rejected or empty targets. */
export function parseDeepLink(rawUrl: string): DeepLinkTarget | null {
  const trimmed = rawUrl.trim();
  if (trimmed === "") return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol.toLowerCase() !== "critiqs:") return null;

  const host = parsed.hostname.toLowerCase();
  const isHostOpen = host === "open" && (parsed.pathname === "" || parsed.pathname === "/");
  const isPathOpen = host === "" && parsed.pathname === "/open";
  if (!isHostOpen && !isPathOpen) return null;

  const url = sanitizePreviewUrl(parsed.searchParams.get("url"));
  const projectId = sanitizeProjectId(parsed.searchParams.get("projectId"));
  if (url === null && projectId === null) return null;

  const threadId = sanitizeThreadId(parsed.searchParams.get("threadId"));
  return { url, projectId, threadId };
}

/** Finds the first valid `critiqs://open` deep link in a process argv list. */
export function extractDeepLinkFromArgv(argv: readonly string[]): DeepLinkTarget | null {
  for (const arg of argv) {
    const target = parseDeepLink(arg);
    if (target !== null) return target;
  }
  return null;
}

/** Buffers incoming deep links until a renderer listener subscribes, then delivers them live. */
export class DeepLinkQueue {
  private pending: DeepLinkTarget[] = [];
  private listeners = new Set<(target: DeepLinkTarget) => void>();

  push(rawUrl: string): DeepLinkTarget | null {
    const target = parseDeepLink(rawUrl);
    if (target === null) return null;
    if (this.listeners.size === 0) {
      this.pending.push(target);
      return target;
    }
    for (const listener of this.listeners) {
      listener(target);
    }
    return target;
  }

  consumePending(): DeepLinkTarget[] {
    if (this.pending.length === 0) return [];
    const drained = this.pending;
    this.pending = [];
    return drained;
  }

  onTarget(listener: (target: DeepLinkTarget) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

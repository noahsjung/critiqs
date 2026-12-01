// What the extension's parts share: the backend it uses, and the one message
// the content script sends the worker outside the overlay protocol.

declare const CRITIQS_BACKEND: string | undefined;

/** Critiqs Cloud, unless a build names another Convex deployment (`CRITIQS_BACKEND=… bun run build`). */
export const BACKEND_URL: string = typeof CRITIQS_BACKEND === "string" && CRITIQS_BACKEND !== "" ? CRITIQS_BACKEND : "https://brazen-snail-591.convex.cloud";

/** The content script found Critiqs installed on the page, so the extension stays out of the way. */
export const BUILT_IN = { type: "critiqs:built-in" } as const;

export function isBuiltIn(value: unknown): boolean {
  return typeof value === "object" && value !== null && (value as { type?: unknown }).type === BUILT_IN.type;
}

/**
 * Exactly what Critiqs's website sends to ask whether this browser has the
 * extension (apps/web/src/extension.ts), `{ type: "critiqs:presence" }` with
 * nothing more: the only message the extension takes from a website.
 */
export function isPresenceQuestion(message: unknown): boolean {
  return (
    typeof message === "object" &&
    message !== null &&
    !Array.isArray(message) &&
    Object.keys(message).length === 1 &&
    (message as { type?: unknown }).type === "critiqs:presence"
  );
}

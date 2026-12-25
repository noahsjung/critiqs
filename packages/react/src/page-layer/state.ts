import type { Located, PageContext, ViewState } from "@critiqs/core";

/** Exact own-property equality for two view-state maps, including a `__proto__` key. */
function sameViewStateExact(a: ViewState, b: ViewState): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.hasOwn(b, key) || !Object.is(a[key], b[key])) return false;
  }
  return true;
}

/** Whether two page contexts report the same screen, persona, and exact view state. */
export function samePageContext(a: PageContext, b: PageContext): boolean {
  return a === b || (a.screen === b.screen && a.persona === b.persona && sameViewStateExact(a.viewState, b.viewState));
}

function sameLocated(a: Located | null, b: Located | null): boolean {
  if (a === b) return true;
  if (a === null || b === null || a.status !== b.status) return false;
  switch (a.status) {
    case "found": {
      const bFound = b as Extract<Located, { status: "found" }>;
      return (
        a.occurrences.length === bFound.occurrences.length &&
        a.occurrences.every(
          (occurrence, index) =>
            occurrence.ref === bFound.occurrences[index]!.ref &&
            occurrence.recordKey === bFound.occurrences[index]!.recordKey,
        )
      );
    }
    case "ambiguous":
      return a.candidates === (b as Extract<Located, { status: "ambiguous" }>).candidates;
    case "not-found":
    case "wrong-record":
      return true;
  }
}

/** Whether two located-thread records have identical keys, statuses, refs, and record keys. */
export function sameLocatedRecord(a: Record<string, Located | null>, b: Record<string, Located | null>): boolean {
  if (a === b) return true;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.hasOwn(b, key) || !sameLocated(a[key] ?? null, b[key] ?? null)) return false;
  }
  return true;
}

/** Whether two trigger-availability maps carry the same thread keys and flags. */
export function sameTriggersRecord(
  a: Record<string, boolean> | undefined,
  b: Record<string, boolean> | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.hasOwn(b, key) || a[key] !== b[key]) return false;
  }
  return true;
}

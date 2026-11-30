/**
 * A new comment someone was writing when Critiqs lost their sign-in, kept
 * outside the interface for when the same reviewer signs in again, as the
 * browser extension does: after a sign-in ends it draws its sign-in card
 * instead of the interface, then the interface anew. Installed, there is no
 * keeper, and a sign-out clears the comment as it always has.
 *
 * It holds one comment, for one reviewer in one project. Taking it hands it
 * over once, and only to that reviewer in that project; anyone else's take
 * drops it, so a different reviewer signing in never sees it.
 */
export interface KeptDrafts {
  /** Keeps the comment `owner` was writing, in place of any kept before. */
  keep(owner: string, draft: unknown): void;
  /** The comment kept for `owner`, once; null for anyone else, whose take drops it. */
  take(owner: string): unknown;
  /** Drops whatever is kept, as when the person signs out on purpose. */
  drop(): void;
}

/** Whose a kept comment is: the reviewer, in the project it was written in. */
export const draftOwner = (reviewerId: string, projectId: string | null) => `${reviewerId}\n${projectId ?? ""}`;

export function keptDrafts(): KeptDrafts {
  let kept: { owner: string; draft: unknown } | null = null;
  return {
    keep: (owner, draft) => {
      kept = { owner, draft };
    },
    take: (owner) => {
      const held = kept;
      kept = null;
      return held !== null && held.owner === owner ? held.draft : null;
    },
    drop: () => {
      kept = null;
    },
  };
}

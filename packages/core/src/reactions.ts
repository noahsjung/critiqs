import type { ReactionCount, ReactionRow } from "./protocol.ts";

/**
 * Groups reaction rows by message ID in a single linear pass, preserving
 * first-seen emoji ordering, counts, and whether the current reviewer reacted.
 */
export function aggregateReactionsByMessage(rows: readonly ReactionRow[]): Map<string, ReactionCount[]> {
  const byMessage = new Map<string, Map<string, ReactionCount>>();
  for (const row of rows) {
    let byEmoji = byMessage.get(row.messageId);
    if (byEmoji === undefined) {
      byEmoji = new Map();
      byMessage.set(row.messageId, byEmoji);
    }
    let entry = byEmoji.get(row.emoji);
    if (entry === undefined) {
      entry = { emoji: row.emoji, count: 0, mine: false };
      byEmoji.set(row.emoji, entry);
    }
    entry.count++;
    entry.mine ||= row.mine;
  }
  const result = new Map<string, ReactionCount[]>();
  for (const [messageId, byEmoji] of byMessage) {
    result.set(messageId, [...byEmoji.values()]);
  }
  return result;
}

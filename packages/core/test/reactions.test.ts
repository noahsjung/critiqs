import { expect, test } from "bun:test";
import { aggregateReactionsByMessage } from "../src/reactions.ts";

test("groups reaction rows by message preserving first-seen emoji order, counts, and mine flags", () => {
  const grouped = aggregateReactionsByMessage([
    { messageId: "m1", emoji: "🎉", mine: false },
    { messageId: "m2", emoji: "👍", mine: true },
    { messageId: "m1", emoji: "👍", mine: false },
    { messageId: "m1", emoji: "🎉", mine: true },
    { messageId: "m1", emoji: "🎉", mine: false },
    { messageId: "m2", emoji: "❤️", mine: false },
    { messageId: "m2", emoji: "👍", mine: false },
  ]);

  expect(grouped.get("m1")).toEqual([
    { emoji: "🎉", count: 3, mine: true },
    { emoji: "👍", count: 1, mine: false },
  ]);
  expect(grouped.get("m2")).toEqual([
    { emoji: "👍", count: 2, mine: true },
    { emoji: "❤️", count: 1, mine: false },
  ]);
  expect(grouped.get("m3")).toBeUndefined();
});

test("returns an empty map for empty reaction lists", () => {
  expect(aggregateReactionsByMessage([]).size).toBe(0);
});

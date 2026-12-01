import { expect, test } from "bun:test";
import { THUMBNAIL_RULES, thumbnailStale } from "../src/index.ts";

test("a project wants a new thumbnail when it has none or its thumbnail is a day old", () => {
  const now = Date.UTC(2026, 10, 29, 12);
  expect(thumbnailStale(null, now)).toBe(true);
  expect(thumbnailStale({ capturedAt: now - 60_000 }, now)).toBe(false);
  expect(thumbnailStale({ capturedAt: now - THUMBNAIL_RULES.staleMs + 1 }, now)).toBe(false);
  expect(thumbnailStale({ capturedAt: now - THUMBNAIL_RULES.staleMs }, now)).toBe(true);
});

test("a custom thumbnail is never stale, however old; one from a backend that names no source is automatic", () => {
  const now = Date.UTC(2026, 10, 29, 12);
  expect(thumbnailStale({ capturedAt: now - 365 * THUMBNAIL_RULES.staleMs, source: "custom" }, now)).toBe(false);
  expect(thumbnailStale({ capturedAt: now - THUMBNAIL_RULES.staleMs, source: "auto" }, now)).toBe(true);
  expect(thumbnailStale({ capturedAt: now - THUMBNAIL_RULES.staleMs }, now)).toBe(true);
});

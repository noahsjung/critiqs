// The landing page's "How it works" steps hold commands in <pre> blocks that scroll sideways. A grid track
// written as a bare `1fr` can't shrink below its widest unbreakable line, so on a phone it widened the whole
// page to 694 px on a 390 px screen and pushed the header's menu button off it.
import { expect, test } from "bun:test";
import { join } from "node:path";

const css = await Bun.file(join(import.meta.dir, "../site/styles.css")).text();

test("every layout of the How it works steps lets its columns shrink, so its commands scroll instead of widening the page", () => {
  const columns = [...css.matchAll(/(?:^|[\s,}])\.steps\s*\{([^}]*)\}/g)]
    .map((rule) => /grid-template-columns:\s*([^;]+)/.exec(rule[1]!)?.[1]?.trim())
    .filter((value) => value !== undefined);

  // The desktop layout and the phone one.
  expect(columns.length).toBeGreaterThanOrEqual(2);
  expect(columns.filter((value) => /fr\b/.test(value.replace(/minmax\(0,\s*1fr\)/g, "")))).toEqual([]);
});

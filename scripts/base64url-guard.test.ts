import { expect, test } from "bun:test";
import { Glob } from "bun";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const OWNER = "packages/core/src/base64url.ts";
const SKIP_SEGMENT = /(?:^|\/)(?:node_modules|dist|build|_generated|release|\.venv|venv|\.local)(?:\/|$)/;
const HAND_ROLLED_BASE64URL =
  /\.replace\(\/\\\+\/g,\s*["']-["']\)|\.replace\(\/-\/g,\s*["']\+["']\)/;

/** Scans production source text for hand-rolled base64url encoding or decoding outside `packages/core/src/base64url.ts`. */
export function findHandRolledBase64Url(file: string, source: string): string[] {
  if (file === OWNER) return [];
  const failures: string[] = [];
  const lines = source.split("\n");
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]!;
    if (HAND_ROLLED_BASE64URL.test(line)) {
      failures.push(
        `${file}:${idx + 1}: hand-rolled base64url conversion. Use encodeBase64Url, decodeBase64Url, or decodeBase64UrlText from "@critiqs/core" (${OWNER}) instead.`,
      );
    }
  }
  return failures;
}

test("production code uses @critiqs/core base64url helpers instead of hand-rolling btoa/atob replacements", async () => {
  const failures: string[] = [];
  for (const pattern of [
    "packages/*/src/**/*.{ts,tsx}",
    "packages/backend/convex/**/*.ts",
    "apps/*/src/**/*.{ts,tsx}",
  ]) {
    for await (const rel of new Glob(pattern).scan({ cwd: ROOT })) {
      if (SKIP_SEGMENT.test(rel) || rel.endsWith(".d.ts")) continue;
      const source = await Bun.file(join(ROOT, rel)).text();
      failures.push(...findHandRolledBase64Url(rel, source));
    }
  }
  expect(failures).toEqual([]);
});

test("catches hand-rolled base64url encoding and decoding outside the shared helper", () => {
  expect(
    findHandRolledBase64Url(
      "packages/server/src/example.ts",
      'const s = btoa("x").replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");\n',
    ),
  ).toEqual([expect.stringContaining('Use encodeBase64Url, decodeBase64Url, or decodeBase64UrlText from "@critiqs/core"')]);
  expect(
    findHandRolledBase64Url("packages/react/src/example.ts", 'const raw = atob(v.replace(/-/g, "+").replace(/_/g, "/"));\n'),
  ).toEqual([expect.stringContaining('Use encodeBase64Url, decodeBase64Url, or decodeBase64UrlText from "@critiqs/core"')]);
  expect(
    findHandRolledBase64Url(OWNER, 'return btoa(binary).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");\n'),
  ).toEqual([]);
});

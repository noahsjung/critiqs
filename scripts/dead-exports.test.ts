import { expect, test } from "bun:test";
import { Glob } from "bun";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const SKIP_SEGMENT = /(?:^|\/)(?:node_modules|dist|build|_generated|release|\.venv|venv|\.local|\.next|\.convex|coverage)(?:\/|$)/;
const PUBLIC_ENTRYPOINT =
  /(?:\/src\/(?:index|server|client|browser|element|node|bun|middleware|router|kit|next)\.[jt]sx?$|packages\/critiqs\/bin\/(?:cli|critiqs)\.mjs$)/;
const TEST_FILE = /(?:^|\/)test\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;
const EXPORT_DECL = /^export\s+(?:async\s+)?(function|const|let|class|type|interface|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/;
const COMPILE_TIME_ASSERTION = /^export\s+const\s+[A-Za-z_$][A-Za-z0-9_$]*\s*:\s*\[[^\]]+\]\s+extends\s+/;

export interface DeadExport {
  file: string;
  line: number;
  kind: string;
  name: string;
}

/**
 * Finds exported declarations in `internalFiles` that are never referenced in
 * any other file in `allFiles` and appear only once in their defining file.
 */
export function findDeadExports(internalFiles: readonly string[], allFiles: ReadonlyMap<string, string>): DeadExport[] {
  const wordFiles = new Map<string, Set<string>>();
  for (const [file, text] of allFiles) {
    const words = new Set(text.match(/[A-Za-z_$][A-Za-z0-9_$]{2,}/g) ?? []);
    for (const word of words) {
      let set = wordFiles.get(word);
      if (set === undefined) {
        set = new Set();
        wordFiles.set(word, set);
      }
      set.add(file);
    }
  }

  const dead: DeadExport[] = [];
  for (const file of internalFiles) {
    const text = allFiles.get(file);
    if (text === undefined) continue;
    const lines = text.split("\n");
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx]!;
      if (COMPILE_TIME_ASSERTION.test(line)) continue;
      const match = EXPORT_DECL.exec(line);
      if (match === null) continue;
      const kind = match[1]!;
      const name = match[2]!;
      const users = wordFiles.get(name);
      if (users !== undefined && (users.size > 1 || !users.has(file))) continue;
      const selfMatches = text.match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0;
      if (selfMatches <= 1) dead.push({ file, line: idx + 1, kind, name });
    }
  }
  return dead;
}

async function scan(patterns: readonly string[]): Promise<string[]> {
  const found = new Set<string>();
  for (const pattern of patterns) {
    for await (const rel of new Glob(pattern).scan({ cwd: ROOT })) {
      if (SKIP_SEGMENT.test(rel)) continue;
      found.add(rel);
    }
  }
  return [...found].sort();
}

test("no internal source module exports a symbol unused everywhere in the repository", async () => {
  const internalFiles = (
    await scan([
      "packages/*/src/**/*.{ts,tsx}",
      "packages/backend/convex/lib/**/*.ts",
      "packages/critiqs/bin/**/*.{js,mjs}",
      "apps/*/src/**/*.{ts,tsx}",
      "scripts/**/*.ts",
    ])
  ).filter((file) => !file.endsWith(".d.ts") && !TEST_FILE.test(file) && !PUBLIC_ENTRYPOINT.test(file));

  const repoFiles = (
    await scan([
      "packages/**/*.{ts,tsx,js,mjs,cjs,vue,svelte,astro,html,rb,py,json}",
      "apps/**/*.{ts,tsx,js,mjs,cjs,html,json}",
      "scripts/**/*.{ts,tsx,js,mjs,json}",
      "examples/**/*.{ts,tsx,js,mjs,json,html}",
      "site-src/**/*.{ts,tsx,js,mjs,json,md}",
      ".agents/**/*.{md,sh,mjs}",
    ])
  ).filter((file) => !file.endsWith("bun.lock") && file !== "scripts/dead-exports.test.ts");

  const allFiles = new Map<string, string>();
  for (const file of repoFiles) allFiles.set(file, await Bun.file(join(ROOT, file)).text());

  const failures = findDeadExports(internalFiles, allFiles).map(
    (item) =>
      `${item.file}:${item.line}: exported ${item.kind} \`${item.name}\` is never referenced anywhere in the repository. Delete it, or re-export it from a public entrypoint if it is part of the public API.`,
  );
  expect(failures).toEqual([]);
});

test("catches unused exported functions, constants, and types while keeping used symbols and compile-time assertions", () => {
  const files = new Map<string, string>([
    [
      "packages/core/src/example.ts",
      [
        "export function unusedFn() { return 1; }",
        "export const UNUSED_CONST = 42;",
        "export type UnusedType = string;",
        "export const usedLocally = 1; const x = usedLocally + 1;",
        "export function usedElsewhere() { return x; }",
        "export const typesMatch: [string, string] extends [string, string] ? true : never = true;",
      ].join("\n"),
    ],
    ["packages/core/src/consumer.ts", "import { usedElsewhere } from './example.ts'; void usedElsewhere;"],
  ]);

  expect(findDeadExports(["packages/core/src/example.ts"], files)).toEqual([
    { file: "packages/core/src/example.ts", line: 1, kind: "function", name: "unusedFn" },
    { file: "packages/core/src/example.ts", line: 2, kind: "const", name: "UNUSED_CONST" },
    { file: "packages/core/src/example.ts", line: 3, kind: "type", name: "UnusedType" },
  ]);
});

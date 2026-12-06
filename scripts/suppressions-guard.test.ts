import { expect, test } from "bun:test";
import { Glob } from "bun";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const SCAN_ROOTS = ["packages", "apps", "scripts", "examples", "site-src"];
const SKIP_SEGMENT = /(?:^|\/)(?:node_modules|dist|_generated|release|\.venv|\.local)(?:\/|$)/;
const SELF = "scripts/suppressions-guard.test.ts";

interface Comment {
  line: number;
  text: string;
}

/**
 * Extracts line and block comments from JS/TS/TSX source without matching
 * inside single-line string literals or template literals, and without letting
 * apostrophes in JSX prose (`It's`) desynchronize quote tracking across lines.
 */
export function extractComments(source: string): Comment[] {
  const comments: Comment[] = [];
  let line = 1;
  let i = 0;
  let quote: '"' | "'" | "`" | null = null;
  let templateDepth = 0;
  const braceStack: boolean[] = [];

  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];

    if (quote !== null) {
      if (ch === "\\") {
        if (next === "\n") line++;
        i += 2;
        continue;
      }
      if (ch === "\n") {
        line++;
        // Single- and double-quoted JS strings cannot span lines unescaped; reset so JSX apostrophes never leak past their line.
        if (quote !== "`") quote = null;
        i++;
        continue;
      }
      if (quote === "`" && ch === "$" && next === "{") {
        templateDepth++;
        braceStack.push(true);
        quote = null;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }

    if (ch === "/" && next === "/") {
      const start = i;
      const startLine = line;
      i += 2;
      while (i < source.length && source[i] !== "\n") i++;
      comments.push({ line: startLine, text: source.slice(start, i) });
      continue;
    }

    if (ch === "/" && next === "*") {
      const start = i;
      const startLine = line;
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") line++;
        i++;
      }
      i = Math.min(source.length, i + 2);
      comments.push({ line: startLine, text: source.slice(start, i) });
      continue;
    }

    if (ch === '"' || ch === "`" || (ch === "'" && !/\w/.test(source[i - 1] ?? ""))) {
      quote = ch;
      i++;
      continue;
    }

    if (templateDepth > 0) {
      if (ch === "{") {
        braceStack.push(false);
      } else if (ch === "}") {
        const wasTemplate = braceStack.pop();
        if (wasTemplate) {
          templateDepth--;
          quote = "`";
        }
      }
    }

    if (ch === "\n") line++;
    i++;
  }

  return comments;
}

const isTestFile = (file: string) => /(?:^|\/)test\/|\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file);

/** Checks one file's comments for phantom linter directives and unapproved TypeScript suppressions. */
export function scanSuppressions(file: string, source: string): string[] {
  const failures: string[] = [];
  const inTest = isTestFile(file);

  for (const comment of extractComments(source)) {
    const body = comment.text.startsWith("//")
      ? comment.text.slice(2)
      : comment.text.slice(2, comment.text.endsWith("*/") ? -2 : undefined);

    const lines = body.split("\n");
    for (let offset = 0; offset < lines.length; offset++) {
      const text = lines[offset]!.replace(/^\s*\*?\s*/, "").trim();
      const lineNumber = comment.line + offset;

      const phantom = /^(eslint-disable(?:-[a-z-]+)?|biome-ignore|oxlint-disable(?:-[a-z-]+)?)\b/.exec(text);
      if (phantom !== null) {
        failures.push(
          `${file}:${lineNumber}: ${phantom[1]} does nothing because this repository runs no ESLint, Biome, or Oxlint. Fix the underlying code or leave a plain comment explaining why.`,
        );
        continue;
      }

      const blindTs = /^(@ts-ignore|@ts-nocheck)\b/.exec(text);
      if (blindTs !== null) {
        failures.push(
          `${file}:${lineNumber}: ${blindTs[1]} silences TypeScript blindly. Fix the type, or in a negative type test use \`@ts-expect-error <reason>\`.`,
        );
        continue;
      }

      const expectError = /^@ts-expect-error\b(.*)$/.exec(text);
      if (expectError !== null) {
        const reason = expectError[1]!.trim();
        if (!inTest) {
          failures.push(
            `${file}:${lineNumber}: @ts-expect-error is only allowed in negative type tests (test files). Fix the type instead of suppressing it in production code.`,
          );
        } else if (reason === "") {
          failures.push(
            `${file}:${lineNumber}: @ts-expect-error in a test must state why the type error is expected on the same line.`,
          );
        }
      }
    }
  }

  return failures;
}

test("no file carries phantom linter suppressions or unapproved TypeScript suppressions", async () => {
  const failures: string[] = [];
  for (const dir of SCAN_ROOTS) {
    for await (const rel of new Glob(`${dir}/**/*.{ts,tsx,js,mjs,cjs}`).scan({ cwd: ROOT })) {
      if (SKIP_SEGMENT.test(rel) || rel === SELF) continue;
      const source = await Bun.file(join(ROOT, rel)).text();
      failures.push(...scanSuppressions(rel, source));
    }
  }
  expect(failures).toEqual([]);
});

test("catches phantom linter directives, @ts-ignore, @ts-nocheck, and unapproved @ts-expect-error", () => {
  expect(scanSuppressions("packages/react/src/a.tsx", "// eslint-disable-next-line react-hooks/exhaustive-deps\n")).toEqual([
    expect.stringContaining("packages/react/src/a.tsx:1: eslint-disable-next-line does nothing"),
  ]);
  expect(scanSuppressions("apps/web/test/a.test.tsx", "/* eslint-disable @typescript-eslint/no-explicit-any */\n")).toEqual([
    expect.stringContaining("apps/web/test/a.test.tsx:1: eslint-disable does nothing"),
  ]);
  expect(scanSuppressions("packages/core/src/a.ts", "// biome-ignore lint/suspicious/noExplicitAny\n")).toEqual([
    expect.stringContaining("packages/core/src/a.ts:1: biome-ignore does nothing"),
  ]);
  expect(scanSuppressions("packages/core/src/a.ts", "// @ts-ignore\n")).toEqual([
    expect.stringContaining("packages/core/src/a.ts:1: @ts-ignore silences TypeScript blindly"),
  ]);
  expect(scanSuppressions("packages/core/src/a.ts", "// @ts-nocheck\n")).toEqual([
    expect.stringContaining("packages/core/src/a.ts:1: @ts-nocheck silences TypeScript blindly"),
  ]);
  expect(scanSuppressions("packages/core/src/a.ts", "// @ts-expect-error broken type\n")).toEqual([
    expect.stringContaining("packages/core/src/a.ts:1: @ts-expect-error is only allowed in negative type tests"),
  ]);
  expect(scanSuppressions("packages/core/test/a.test.ts", "// @ts-expect-error\n")).toEqual([
    expect.stringContaining("packages/core/test/a.test.ts:1: @ts-expect-error in a test must state why"),
  ]);
  expect(scanSuppressions("packages/react/src/a.tsx", "const el = <p>It's fine</p>;\n// @ts-ignore\n")).toEqual([
    expect.stringContaining("packages/react/src/a.tsx:2: @ts-ignore silences TypeScript blindly"),
  ]);
});

test("allows documented @ts-expect-error in tests and ignores string literals", () => {
  expect(scanSuppressions("packages/core/test/a.test.ts", "// @ts-expect-error Refused by type.\n")).toEqual([]);
  expect(
    scanSuppressions(
      "packages/core/src/a.ts",
      'const msg = "// eslint-disable-next-line foo and // @ts-ignore";\nconst tpl = `/* @ts-nocheck */`;\n',
    ),
  ).toEqual([]);
});

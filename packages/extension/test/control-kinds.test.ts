import { expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CONTROL_KINDS } from "../src/overlay/edits.ts";

// Every kind of control Critiqs draws on a page has an answer in the guard's table (CONTROL_KINDS in
// src/overlay/edits.ts): whether a page can write into it, and so whether the guard keeps it to what the person
// entered or leaves it alone. A new kind fails here until it is measured and named there.
//
// The scan reads only what it can be sure of: a plain `type="…"` on an `<input>`, `<textarea>`, `<select>`, a
// content-editable element. Every other way a control's type can be set (a computed `type={…}`, spread props on an
// `<input>`, `.type = …`, `setAttribute("type", …)`, `createElement("input"…)`) must be on INDIRECT below, with the
// kinds it can produce, or the test fails: it fails closed.

const packages = fileURLToPath(new URL("../../", import.meta.url));
const FOLDERS = ["react/src", "extension/src"];

/** Each indirect form in the source, by file and its exact text, with the kinds it can make. */
const INDIRECT: { file: string; form: string; kinds: string[] }[] = [
  { file: "react/src/ui/Tickets.tsx", form: 'type={field.kind === "number" ? "number" : field.kind === "date" ? "date" : "text"}', kinds: ["number", "date", "text"] },
  { file: "react/src/ui/YourTrackersDialog.tsx", form: 'document.createElement("input")', kinds: ["hidden"] },
  { file: "react/src/ui/YourTrackersDialog.tsx", form: 'field.type = "hidden"', kinds: ["hidden"] },
  // The guard's own conversion of email and number fields to text fields.
  { file: "extension/src/overlay/edits.ts", form: "HTMLInputElement).type = asked", kinds: ["email", "number"] },
];

async function sources(folder: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(join(packages, folder), { withFileTypes: true, recursive: true })) {
    const path = join(entry.parentPath ?? (entry as { path?: string }).path ?? folder, entry.name);
    if (entry.isFile() && /\.(tsx?|jsx?)$/.test(entry.name) && !/\.test\./.test(entry.name)) found.push(path);
  }
  return found;
}

/**
 * Each `<input …>` tag: its text, read to its closing `>` outside braces, strings and comments, and whether it
 * takes spread props (`{...x}` as an attribute).
 */
function inputTags(source: string): { text: string; spread: boolean }[] {
  const tags: { text: string; spread: boolean }[] = [];
  for (const start of source.matchAll(/<input\b/g)) {
    let depth = 0;
    let quote: string | null = null;
    let spread = false;
    let at = start.index! + 6;
    for (; at < source.length; at++) {
      const char = source[at]!;
      if (quote !== null) {
        if (char === quote && source[at - 1] !== "\\") quote = null;
      } else if (depth > 0 && char === "/" && source[at + 1] === "/") at = source.indexOf("\n", at);
      else if (depth > 0 && char === "/" && source[at + 1] === "*") at = source.indexOf("*/", at) + 1;
      else if (char === '"' || char === "'" || char === "`") quote = char;
      else if (char === "{") {
        if (depth === 0 && /^\{\s*\.\.\./.test(source.slice(at, at + 12))) spread = true;
        depth++;
      } else if (char === "}") depth--;
      else if (char === ">" && depth === 0) break;
    }
    tags.push({ text: source.slice(start.index!, at + 1), spread });
  }
  return tags;
}

/** The text of a JSX attribute's braces, from its `{` to the matching `}`. */
function braces(text: string, open: number): string {
  let depth = 0;
  for (let at = open; at < text.length; at++) {
    if (text[at] === "{") depth++;
    if (text[at] === "}" && --depth === 0) return text.slice(open, at + 1);
  }
  return text.slice(open);
}

/** What a source file draws: the plain kinds, and every indirect form (which only INDIRECT can name). */
export function scan(source: string): { kinds: Set<string>; indirect: string[] } {
  const kinds = new Set<string>();
  const indirect: string[] = [];
  for (const { text: tag, spread } of inputTags(source)) {
    if (spread) indirect.push(tag.replace(/\s+/g, " "));
    const plain = /\btype="([^"]+)"/.exec(tag);
    const computed = /\btype=\{/.exec(tag);
    if (plain !== null) kinds.add(plain[1]!);
    else if (computed !== null) indirect.push(`type=${braces(tag, computed.index + 5)}`.replace(/\s+/g, " "));
    else kinds.add("text");
  }
  for (const form of source.matchAll(/[\w.)\]]+\.type\s*=(?!=)[^;\n]*/g)) indirect.push(form[0].trim());
  for (const form of source.matchAll(/setAttribute\(\s*["']type["'][^)]*\)/g)) indirect.push(form[0]);
  for (const form of source.matchAll(/(?:document\.)?createElement\(\s*["']input["'][^)]*\)/g)) indirect.push(form[0]);
  if (/<textarea\b/.test(source) || /createElement\(\s*["']textarea["']/.test(source)) kinds.add("textarea");
  if (/<select\b/.test(source) || /createElement\(\s*["']select["']/.test(source)) kinds.add("select");
  if (/contentEditable=|setAttribute\(\s*["']contenteditable["']/.test(source)) kinds.add("contenteditable");
  return { kinds, indirect };
}

test("every kind of control Critiqs draws is named in the guard's table, and every indirect way of setting a type is listed with what it makes", async () => {
  const found = new Map<string, Set<string>>();
  const unlisted: string[] = [];
  const seen = new Set<string>();
  for (const folder of FOLDERS) {
    for (const path of await sources(folder)) {
      const file = path.slice(packages.length);
      const { kinds, indirect } = scan(await readFile(path, "utf8"));
      const add = (kind: string) => {
        if (!found.has(kind)) found.set(kind, new Set());
        found.get(kind)!.add(file);
      };
      for (const kind of kinds) add(kind);
      for (const form of indirect) {
        const listed = INDIRECT.find((entry) => entry.file === file && entry.form === form);
        if (listed === undefined) unlisted.push(`${file}: ${form}`);
        else {
          seen.add(`${listed.file}: ${listed.form}`);
          for (const kind of listed.kinds) add(kind);
        }
      }
    }
  }
  expect(unlisted).toEqual([]);
  // Each listed form is still in the source, so the list stays the truth.
  expect(INDIRECT.map((entry) => `${entry.file}: ${entry.form}`).filter((form) => !seen.has(form))).toEqual([]);
  const named = new Set(Object.keys(CONTROL_KINDS));
  expect([...found.entries()].filter(([kind]) => !named.has(kind)).map(([kind, where]) => `${kind} (${[...where].join(", ")})`)).toEqual([]);
  // The kinds Critiqs draws today, so a change shows up here too.
  expect([...found.keys()].sort()).toEqual(["checkbox", "contenteditable", "date", "email", "file", "hidden", "number", "password", "radio", "search", "select", "text", "textarea"]);
});

test("the scan catches a new plain kind, and every indirect form, so none can slip past the list", () => {
  expect([...scan('<input type="color" />').kinds]).toEqual(["color"]);
  const indirect = (source: string) => scan(source).indirect;
  expect(indirect('<input type={big ? "range" : "text"} />')).toEqual(['type={big ? "range" : "text"}']);
  expect(indirect("<input type={kind} />")).toEqual(["type={kind}"]);
  expect(indirect('<input type={a > b ? "range" : "text"} />')).toEqual(['type={a > b ? "range" : "text"}']);
  expect(indirect('<input {...{ type: "range" }} />')).toHaveLength(1);
  expect(indirect('<input {...props} className="field" />')).toHaveLength(1);
  expect(indirect('Object.assign(document.createElement("input"), { type: "range" })')).toEqual(['document.createElement("input")']);
  expect(indirect('field.setAttribute("type", "range")')).toEqual(['setAttribute("type", "range")']);
  expect(indirect('React.createElement("input", { type: "range" })')).toEqual(['createElement("input", { type: "range" })']);
  expect(indirect('const field = document.createElement("input"); field.type = "range";')).toEqual(['field.type = "range"', 'document.createElement("input")']);
});

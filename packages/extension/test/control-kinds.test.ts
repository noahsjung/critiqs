import { expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CONTROL_KINDS } from "../src/overlay/edits.ts";

// Every kind of control Critiqs draws on a page has an answer in the guard's table (CONTROL_KINDS in
// src/overlay/edits.ts): whether a page can write into it, and so whether the guard keeps it to what the person
// entered or leaves it alone. A new kind fails here until it is measured and named there.

const packages = fileURLToPath(new URL("../../", import.meta.url));
const FOLDERS = [join(packages, "react/src"), join(packages, "extension/src")];

async function sources(folder: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true, recursive: true })) {
    const path = join(entry.parentPath ?? (entry as { path?: string }).path ?? folder, entry.name);
    if (entry.isFile() && /\.(tsx?|jsx?)$/.test(entry.name) && !/\.test\./.test(entry.name)) found.push(path);
  }
  return found;
}

/** The kinds of control a source file draws: `<input type=…>` (each string a computed type can take), `<textarea>`, `<select>`, a content-editable element, and controls made with createElement. */
export function controlKindsIn(source: string): Set<string> {
  const kinds = new Set<string>();
  for (const match of source.matchAll(/<input\b([^>]*?)\/?>/gs)) {
    const type = /\btype=(?:"([^"]+)"|\{([^}]+)\})/.exec(match[1]!);
    if (type === null) kinds.add("text");
    else if (type[1] !== undefined) kinds.add(type[1]);
    else for (const literal of type[2]!.matchAll(/"([a-z-]+)"/g)) kinds.add(literal[1]!);
  }
  if (/<textarea\b/.test(source) || /createElement\("textarea"\)/.test(source)) kinds.add("textarea");
  if (/<select\b/.test(source) || /createElement\("select"\)/.test(source)) kinds.add("select");
  if (/contentEditable=|setAttribute\("contenteditable"/.test(source)) kinds.add("contenteditable");
  for (const made of source.matchAll(/(\w+)\s*=\s*document\.createElement\("input"\)/g)) {
    const typed = new RegExp(`${made[1]}\\.type\\s*=\\s*"([a-z-]+)"`).exec(source);
    kinds.add(typed?.[1] ?? "text");
  }
  return kinds;
}

test("every kind of control Critiqs draws is named in the guard's table of what a page can write into", async () => {
  const found = new Map<string, Set<string>>();
  for (const folder of FOLDERS) {
    for (const path of await sources(folder)) {
      for (const kind of controlKindsIn(await readFile(path, "utf8"))) {
        if (!found.has(kind)) found.set(kind, new Set());
        found.get(kind)!.add(path.slice(packages.length));
      }
    }
  }
  const named = new Set(Object.keys(CONTROL_KINDS));
  const missing = [...found.entries()].filter(([kind]) => !named.has(kind)).map(([kind, where]) => `${kind} (${[...where].join(", ")})`);
  expect(missing).toEqual([]);
  // The kinds Critiqs draws today, so a change shows up here too.
  expect([...found.keys()].sort()).toEqual(["checkbox", "contenteditable", "date", "email", "file", "hidden", "number", "password", "radio", "search", "select", "text", "textarea"]);
});

test("the scan finds a kind the table doesn't name", () => {
  expect([...controlKindsIn('<input type="color" />')]).toEqual(["color"]);
  expect([...controlKindsIn('<input type={big ? "range" : "text"} />')].sort()).toEqual(["range", "text"]);
});

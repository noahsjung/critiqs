// Small file and text helpers adapters share. Adapters stay pure: they read, never write.
import { existsSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";

/** Turns an OS path into a forward-slash path. */
export const posix = (path) => path.split(sep).join("/");

/** 1-based line number of a character index. */
export function lineAt(source, index) {
  let line = 1;
  for (let i = source.indexOf("\n"); i !== -1 && i < index; i = source.indexOf("\n", i + 1)) line++;
  return line;
}

/** Start offset of the line holding `index`. */
export const lineStart = (source, index) => source.lastIndexOf("\n", index - 1) + 1;

/** Applies non-overlapping edits (`{ start, end, text }` or `[start, end, text]`) to `source`. */
export function applyEdits(source, edits) {
  let result = source;
  const normalized = edits.map((edit) => (Array.isArray(edit) ? { start: edit[0], end: edit[1], text: edit[2] } : edit));
  for (const { start, end, text } of normalized.sort((a, b) => b.start - a.start)) {
    result = result.slice(0, start) + text + result.slice(end);
  }
  return result;
}

/** The app's package.json, or null when it has none or it can't be parsed. */
export function readPackageJson(root) {
  try {
    return JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  } catch {
    return null;
  }
}

/** Whether package.json lists `name` in dependencies or devDependencies. */
export function dependsOn(root, name) {
  const manifest = readPackageJson(root);
  return manifest !== null && (name in (manifest.dependencies ?? {}) || name in (manifest.devDependencies ?? {}));
}

/** A file's text, or null when it doesn't exist or can't be read. */
export function readText(path) {
  try {
    return existsSync(path) ? readFileSync(path, "utf8") : null;
  } catch {
    return null;
  }
}

/** How settings read in instructions: the ID or the variable that holds it. */
export function describeProjectId(settings) {
  return "literal" in settings.projectId ? settings.projectId.literal : settings.projectId.env.expression;
}

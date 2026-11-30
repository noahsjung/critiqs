// Acceptance T8.1 (source test): no field that takes a credential (a key, a
// token, a password, a sign-in code) is drawn on the reviewed page outside
// the screens listed below, which the extension draws in its own pages (the
// sign-in frame or the Critiqs window) and an install draws inline. Reads
// every .tsx of the package and of the extension, finds each JSX <input> and
// <textarea>, and fails for one that looks like a credential field in any
// other component.
import { expect, test } from "bun:test";
import { join, relative } from "node:path";

/** The components whose fields may take a credential: drawn behind `secretScreens` (or in the sign-in frame). */
export const SECRET_SCREEN_COMPONENTS = ["OwnKeySetup", "TokenPage", "SignInCard"];

const repo = join(import.meta.dir, "../../..");
const roots = [join(repo, "packages/react/src"), join(repo, "packages/extension/src")];

export interface Field {
  file: string;
  line: number;
  component: string | null;
  why: string;
}

/** The tag's attribute text, from `<input` to its `>` at brace depth 0 (arrow functions inside braces don't end it). */
function tagText(source: string, from: number): string {
  let depth = 0;
  for (let at = from; at < source.length; at++) {
    const char = source[at];
    if (char === "{") depth++;
    else if (char === "}") depth--;
    else if (char === ">" && depth === 0) return source.slice(from, at + 1);
  }
  return source.slice(from);
}

/** The text of the `<label>` wrapping position `at`, if one does. */
function labelAround(source: string, at: number): string {
  const open = source.lastIndexOf("<label", at);
  if (open === -1) return "";
  const close = source.indexOf("</label>", open);
  if (close === -1 || close < at) return "";
  return source.slice(open, close).replace(/<[^>]*>/g, " ");
}

/** The component a position sits in: the nearest capitalised function or component constant before it. */
function componentAt(source: string, at: number): string | null {
  const before = source.slice(0, at);
  const found = [...before.matchAll(/(?:function\s+([A-Z]\w*)\s*[(<]|const\s+([A-Z]\w*)\s*(?::[^=]+)?=\s*(?:\(|function|memo|forwardRef|React\.))/g)].at(-1);
  return found === undefined ? null : (found[1] ?? found[2] ?? null);
}

/** Why a field's tag (and its label) reads as a credential field, or null. */
function credential(tag: string, label: string): string | null {
  if (/\btype=["'{]*password/.test(tag)) return 'type="password"';
  const autocomplete = /autoComplete=["']([^"']+)["']/.exec(tag)?.[1];
  if (autocomplete !== undefined && /one-time-code|current-password|new-password/.test(autocomplete)) return `autoComplete="${autocomplete}"`;
  const named = [/placeholder=["']([^"']*)["']/.exec(tag)?.[1], /aria-label=["']([^"']*)["']/.exec(tag)?.[1], label].filter((text): text is string => text !== undefined).join(" ");
  const word = /\b(api key|token|secret|password|passcode)\b/i.exec(named)?.[1];
  return word === undefined ? null : `labelled "${word}"`;
}

/** Every credential-looking field in the package's and the extension's components. */
export async function credentialFields(): Promise<Field[]> {
  const fields: Field[] = [];
  for (const root of roots) {
    for await (const path of new Bun.Glob("**/*.tsx").scan({ cwd: root, absolute: true })) {
      const source = await Bun.file(path).text();
      for (const match of source.matchAll(/<(input|textarea)\b/g)) {
        const at = match.index ?? 0;
        const why = credential(tagText(source, at), labelAround(source, at));
        if (why === null) continue;
        fields.push({ file: relative(repo, path), line: source.slice(0, at).split("\n").length, component: componentAt(source, at), why });
      }
    }
  }
  return fields;
}

/** The fields drawn outside the listed components, each said as the failure says it. */
export function onThePage(fields: Field[], allowed: string[]): string[] {
  return fields
    .filter((field) => field.component === null || !allowed.includes(field.component))
    .map((field) => `${field.file}:${field.line} takes a credential on the page (${field.why}, in ${field.component ?? "no component"}). Draw its screen through \`secretScreens\` (packages/react/src/secrets.ts), so the extension shows it in its own window, then list the component in SECRET_SCREEN_COMPONENTS.`);
}

test("T8.1 no field drawn on the page takes a credential outside the secret screens", async () => {
  const fields = await credentialFields();
  // The scan sees the fields it guards: the own-key step, the token page and the sign-in card each have one.
  expect(SECRET_SCREEN_COMPONENTS.filter((component) => !fields.some((field) => field.component === component))).toEqual([]);
  expect(onThePage(fields, SECRET_SCREEN_COMPONENTS)).toEqual([]);
});

test("T8.1 the source test fails when TokenPage is taken off its list", async () => {
  const fields = await credentialFields();
  const failures = onThePage(fields, SECRET_SCREEN_COMPONENTS.filter((component) => component !== "TokenPage"));
  expect(failures.length).toBeGreaterThan(0);
  expect(failures.every((failure) => /packages\/react\/src\/ui\/YourTrackersDialog\.tsx:\d+ takes a credential on the page \(type="password", in TokenPage\)/.test(failure))).toBe(true);
});

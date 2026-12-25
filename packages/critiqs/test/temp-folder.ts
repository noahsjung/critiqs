import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const folders: string[] = [];
afterAll(() => folders.splice(0).forEach((folder) => rmSync(folder, { recursive: true, force: true })));

/** A new folder for a scratch app, removed when the test file ends. */
export function tempFolder(prefix: string): string {
  const folder = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), prefix));
  folders.push(folder);
  return folder;
}

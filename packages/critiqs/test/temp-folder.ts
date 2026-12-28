import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Makes scratch folders for one test file and removes them when that file ends. */
export function tempFolders(): (prefix: string) => string {
  const folders: string[] = [];
  afterAll(() => folders.splice(0).forEach((folder) => rmSync(folder, { recursive: true, force: true })));
  return (prefix: string) => {
    const folder = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), prefix));
    folders.push(folder);
    return folder;
  };
}

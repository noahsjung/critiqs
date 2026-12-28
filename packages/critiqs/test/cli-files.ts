import { onTestFinished } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export function folder() {
  const root = mkdtempSync(join(tmpdir(), "critiqs-cli-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

export function tree(files: Record<string, string>) {
  const root = folder();
  mkdirSync(join(root, ".git"));
  for (const [path, text] of Object.entries(files)) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return root;
}

export const read = (root: string, path: string) => readFileSync(join(root, path), "utf8");

export function depends(root: string, name: string) {
  try {
    const manifest = JSON.parse(read(root, "package.json"));
    return name in { ...manifest.dependencies, ...manifest.devDependencies };
  } catch {
    return false;
  }
}

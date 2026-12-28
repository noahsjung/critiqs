import { Glob } from "bun";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export async function* domWorkspaces(root: string) {
  const workspaces = new Set<string>();
  for (const pattern of ["packages/*/package.json", "apps/*/package.json", "examples/*/package.json"]) {
    for await (const manifest of new Glob(pattern).scan(root)) {
      workspaces.add(manifest.slice(0, -"/package.json".length));
    }
  }
  for (const workspace of [...workspaces].sort()) {
    const manifest = (await Bun.file(join(root, workspace, "package.json")).json()) as {
      scripts?: Record<string, string>;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const hasHappyDomDep =
      "@happy-dom/global-registrator" in (manifest.dependencies ?? {}) ||
      "@happy-dom/global-registrator" in (manifest.devDependencies ?? {});
    const bunfigPath = join(root, workspace, "bunfig.toml");
    const bunfigText = (await Bun.file(bunfigPath).exists()) ? await readFile(bunfigPath, "utf8") : "";
    const preloads = [...bunfigText.matchAll(/"(\.\/[^"]+)"/g)].map((match) => match[1]!);
    const sources = await Promise.all(preloads.map((path) => readFile(join(root, workspace, path), "utf8")));
    const loadsDom = hasHappyDomDep || sources.some((source) => source.includes("GlobalRegistrator"));
    if (loadsDom) yield { workspace, sources, testScript: manifest.scripts?.test ?? "" };
  }
}

import { expect, test } from "bun:test";
import { Glob } from "bun";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const SHARED_IMPORT = "../../../scripts/python-package-tasks.ts";

test("every PyPI workspace delegates scripts/tasks.ts to scripts/python-package-tasks.ts instead of duplicating it", async () => {
  const checked: string[] = [];
  const failures: string[] = [];

  for await (const manifestPath of new Glob("packages/*/package.json").scan({ cwd: ROOT })) {
    const manifest = (await Bun.file(join(ROOT, manifestPath)).json()) as {
      critiqsRelease?: { registry?: string };
    };
    if (manifest.critiqsRelease?.registry !== "pypi") continue;
    const pkgDir = manifestPath.slice(0, -"/package.json".length);
    const tasksPath = `${pkgDir}/scripts/tasks.ts`;
    checked.push(tasksPath);
    const source = await Bun.file(join(ROOT, tasksPath)).text();
    if (!source.includes(SHARED_IMPORT)) {
      failures.push(
        `${tasksPath} does not delegate to ${SHARED_IMPORT}. Import pythonPackageTasks from "${SHARED_IMPORT}" instead of duplicating the Python venv/build harness.`,
      );
    }
    if (/\bfunction\s+(?:exec|venv|release|bundleIsStale)\b/.test(source)) {
      failures.push(
        `${tasksPath} defines its own Python task helper instead of delegating to ${SHARED_IMPORT}.`,
      );
    }
  }

  expect(checked.length).toBeGreaterThanOrEqual(2);
  expect(failures).toEqual([]);
});

import { expect, test } from "bun:test";
import { join } from "node:path";
import { releasePackages, workingTree } from "./release.ts";

const ROOT = join(import.meta.dir, "..");

interface ReleasedDocEntry {
  workspaceName: string;
  publishedName: string;
  hasStableRelease: boolean;
}

/**
 * Checks that `readmeText` and `releasingText` document every released package
 * and do not claim an already-released package is "not published yet" or pin a
 * stale pre-release/early version in its table row.
 */
export function releaseDocProblems(
  packages: readonly ReleasedDocEntry[],
  readmeText: string,
  releasingText: string,
): string[] {
  const problems: string[] = [];
  const allReleased = packages.length > 0 && packages.every((pkg) => pkg.hasStableRelease);

  for (const pkg of packages) {
    const names = [pkg.publishedName, pkg.workspaceName];
    const inReadme = names.some((name) => readmeText.includes(`\`${name}\``));
    if (!inReadme) {
      problems.push(`README.md: missing released package \`${pkg.publishedName}\`.`);
    }
    const inReleasing = names.some((name) => releasingText.includes(`\`${name}\``));
    if (!inReleasing) {
      problems.push(`docs/releasing.md: missing released package \`${pkg.publishedName}\`.`);
    }
    if (!pkg.hasStableRelease) continue;

    for (const [docName, text] of [
      ["README.md", readmeText],
      ["docs/releasing.md", releasingText],
    ] as const) {
      for (const line of text.split("\n")) {
        if (!line.trimStart().startsWith("|")) continue;
        if (!names.some((name) => line.includes(`\`${name}\``))) continue;
        if (/not published yet/i.test(line)) {
          problems.push(`${docName}: table row for \`${pkg.publishedName}\` still says "not published yet", but its CHANGELOG.md records a stable release.`);
        }
        if (/\(0\.3\.0\b/i.test(line)) {
          problems.push(`${docName}: table row for \`${pkg.publishedName}\` pins stale version 0.3.0; describe its published status without hardcoding an old version.`);
        }
      }
    }
  }

  if (allReleased && /Framework packages other than `critiqs` and `critiqs-react` are added as each\s+lands\./i.test(releasingText)) {
    problems.push('docs/releasing.md: still says framework packages other than `critiqs` and `critiqs-react` "are added as each lands", even though every package in the release group is already released.');
  }

  return problems;
}

/** Resolves the published registry name for a workspace package (PyPI uses `<framework>-critiqs`). */
function publishedNameOf(workspaceName: string, registry: string | null): string {
  if (registry === "pypi" && workspaceName.startsWith("critiqs-")) {
    return `${workspaceName.slice("critiqs-".length)}-critiqs`;
  }
  return workspaceName;
}

test("README.md and docs/releasing.md match the released packages and carry no stale unpublished claims", async () => {
  const packages = await releasePackages(workingTree(ROOT));
  const entries: ReleasedDocEntry[] = await Promise.all(
    packages.map(async (pkg) => {
      const changelog = await Bun.file(join(ROOT, pkg.dir, "CHANGELOG.md")).text().catch(() => "");
      return {
        workspaceName: pkg.name,
        publishedName: publishedNameOf(pkg.name, pkg.registry),
        hasStableRelease: /^## \d+\.\d+\.\d+\b/m.test(changelog),
      };
    }),
  );
  const [readmeText, releasingText] = await Promise.all([
    Bun.file(join(ROOT, "README.md")).text(),
    Bun.file(join(ROOT, "docs/releasing.md")).text(),
  ]);
  expect(releaseDocProblems(entries, readmeText, releasingText)).toEqual([]);
});

test("releaseDocProblems catches stale unpublished rows, pinned 0.3.0 rows, and missing packages", () => {
  const entries: ReleasedDocEntry[] = [
    { workspaceName: "critiqs", publishedName: "critiqs", hasStableRelease: true },
    { workspaceName: "critiqs-react", publishedName: "critiqs-react", hasStableRelease: true },
    { workspaceName: "critiqs-vue", publishedName: "critiqs-vue", hasStableRelease: true },
  ];
  const staleReadme = [
    "| `critiqs` | npm | Base | Built, not published yet |",
    "| `critiqs-react` | npm | React | On npm (0.3.0) |",
  ].join("\n");
  const staleReleasing = [
    "| `critiqs` | `packages/critiqs` | npm `critiqs` |",
    "| `critiqs-react` | `packages/react` | npm `critiqs-react` (0.3.0 is on npm) |",
    "| `critiqs-vue` | `packages/vue` | npm |",
    "Framework packages other than `critiqs` and `critiqs-react` are added as each lands.",
  ].join("\n");

  expect(releaseDocProblems(entries, staleReadme, staleReleasing)).toEqual([
    expect.stringContaining('README.md: table row for `critiqs` still says "not published yet"'),
    expect.stringContaining("README.md: table row for `critiqs-react` pins stale version 0.3.0"),
    expect.stringContaining("docs/releasing.md: table row for `critiqs-react` pins stale version 0.3.0"),
    expect.stringContaining("README.md: missing released package `critiqs-vue`"),
    expect.stringContaining('docs/releasing.md: still says framework packages other than `critiqs` and `critiqs-react` "are added as each lands"'),
  ]);
});

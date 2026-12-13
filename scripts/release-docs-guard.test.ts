import { expect, test } from "bun:test";
import { join } from "node:path";
import { releasePackages, workingTree } from "./release.ts";

const ROOT = join(import.meta.dir, "..");

interface ReleasedDocEntry {
  workspaceName: string;
  publishedName: string;
  hasStableRelease: boolean;
}

interface ReleaseDocs {
  readme: string;
  releasing: string;
  firstRelease?: string;
  technicalDirection?: string;
}

const STALE_UNPUBLISHED_PACKAGE_CLAIMS: readonly [pattern: RegExp, description: string][] = [
  [/packages?\b[^.\n]{0,80}\b(?:is|are)\s+not\s+published(?:\s+yet)?\b/i, "claims a Critiqs package is not published yet"],
  [/ready to publish;\s*not published\b/i, 'says "ready to publish; not published"'],
  [/Frameworks beyond React are built,\s*not published yet\b/i, 'says "Frameworks beyond React are built, not published yet"'],
];

/**
 * Checks that `docs` document every released package and do not claim
 * already-released packages are unpublished or pin a hardcoded version in a
 * package status table row.
 */
export function releaseDocProblems(packages: readonly ReleasedDocEntry[], docs: ReleaseDocs): string[] {
  const problems: string[] = [];
  const allReleased = packages.length > 0 && packages.every((pkg) => pkg.hasStableRelease);

  for (const pkg of packages) {
    const names = [pkg.publishedName, pkg.workspaceName];
    const inReadme = names.some((name) => docs.readme.includes(`\`${name}\``));
    if (!inReadme) {
      problems.push(`README.md: missing released package \`${pkg.publishedName}\`.`);
    }
    const inReleasing = names.some((name) => docs.releasing.includes(`\`${name}\``));
    if (!inReleasing) {
      problems.push(`docs/releasing.md: missing released package \`${pkg.publishedName}\`.`);
    }
    if (!pkg.hasStableRelease) continue;

    for (const [docName, text] of [
      ["README.md", docs.readme],
      ["docs/releasing.md", docs.releasing],
    ] as const) {
      for (const line of text.split("\n")) {
        if (!line.trimStart().startsWith("|")) continue;
        if (!names.some((name) => line.includes(`\`${name}\``))) continue;
        if (/not published yet/i.test(line)) {
          problems.push(`${docName}: table row for \`${pkg.publishedName}\` still says "not published yet", but its CHANGELOG.md records a stable release.`);
        }
        if (/\(\d+\.\d+\.\d+\b/.test(line)) {
          problems.push(`${docName}: table row for \`${pkg.publishedName}\` pins a hardcoded version; describe its published status without hardcoding a version.`);
        }
      }
    }
  }

  if (allReleased) {
    if (/Framework packages other than `critiqs` and `critiqs-react` are added as each\s+lands\./i.test(docs.releasing)) {
      problems.push('docs/releasing.md: still says framework packages other than `critiqs` and `critiqs-react` "are added as each lands", even though every package in the release group is already released.');
    }
    for (const [docName, text] of [
      ["docs/first-release.md", docs.firstRelease],
      ["docs/technical-direction.md", docs.technicalDirection],
    ] as const) {
      if (text === undefined) continue;
      for (const [pattern, description] of STALE_UNPUBLISHED_PACKAGE_CLAIMS) {
        if (pattern.test(text)) {
          problems.push(`${docName}: ${description}, even though every package in the release group has a stable release.`);
        }
      }
    }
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

test("README.md and release docs match the released packages and carry no stale unpublished claims", async () => {
  const packages = await releasePackages(workingTree(ROOT));
  const entries: ReleasedDocEntry[] = await Promise.all(
    packages.map(async (pkg) => {
      const changelog = await Bun.file(join(ROOT, pkg.dir, "CHANGELOG.md")).text().catch(() => "");
      return {
        workspaceName: pkg.name,
        publishedName: publishedNameOf(pkg.name, pkg.registry),
        hasStableRelease: /^## \d+\.\d+\.\d+\s*$/m.test(changelog),
      };
    }),
  );
  const [readme, releasing, firstRelease, technicalDirection] = await Promise.all([
    Bun.file(join(ROOT, "README.md")).text(),
    Bun.file(join(ROOT, "docs/releasing.md")).text(),
    Bun.file(join(ROOT, "docs/first-release.md")).text(),
    Bun.file(join(ROOT, "docs/technical-direction.md")).text(),
  ]);
  expect(releaseDocProblems(entries, { readme, releasing, firstRelease, technicalDirection })).toEqual([]);
});

test("releaseDocProblems catches stale unpublished rows, pinned version rows, stale prose, and missing packages", () => {
  const entries: ReleasedDocEntry[] = [
    { workspaceName: "critiqs", publishedName: "critiqs", hasStableRelease: true },
    { workspaceName: "critiqs-react", publishedName: "critiqs-react", hasStableRelease: true },
    { workspaceName: "critiqs-vue", publishedName: "critiqs-vue", hasStableRelease: true },
  ];
  const staleReadme = [
    "| `critiqs` | npm | Base | Built, not published yet |",
    "| `critiqs-react` | npm | React | On npm (0.7.0) |",
  ].join("\n");
  const staleReleasing = [
    "| `critiqs` | `packages/critiqs` | npm `critiqs` |",
    "| `critiqs-react` | `packages/react` | npm `critiqs-react` (0.3.0 is on npm) |",
    "| `critiqs-vue` | `packages/vue` | npm |",
    "Framework packages other than `critiqs` and `critiqs-react` are added as each lands.",
  ].join("\n");
  const staleFirstRelease = "The npm package is not published yet. Also ready to publish; not published.";
  const staleTechDirection = "The other packages are not published yet.";

  expect(
    releaseDocProblems(entries, {
      readme: staleReadme,
      releasing: staleReleasing,
      firstRelease: staleFirstRelease,
      technicalDirection: staleTechDirection,
    }),
  ).toEqual([
    expect.stringContaining('README.md: table row for `critiqs` still says "not published yet"'),
    expect.stringContaining("README.md: table row for `critiqs-react` pins a hardcoded version"),
    expect.stringContaining("docs/releasing.md: table row for `critiqs-react` pins a hardcoded version"),
    expect.stringContaining("README.md: missing released package `critiqs-vue`"),
    expect.stringContaining('docs/releasing.md: still says framework packages other than `critiqs` and `critiqs-react` "are added as each lands"'),
    expect.stringContaining("docs/first-release.md: claims a Critiqs package is not published yet"),
    expect.stringContaining('docs/first-release.md: says "ready to publish; not published"'),
    expect.stringContaining("docs/technical-direction.md: claims a Critiqs package is not published yet"),
  ]);
});

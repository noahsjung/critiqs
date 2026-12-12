import { expect, test } from "bun:test";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");

interface NuxtManifest {
  name?: string;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

/** Extracts the minimum semver version from a simple lower-bound range such as `^4.0.0`, `>=4.0.0`, or `4.0.0`. */
function rangeFloor(range: string): string | null {
  const match = /^\s*(?:\^|~|>=)?\s*(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\s*$/.exec(range);
  return match?.[1] ?? null;
}

/** Checks that a Nuxt module keeps `@nuxt/kit` compatible with the lowest `peerDependencies.nuxt` version it claims to support. */
export function nuxtKitPeerProblems(manifest: NuxtManifest): string[] {
  const kitRange = manifest.dependencies?.["@nuxt/kit"];
  const nuxtRange = manifest.peerDependencies?.nuxt;
  const label = manifest.name ?? "packages/nuxt";
  if (!kitRange || !nuxtRange) {
    return [`${label}: expected both dependencies["@nuxt/kit"] and peerDependencies.nuxt to be declared.`];
  }
  const nuxtFloor = rangeFloor(nuxtRange);
  if (nuxtFloor === null) {
    return [`${label}: cannot determine minimum version floor from peerDependencies.nuxt (${JSON.stringify(nuxtRange)}).`];
  }
  if (!Bun.semver.satisfies(nuxtFloor, kitRange)) {
    return [
      `${label}: dependencies["@nuxt/kit"] (${kitRange}) is stricter than peerDependencies.nuxt (${nuxtRange}; floor ${nuxtFloor}). Keep @nuxt/kit aligned with the peerDependencies.nuxt floor so older Nuxt hosts stay compatible.`,
    ];
  }
  return [];
}

interface DependabotConfig {
  updates?: {
    "package-ecosystem"?: string;
    ignore?: {
      "dependency-name"?: string;
      "update-types"?: string[];
    }[];
  }[];
}

/** Checks that Dependabot's bun configuration ignores minor/patch bumps on `@nuxt/kit`. */
export function dependabotNuxtKitGuardProblems(yamlText: string): string[] {
  const config = Bun.YAML.parse(yamlText) as DependabotConfig;
  const bunUpdate = (config.updates ?? []).find((entry) => entry["package-ecosystem"] === "bun");
  if (!bunUpdate) {
    return [".github/dependabot.yml: missing bun update entry."];
  }
  const ignoredTypes = new Set(
    (bunUpdate.ignore ?? [])
      .filter((rule) => rule["dependency-name"] === "@nuxt/kit")
      .flatMap((rule) => rule["update-types"] ?? []),
  );
  const missing = ["version-update:semver-minor", "version-update:semver-patch"].filter(
    (type) => !ignoredTypes.has(type),
  );
  if (missing.length > 0) {
    return [
      `.github/dependabot.yml: bun updates must ignore @nuxt/kit for ${missing.join(", ")} so Dependabot does not bump @nuxt/kit above packages/nuxt's peerDependencies.nuxt floor.`,
    ];
  }
  return [];
}

test("packages/nuxt keeps @nuxt/kit aligned with peerDependencies.nuxt", async () => {
  const manifest = (await Bun.file(join(ROOT, "packages/nuxt/package.json")).json()) as NuxtManifest;
  expect(nuxtKitPeerProblems(manifest)).toEqual([]);
});

test("Dependabot ignores @nuxt/kit minor and patch bumps so peer range drift does not recur", async () => {
  const yaml = await Bun.file(join(ROOT, ".github/dependabot.yml")).text();
  expect(dependabotNuxtKitGuardProblems(yaml)).toEqual([]);
});

test("nuxtKitPeerProblems catches @nuxt/kit bumped above peerDependencies.nuxt", () => {
  expect(
    nuxtKitPeerProblems({
      name: "critiqs-nuxt",
      dependencies: { "@nuxt/kit": "^4.7.1" },
      peerDependencies: { nuxt: "^4.0.0" },
    }),
  ).toEqual([expect.stringContaining('dependencies["@nuxt/kit"] (^4.7.1) is stricter than peerDependencies.nuxt (^4.0.0; floor 4.0.0)')]);
  expect(
    nuxtKitPeerProblems({
      name: "critiqs-nuxt",
      dependencies: { "@nuxt/kit": "^4.0.0" },
      peerDependencies: { nuxt: "^4.0.0" },
    }),
  ).toEqual([]);
});

test("dependabotNuxtKitGuardProblems catches missing @nuxt/kit ignore rules", () => {
  expect(dependabotNuxtKitGuardProblems("version: 2\nupdates:\n  - package-ecosystem: bun\n")).toEqual([
    expect.stringContaining("must ignore @nuxt/kit for version-update:semver-minor, version-update:semver-patch"),
  ]);
});

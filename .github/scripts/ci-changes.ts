// Decides which CI jobs a pull request can affect by mapping changed file paths
// through the workspace dependency graph. Inspired by pingdotgg/t3code's
// `.github/scripts/ci-changes.cjs`:
//
// - Pushes to `main`, `workflow_dispatch`, and `--full` always run every job.
// - Detection fails open: empty/unreadable diff, root config/lockfile/workflow
//   changes, or any unrecognized path runs every job.
// - A change to a workspace package affects that package and every workspace
//   package that transitively depends on it.
// - Ruby/Python packages (`critiqs-rails`, `critiqs-django`, `critiqs-flask`)
//   vendor `critiqs/element.js`, so they are treated as depending on `critiqs`.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export interface CiJobFlags {
  typecheck: boolean;
  test_postgres: boolean;
  test_react: boolean;
  test_packages_core_server: boolean;
  test_packages_apps: boolean;
  test_packages_adapters: boolean;
  test_release: boolean;
  check_package: boolean;
  check_bundled: boolean;
  consumers: boolean;
  frameworks_svelte: boolean;
  frameworks_solid: boolean;
  frameworks_angular_astro: boolean;
  frameworks_nuxt_vue: boolean;
  frameworks_core_polyglot: boolean;
  site_pages: boolean;
}

export const ALL_TRUE: CiJobFlags = {
  typecheck: true,
  test_postgres: true,
  test_react: true,
  test_packages_core_server: true,
  test_packages_apps: true,
  test_packages_adapters: true,
  test_release: true,
  check_package: true,
  check_bundled: true,
  consumers: true,
  frameworks_svelte: true,
  frameworks_solid: true,
  frameworks_angular_astro: true,
  frameworks_nuxt_vue: true,
  frameworks_core_polyglot: true,
  site_pages: true,
};

const ALL_FALSE: CiJobFlags = {
  typecheck: false,
  test_postgres: false,
  test_react: false,
  test_packages_core_server: false,
  test_packages_apps: false,
  test_packages_adapters: false,
  test_release: false,
  check_package: false,
  check_bundled: false,
  consumers: false,
  frameworks_svelte: false,
  frameworks_solid: false,
  frameworks_angular_astro: false,
  frameworks_nuxt_vue: false,
  frameworks_core_polyglot: false,
  site_pages: false,
};

interface WorkspaceInfo {
  dir: string;
  name: string;
  deps: string[];
}

/** Reads workspace packages from `packages/*`, `apps/*`, and `examples/*`. */
export function loadWorkspaces(root: string): WorkspaceInfo[] {
  const result: WorkspaceInfo[] = [];
  for (const parent of ["packages", "apps", "examples"]) {
    const base = join(root, parent);
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = `${parent}/${entry.name}`;
      const manifestPath = join(root, dir, "package.json");
      if (!existsSync(manifestPath)) continue;
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
        name?: string;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
        peerDependencies?: Record<string, string>;
        optionalDependencies?: Record<string, string>;
      };
      if (!manifest.name) continue;
      const deps = new Set<string>();
      for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const) {
        for (const dep of Object.keys(manifest[field] ?? {})) deps.add(dep);
      }
      // Implicit cross-workspace couplings not declared in package.json:
      // - Ruby and Python packages vendor critiqs's built element bundle.
      // - critiqs bundles packages/react/src/mount.tsx directly.
      // - web, review-proxy, extension, and desktop import packages/react/src directly.
      // - desktop's overlay runtime imports packages/extension/src/overlay directly.
      // - desktop-workflows imports packages/critiqs/bin/* and packages/core/src/* directly.
      if (["critiqs-rails", "critiqs-django", "critiqs-flask"].includes(manifest.name)) {
        deps.add("critiqs");
      }
      if (["critiqs", "@critiqs/web", "@critiqs/review-proxy", "@critiqs/extension", "@critiqs/desktop"].includes(manifest.name)) {
        deps.add("critiqs-react");
      }
      if (manifest.name === "@critiqs/desktop") {
        deps.add("@critiqs/extension");
      }
      if (manifest.name === "@critiqs/desktop-workflows") {
        deps.add("critiqs");
        deps.add("@critiqs/core");
      }
      result.push({ dir, name: manifest.name, deps: [...deps] });
    }
  }
  return result;
}

const DOC_ONLY_ROOT = new Set([
  "README.md",
  "CONTRIBUTING.md",
  "SUPPORT.md",
  "SECURITY.md",
  "CODE_OF_CONDUCT.md",
  "AGENTS.md",
  "CLAUDE.md",
  "LICENSE",
]);

const FULL_CI_FILES = new Set([
  "package.json",
  "bun.lock",
  "bunfig.toml",
  "tsconfig.json",
  ".github/workflows/ci.yml",
  ".github/scripts/ci-changes.ts",
  ".changeset/config.json",
]);

/** Maps changed repo-relative paths to the set of CI jobs that must run. */
export function detectAffectedJobs(paths: readonly string[], workspaces: readonly WorkspaceInfo[], full = false): CiJobFlags {
  if (full || paths.length === 0) return { ...ALL_TRUE };

  const byDir = new Map(workspaces.map((ws) => [ws.dir, ws]));
  const byName = new Map(workspaces.map((ws) => [ws.name, ws]));

  // Build reverse dependency graph: dep -> packages that depend on dep.
  const dependents = new Map<string, Set<string>>();
  for (const ws of workspaces) {
    for (const dep of ws.deps) {
      if (!byName.has(dep)) continue;
      let set = dependents.get(dep);
      if (!set) {
        set = new Set();
        dependents.set(dep, set);
      }
      set.add(ws.name);
    }
  }

  const affectedPackages = new Set<string>();
  const flags: CiJobFlags = { ...ALL_FALSE };

  const addPackageAndDependents = (pkgName: string) => {
    const queue = [pkgName];
    while (queue.length > 0) {
      const current = queue.pop()!;
      if (affectedPackages.has(current)) continue;
      affectedPackages.add(current);
      for (const next of dependents.get(current) ?? []) {
        if (!affectedPackages.has(next)) queue.push(next);
      }
    }
  };

  for (const rawPath of paths) {
    const path = rawPath.replace(/^\.?\//, "");
    if (path === "") continue;

    if (FULL_CI_FILES.has(path)) return { ...ALL_TRUE };

    // Release notes themselves do not change code; test-release checks docs/notes invariants.
    if (path.startsWith(".changeset/")) {
      flags.test_release = true;
      continue;
    }

    // Documentation & non-code repo guides (release-docs-guard runs in test_release;
    // extension documents.test.ts checks docs/technical-direction.md; check-package compares LICENSE).
    if (path.startsWith("docs/") || DOC_ONLY_ROOT.has(path)) {
      flags.test_release = true;
      if (path === "docs/technical-direction.md") {
        flags.test_packages_apps = true;
      }
      if (path === "LICENSE") {
        flags.check_package = true;
      }
      continue;
    }

    // Website & docs generator (`apps/web` tests import `site-src/host-rules.ts` and `site/analytics.js`,
    // and `packages/extension` tests verify `site-src/content/pages/privacy.md`).
    if (path.startsWith("site/") || path.startsWith("site-src/")) {
      flags.site_pages = true;
      flags.typecheck = true;
      flags.test_packages_apps = true;
      flags.test_release = true;
      continue;
    }

    // Other GitHub metadata / workflows (release.yml, publish.yml, dependabot.yml, PR templates).
    if (path.startsWith(".github/")) {
      flags.test_release = true;
      continue;
    }

    // Scripts under scripts/: test-only files only need test_release; non-test scripts
    // (shared test guards, consumer/package/release helpers) fail open to full CI.
    if (path.startsWith("scripts/")) {
      if (/\.test\.[cm]?[jt]sx?$/.test(path)) {
        flags.test_release = true;
        continue;
      }
      return { ...ALL_TRUE };
    }

    // Workspace files: match `<parent>/<pkg>/...`.
    const parts = path.split("/");
    if (parts.length >= 2 && (parts[0] === "packages" || parts[0] === "apps" || parts[0] === "examples")) {
      const wsDir = `${parts[0]}/${parts[1]}`;
      const ws = byDir.get(wsDir);
      if (!ws) {
        // Newly added or unrecognized workspace folder: fail open so nothing is skipped.
        return { ...ALL_TRUE };
      }
      addPackageAndDependents(ws.name);
      // Guard tests under scripts/ scan packages/ and apps/ (dead-exports, base64url, dom-isolation, suppressions).
      flags.test_release = true;
      continue;
    }

    // Any other unrecognized root file (e.g., new config file): fail open.
    return { ...ALL_TRUE };
  }

  if (affectedPackages.size > 0) {
    flags.typecheck = true;
  }

  const CORE_SERVER = new Set(["@critiqs/core", "@critiqs/server"]);
  const APPS = new Set([
    "@critiqs/backend",
    "@critiqs/web",
    "@critiqs/review-proxy",
    "@critiqs/extension",
    "@critiqs/workspace-ui",
    "@critiqs/desktop",
  ]);
  const NON_ADAPTER = new Set([...CORE_SERVER, ...APPS, "critiqs-react"]);

  for (const pkg of affectedPackages) {
    if (CORE_SERVER.has(pkg)) {
      flags.test_packages_core_server = true;
      flags.test_postgres = true;
    }
    if (APPS.has(pkg)) {
      flags.test_packages_apps = true;
    }
    // Cross-workspace test file reads not reflected in package.json dependencies:
    // - packages/core/test/panel-sign-in.test.ts reads packages/backend/convex/http.ts.
    // - packages/backend contract tests import packages/critiqs/bin/*.mjs and
    //   packages/extension/test/build.test.ts reads packages/critiqs/package.json.
    // - packages/react/test/secret-fields.test.ts scans packages/extension/src.
    if (pkg === "@critiqs/backend") {
      flags.test_packages_core_server = true;
    }
    if (pkg === "critiqs") {
      flags.test_packages_apps = true;
    }
    if (pkg === "@critiqs/extension") {
      flags.test_react = true;
    }
    if (pkg === "critiqs-react") {
      flags.test_react = true;
      flags.consumers = true;
    }
    if (!NON_ADAPTER.has(pkg)) {
      flags.test_packages_adapters = true;
    }

    // Any released package or bundled private workspace triggers packaging + bundled-deps checks.
    const ws = byName.get(pkg);
    const nonShipped =
      ws !== undefined &&
      (ws.dir === "packages/extension" || ws.dir === "packages/desktop-workflows" || ws.dir === "packages/workspace-ui" || ws.dir === "packages/local-ai");
    if (ws && ws.dir.startsWith("packages/") && !nonShipped) {
      flags.check_package = true;
      flags.check_bundled = true;
    }

    // Framework consumer shards.
    if (pkg === "critiqs-svelte") flags.frameworks_svelte = true;
    else if (pkg === "critiqs-solid") flags.frameworks_solid = true;
    else if (pkg === "critiqs-angular" || pkg === "critiqs-astro") flags.frameworks_angular_astro = true;
    else if (pkg === "critiqs-nuxt" || pkg === "critiqs-vue") flags.frameworks_nuxt_vue = true;
    else if (
      ws &&
      ws.dir.startsWith("packages/") &&
      !["packages/core", "packages/server", "packages/backend", "packages/react", "packages/extension", "packages/desktop-workflows", "packages/workspace-ui", "packages/local-ai"].includes(ws.dir)
    ) {
      flags.frameworks_core_polyglot = true;
    }
  }

  return flags;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  let pathsFile: string | null = null;
  let full = false;
  let root = resolve(import.meta.dir, "../..");

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--paths" && args[i + 1]) {
      pathsFile = args[++i]!;
    } else if (args[i] === "--full") {
      full = true;
    } else if (args[i] === "--root" && args[i + 1]) {
      root = resolve(args[++i]!);
    }
  }

  let paths: string[] = [];
  if (pathsFile !== null && existsSync(pathsFile)) {
    paths = readFileSync(pathsFile, "utf8").split("\0").filter(Boolean);
  }

  const workspaces = loadWorkspaces(root);
  const flags = detectAffectedJobs(paths, workspaces, full);
  for (const [key, value] of Object.entries(flags)) {
    console.log(`${key}=${value}`);
  }

  const testPackageGroups = [
    flags.test_packages_core_server && {
      group: "core-server",
      polyglot: false,
      command:
        "bun test --cwd packages/core --parallel && bun test --cwd packages/server --parallel && node --experimental-transform-types --no-warnings --test packages/server/test/address-pinning.test.ts",
    },
    flags.test_packages_apps && {
      group: "apps",
      polyglot: false,
      command:
        "bun test --cwd packages/backend --parallel && bun test --cwd apps/web --parallel && bun test --cwd apps/review-proxy --parallel && bun test --cwd packages/extension --parallel && bun test --cwd packages/workspace-ui --parallel && bun test --cwd apps/desktop --parallel",
    },
    flags.test_packages_adapters && {
      group: "adapters",
      polyglot: true,
      command:
        "bun run build && bun run --filter '*' --filter '!@critiqs/core' --filter '!@critiqs/server' --filter '!@critiqs/backend' --filter '!@critiqs/web' --filter '!@critiqs/review-proxy' --filter '!@critiqs/extension' --filter '!@critiqs/workspace-ui' --filter '!@critiqs/desktop' --filter '!critiqs-react' test",
    },
  ].filter(Boolean);

  const frameworkGroups = [
    flags.frameworks_svelte && { group: "svelte", polyglot: false, filter: "--filter critiqs-svelte" },
    flags.frameworks_solid && { group: "solid", polyglot: false, filter: "--filter critiqs-solid" },
    flags.frameworks_angular_astro && { group: "angular-astro", polyglot: false, filter: "--filter critiqs-angular --filter critiqs-astro" },
    flags.frameworks_nuxt_vue && { group: "nuxt-vue", polyglot: false, filter: "--filter critiqs-nuxt --filter critiqs-vue" },
    flags.frameworks_core_polyglot && {
      group: "core-polyglot",
      polyglot: true,
      filter:
        "--filter './packages/*' --filter '!critiqs-svelte' --filter '!critiqs-solid' --filter '!critiqs-angular' --filter '!critiqs-astro' --filter '!critiqs-nuxt' --filter '!critiqs-vue'",
    },
  ].filter(Boolean);

  console.log(`has_test_packages=${testPackageGroups.length > 0}`);
  console.log(`test_packages_matrix=${JSON.stringify({ include: testPackageGroups })}`);
  console.log(`has_frameworks=${frameworkGroups.length > 0}`);
  console.log(`frameworks_matrix=${JSON.stringify({ include: frameworkGroups })}`);
}

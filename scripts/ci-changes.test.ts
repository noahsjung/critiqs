import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { ALL_TRUE, type CiJobFlags, detectAffectedJobs, loadWorkspaces } from "../.github/scripts/ci-changes.ts";

const ROOT = join(import.meta.dir, "..");
const workspaces = loadWorkspaces(ROOT);

describe("ci-changes path detection", () => {
  test("fails open on full mode, empty path list, root config, lockfile, workflow, or unknown paths", () => {
    expect(detectAffectedJobs(["docs/brief.md"], workspaces, true)).toEqual(ALL_TRUE);
    expect(detectAffectedJobs([], workspaces)).toEqual(ALL_TRUE);
    expect(detectAffectedJobs(["package.json"], workspaces)).toEqual(ALL_TRUE);
    expect(detectAffectedJobs(["bun.lock"], workspaces)).toEqual(ALL_TRUE);
    expect(detectAffectedJobs([".github/workflows/ci.yml"], workspaces)).toEqual(ALL_TRUE);
    expect(detectAffectedJobs([".github/scripts/ci-changes.ts"], workspaces)).toEqual(ALL_TRUE);
    expect(detectAffectedJobs(["unknown-root-file.txt"], workspaces)).toEqual(ALL_TRUE);
    expect(detectAffectedJobs(["packages/brand-new/src/index.ts"], workspaces)).toEqual(ALL_TRUE);
  });

  test("docs-only PR skips typecheck, tests, packaging, consumers, frameworks, and site-pages", () => {
    const flags = detectAffectedJobs(["docs/brief.md", ".changeset/docs.md"], workspaces);
    expect(flags.test_release).toBe(true);
    expect(flags.typecheck).toBe(false);
    expect(flags.test_postgres).toBe(false);
    expect(flags.test_react).toBe(false);
    expect(flags.consumers).toBe(false);
    expect(flags.frameworks_svelte).toBe(false);
    expect(flags.site_pages).toBe(false);
  });

  test("site-only PR runs site-pages, typecheck, apps tests (host-rules/analytics/privacy), and test-release", () => {
    const flags = detectAffectedJobs(["site-src/content/index.md", "site/index.html"], workspaces);
    expect(flags.site_pages).toBe(true);
    expect(flags.typecheck).toBe(true);
    expect(flags.test_packages_apps).toBe(true);
    expect(flags.test_release).toBe(true);
    expect(flags.test_postgres).toBe(false);
    expect(flags.test_react).toBe(false);
    expect(flags.consumers).toBe(false);
    expect(flags.frameworks_solid).toBe(false);
  });

  test("docs/technical-direction.md runs extension apps tests and LICENSE runs check-package", () => {
    const docFlags = detectAffectedJobs(["docs/technical-direction.md"], workspaces);
    expect(docFlags.test_packages_apps).toBe(true);
    expect(docFlags.test_release).toBe(true);
    expect(docFlags.test_postgres).toBe(false);

    const licenseFlags = detectAffectedJobs(["LICENSE"], workspaces);
    expect(licenseFlags.check_package).toBe(true);
    expect(licenseFlags.test_release).toBe(true);
    expect(licenseFlags.test_postgres).toBe(false);
  });

  test("non-test scripts/ helpers fail open to full CI while scripts/*.test.ts only run test-release", () => {
    expect(detectAffectedJobs(["scripts/dom-isolation-guard.ts"], workspaces)).toEqual(ALL_TRUE);
    expect(detectAffectedJobs(["scripts/python-package-tasks.ts"], workspaces)).toEqual(ALL_TRUE);
    expect(detectAffectedJobs(["scripts/consumer-kit.ts"], workspaces)).toEqual(ALL_TRUE);

    const testOnly = detectAffectedJobs(["scripts/ci-changes.test.ts"], workspaces);
    expect(testOnly.test_release).toBe(true);
    expect(testOnly.typecheck).toBe(false);
    expect(testOnly.test_postgres).toBe(false);
    expect(testOnly.consumers).toBe(false);
  });

  test("packages/react change propagates to apps (web/review-proxy/extension), consumers, and all framework shards via critiqs", () => {
    const flags = detectAffectedJobs(["packages/react/src/ui/icons.tsx"], workspaces);
    expect(flags.typecheck).toBe(true);
    expect(flags.test_react).toBe(true);
    expect(flags.test_packages_apps).toBe(true);
    expect(flags.test_packages_adapters).toBe(true);
    expect(flags.check_package).toBe(true);
    expect(flags.check_bundled).toBe(true);
    expect(flags.consumers).toBe(true);
    expect(flags.frameworks_svelte).toBe(true);
    expect(flags.frameworks_solid).toBe(true);
    expect(flags.frameworks_angular_astro).toBe(true);
    expect(flags.frameworks_nuxt_vue).toBe(true);
    expect(flags.frameworks_core_polyglot).toBe(true);
    expect(flags.test_postgres).toBe(false);
    expect(flags.test_packages_core_server).toBe(false);
  });

  test("packages/backend change runs core-server (panel-sign-in test) as well as apps, react, consumers, and frameworks", () => {
    const flags = detectAffectedJobs(["packages/backend/convex/http.ts"], workspaces);
    expect(flags.test_packages_core_server).toBe(true);
    expect(flags.test_packages_apps).toBe(true);
    expect(flags.test_react).toBe(true);
    expect(flags.consumers).toBe(true);
    expect(flags.frameworks_svelte).toBe(true);
    expect(flags.test_postgres).toBe(false);
  });

  test("apps/web-only PR runs typecheck, test-packages (apps), and test-release, skipping postgres, react, consumers, and frameworks", () => {
    const flags = detectAffectedJobs(["apps/web/src/main.tsx"], workspaces);
    expect(flags.typecheck).toBe(true);
    expect(flags.test_packages_apps).toBe(true);
    expect(flags.test_release).toBe(true);
    expect(flags.test_postgres).toBe(false);
    expect(flags.test_react).toBe(false);
    expect(flags.test_packages_core_server).toBe(false);
    expect(flags.test_packages_adapters).toBe(false);
    expect(flags.check_package).toBe(false);
    expect(flags.check_bundled).toBe(false);
    expect(flags.consumers).toBe(false);
    expect(flags.frameworks_svelte).toBe(false);
    expect(flags.frameworks_solid).toBe(false);
  });

  test("packages/workspace-ui-only PR runs typecheck, apps tests, and test-release without packaging or frameworks", () => {
    const flags = detectAffectedJobs(["packages/workspace-ui/src/index.ts"], workspaces);
    expect(flags.typecheck).toBe(true);
    expect(flags.test_packages_apps).toBe(true);
    expect(flags.test_release).toBe(true);
    expect(flags.test_postgres).toBe(false);
    expect(flags.test_react).toBe(false);
    expect(flags.test_packages_core_server).toBe(false);
    expect(flags.test_packages_adapters).toBe(false);
    expect(flags.check_package).toBe(false);
    expect(flags.check_bundled).toBe(false);
    expect(flags.consumers).toBe(false);
    expect(flags.frameworks_svelte).toBe(false);
    expect(flags.frameworks_core_polyglot).toBe(false);
  });

  test("apps/desktop-only PR runs typecheck, apps tests, and test-release without packaging, consumers, or frameworks", () => {
    const flags = detectAffectedJobs(["apps/desktop/src/main/bootstrap.ts"], workspaces);
    expect(flags.typecheck).toBe(true);
    expect(flags.test_packages_apps).toBe(true);
    expect(flags.test_release).toBe(true);
    expect(flags.test_postgres).toBe(false);
    expect(flags.test_react).toBe(false);
    expect(flags.test_packages_core_server).toBe(false);
    expect(flags.test_packages_adapters).toBe(false);
    expect(flags.check_package).toBe(false);
    expect(flags.check_bundled).toBe(false);
    expect(flags.consumers).toBe(false);
    expect(flags.frameworks_svelte).toBe(false);
    expect(flags.frameworks_core_polyglot).toBe(false);
  });

  test("packages/extension-only PR runs apps and react (secret-fields scan), skipping postgres, packaging, consumers, and frameworks", () => {
    const flags = detectAffectedJobs(["packages/extension/src/background.ts"], workspaces);
    expect(flags.typecheck).toBe(true);
    expect(flags.test_packages_apps).toBe(true);
    expect(flags.test_react).toBe(true);
    expect(flags.test_postgres).toBe(false);
    expect(flags.check_package).toBe(false);
    expect(flags.check_bundled).toBe(false);
    expect(flags.consumers).toBe(false);
    expect(flags.frameworks_svelte).toBe(false);
  });

  test("packages/desktop-workflows-only PR runs typecheck, adapters tests, and test-release, skipping postgres, react, packaging, consumers, and frameworks", () => {
    const flags = detectAffectedJobs(["packages/desktop-workflows/src/install.ts"], workspaces);
    expect(flags.typecheck).toBe(true);
    expect(flags.test_packages_adapters).toBe(true);
    expect(flags.test_release).toBe(true);
    expect(flags.test_postgres).toBe(false);
    expect(flags.test_react).toBe(false);
    expect(flags.test_packages_core_server).toBe(false);
    expect(flags.test_packages_apps).toBe(false);
    expect(flags.check_package).toBe(false);
    expect(flags.check_bundled).toBe(false);
    expect(flags.consumers).toBe(false);
    expect(flags.frameworks_svelte).toBe(false);
    expect(flags.frameworks_solid).toBe(false);
    expect(flags.frameworks_angular_astro).toBe(false);
    expect(flags.frameworks_nuxt_vue).toBe(false);
    expect(flags.frameworks_core_polyglot).toBe(false);
    expect(flags.site_pages).toBe(false);
  });

  test("packages/local-ai-only PR runs typecheck, adapters tests, and test-release, skipping postgres, react, packaging, consumers, and frameworks", () => {
    const flags = detectAffectedJobs(["packages/local-ai/src/bridge-server.ts"], workspaces);
    expect(flags.typecheck).toBe(true);
    expect(flags.test_packages_adapters).toBe(true);
    expect(flags.test_release).toBe(true);
    expect(flags.test_postgres).toBe(false);
    expect(flags.test_react).toBe(false);
    expect(flags.test_packages_core_server).toBe(false);
    expect(flags.test_packages_apps).toBe(false);
    expect(flags.check_package).toBe(false);
    expect(flags.check_bundled).toBe(false);
    expect(flags.consumers).toBe(false);
    expect(flags.frameworks_svelte).toBe(false);
    expect(flags.frameworks_solid).toBe(false);
    expect(flags.frameworks_angular_astro).toBe(false);
    expect(flags.frameworks_nuxt_vue).toBe(false);
    expect(flags.frameworks_core_polyglot).toBe(false);
    expect(flags.site_pages).toBe(false);
  });

  test("single framework adapter change (packages/svelte) runs only its own framework shard and skips unrelated shards", () => {
    const flags = detectAffectedJobs(["packages/svelte/src/lib/Critiqs.svelte"], workspaces);
    expect(flags.typecheck).toBe(true);
    expect(flags.test_packages_adapters).toBe(true);
    expect(flags.check_package).toBe(true);
    expect(flags.check_bundled).toBe(true);
    expect(flags.frameworks_svelte).toBe(true);
    expect(flags.frameworks_solid).toBe(false);
    expect(flags.frameworks_angular_astro).toBe(false);
    expect(flags.frameworks_nuxt_vue).toBe(false);
    expect(flags.frameworks_core_polyglot).toBe(false);
    expect(flags.test_postgres).toBe(false);
    expect(flags.test_react).toBe(false);
    expect(flags.consumers).toBe(false);
  });

  test("packages/vue change propagates to critiqs-nuxt (frameworks_nuxt_vue)", () => {
    const flags = detectAffectedJobs(["packages/vue/src/index.ts"], workspaces);
    expect(flags.frameworks_nuxt_vue).toBe(true);
    expect(flags.frameworks_svelte).toBe(false);
    expect(flags.test_postgres).toBe(false);
  });

  test("packages/critiqs change propagates to apps, react, consumers, and all framework shards including ruby/python", () => {
    const flags = detectAffectedJobs(["packages/critiqs/src/index.ts"], workspaces);
    expect(flags.typecheck).toBe(true);
    expect(flags.test_packages_apps).toBe(true);
    expect(flags.test_react).toBe(true);
    expect(flags.consumers).toBe(true);
    expect(flags.frameworks_svelte).toBe(true);
    expect(flags.frameworks_solid).toBe(true);
    expect(flags.frameworks_angular_astro).toBe(true);
    expect(flags.frameworks_nuxt_vue).toBe(true);
    expect(flags.frameworks_core_polyglot).toBe(true);
    expect(flags.test_postgres).toBe(false);
    expect(flags.site_pages).toBe(false);
  });

  test("packages/server change propagates to postgres, react, consumers, apps, and all frameworks", () => {
    const flags = detectAffectedJobs(["packages/server/src/operations.ts"], workspaces);
    expect(flags.test_postgres).toBe(true);
    expect(flags.test_packages_core_server).toBe(true);
    expect(flags.test_packages_apps).toBe(true);
    expect(flags.test_react).toBe(true);
    expect(flags.consumers).toBe(true);
    expect(flags.frameworks_svelte).toBe(true);
    expect(flags.frameworks_core_polyglot).toBe(true);
  });

  test("every relative cross-workspace import in packages/ and apps/ is covered by detectAffectedJobs", () => {
    const jobForWorkspace = (wsDir: string): keyof CiJobFlags => {
      if (wsDir === "packages/core" || wsDir === "packages/server") return "test_packages_core_server";
      if (["packages/backend", "apps/web", "apps/review-proxy", "packages/extension", "packages/workspace-ui", "apps/desktop"].includes(wsDir)) return "test_packages_apps";
      if (wsDir === "packages/react") return "test_react";
      return "test_packages_adapters";
    };

    const importRe = /(?:(?:from|import)\s*\(?|new\s+URL\s*\(|join\s*\(\s*import\.meta\.dir\s*,\s*)["'](\.\.[^"']+)["']/g;
    const uncovered: string[] = [];

    for (const ws of workspaces) {
      if (!ws.dir.startsWith("packages/") && !ws.dir.startsWith("apps/")) continue;
      const wsAbs = join(ROOT, ws.dir);
      const expectedJob = jobForWorkspace(ws.dir);
      for (const rel of new Bun.Glob("**/*.{ts,tsx,mjs,js}").scanSync({ cwd: wsAbs })) {
        if (rel.startsWith("dist/") || rel.startsWith("node_modules/") || rel.startsWith(".local/")) continue;
        const fileAbs = join(wsAbs, rel);
        const content = readFileSync(fileAbs, "utf8");
        for (const match of content.matchAll(importRe)) {
          const targetAbs = resolve(dirname(fileAbs), match[1]!);
          const targetRel = relative(ROOT, targetAbs).replaceAll("\\", "/");
          if (targetRel.startsWith("..")) continue;
          const parts = targetRel.split("/");
          if (parts.length < 2) continue;
          const targetWs = `${parts[0]}/${parts[1]}`;
          if (targetWs === ws.dir) continue;
          const flags = detectAffectedJobs([targetRel], workspaces);
          if (!flags[expectedJob]) {
            uncovered.push(`${ws.dir}/${rel} imports ${targetRel}, but detectAffectedJobs did not enable ${expectedJob}`);
          }
        }
      }
    }

    expect(uncovered).toEqual([]);
  });
});

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { ALL_TRUE, detectAffectedJobs, loadWorkspaces } from "../.github/scripts/ci-changes.ts";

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

  test("site-only PR runs site-pages and test-release only", () => {
    const flags = detectAffectedJobs(["site-src/content/index.md", "site/index.html"], workspaces);
    expect(flags.site_pages).toBe(true);
    expect(flags.test_release).toBe(true);
    expect(flags.typecheck).toBe(false);
    expect(flags.test_postgres).toBe(false);
    expect(flags.consumers).toBe(false);
    expect(flags.frameworks_solid).toBe(false);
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

  test("packages/extension-only PR skips postgres, react, packaging, consumers, and frameworks", () => {
    const flags = detectAffectedJobs(["packages/extension/src/background.ts"], workspaces);
    expect(flags.typecheck).toBe(true);
    expect(flags.test_packages_apps).toBe(true);
    expect(flags.test_postgres).toBe(false);
    expect(flags.test_react).toBe(false);
    expect(flags.check_package).toBe(false);
    expect(flags.check_bundled).toBe(false);
    expect(flags.consumers).toBe(false);
    expect(flags.frameworks_svelte).toBe(false);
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

  test("packages/critiqs change propagates to react, consumers, and all framework shards including ruby/python", () => {
    const flags = detectAffectedJobs(["packages/critiqs/src/index.ts"], workspaces);
    expect(flags.typecheck).toBe(true);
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
});

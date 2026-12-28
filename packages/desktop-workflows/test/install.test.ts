import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import type { FrameworkAdapter } from "../../critiqs/bin/frameworks/types.d.mts";
import { FRAMEWORKS } from "../../critiqs/bin/frameworks/index.mjs";
import { buildUnifiedFileDiff, formatCombinedUnifiedDiff } from "../src/diff.ts";
import { resetLoginShellPathCache, resolveLoginShellPath } from "../src/path-env.ts";
import {
  applyCritiqsInstall,
  detectPackageManager,
  inspectProjectFolder,
  planPackageInstall,
  previewCritiqsInstall,
  runPackageInstallCommand,
} from "../src/install.ts";
import type { FrameworkId, InstallProgressEvent } from "../src/client.ts";

const VALID_PROJECT_ID = "abc123def456ghi789jkl012mno345pq";
const SELF_HOSTED_PROJECT_ID = `p_${"a1b2c3d4".repeat(4)}`;
const MOCK_BACKEND_URL = "https://mock-backend.convex.cloud";
const MOCK_SITE_URL = "https://mock-backend.convex.site";

const tempDirs: string[] = [];

function makeTempDir(prefix = "critiqs-install-test-"): string {
  const base = process.env.TMPDIR ?? tmpdir();
  const dir = mkdtempSync(join(base, prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [relPath, content] of Object.entries(files)) {
    const abs = join(root, relPath);
    mkdirSync(join(abs, ".."), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
}

function snapshotDirectory(root: string): Record<string, string> {
  const snapshot: Record<string, string> = {};
  const walk = (dir: string): void => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      const rel = relative(root, fullPath).replaceAll("\\", "/");
      if (entry.isDirectory()) {
        snapshot[`${rel}/`] = "<dir>";
        walk(fullPath);
      } else if (entry.isFile()) {
        snapshot[rel] = readFileSync(fullPath, "utf8");
      }
    }
  };
  walk(root);
  return snapshot;
}

function getAdapter(id: string): FrameworkAdapter {
  const adapter = FRAMEWORKS.find((item) => item.id === id);
  if (adapter === undefined) throw new Error(`Missing framework adapter: ${id}`);
  return adapter;
}

function makeMockFetch(
  handler: (input: string | URL | Request) => Promise<Response>,
): typeof fetch {
  return Object.assign(handler, { preconnect: () => {} });
}

function createPassingDoctorFetch(): typeof fetch {
  return makeMockFetch(async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith(`${MOCK_SITE_URL}/critiqs/config`)) {
      return new Response(
        JSON.stringify({
          protocol: 5,
          signInUrl: MOCK_SITE_URL,
          transport: "convex",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.startsWith(`${MOCK_SITE_URL}/critiqs/health`)) {
      return new Response(
        JSON.stringify({
          project: "found",
          reviewAddress: true,
          reviewAddressLocal: false,
          signIn: "email",
          email: true,
          mentionEmails: { last: { status: "sent" } },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ error: `unexpected url: ${url}` }), { status: 404 });
  });
}

function createViteReactApp(dir: string, extra: Record<string, string> = {}): void {
  writeFiles(dir, {
    "package.json": JSON.stringify(
      {
        name: "sample-vite-react",
        private: true,
        type: "module",
        dependencies: {
          react: "^19.0.0",
          "react-dom": "^19.0.0",
        },
        devDependencies: {
          vite: "^6.0.0",
        },
      },
      null,
      2,
    ),
    "vite.config.ts": `import { defineConfig } from "vite";\nexport default defineConfig({});\n`,
    "src/main.tsx": [
      `import { StrictMode } from "react";`,
      `import { createRoot } from "react-dom/client";`,
      `import App from "./App";`,
      ``,
      `createRoot(document.getElementById("root")!).render(`,
      `  <StrictMode>`,
      `    <App />`,
      `  </StrictMode>,`,
      `);`,
      ``,
    ].join("\n"),
    "src/App.tsx": `export default function App() {\n  return <main>Hello</main>;\n}\n`,
    ...extra,
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir === undefined) continue;
    try {
      // Restore permissions if a test chmodded a file unreadable before removal.
      const envLocal = join(dir, ".env.local");
      if (existsSync(envLocal)) chmodSync(envLocal, 0o644);
    } catch {
      // Ignore cleanup chmod errors.
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("diff builder", () => {
  test("formats a new file diff with /dev/null header and accurate counts", () => {
    const diff = buildUnifiedFileDiff({
      filePath: "/repo/.env.local",
      relativePath: ".env.local",
      original: null,
      updated: "# local\nVITE_CRITIQS_PROJECT_ID=abc\n",
      kind: "env",
    });

    expect(diff.isNewFile).toBe(true);
    expect(diff.additions).toBe(2);
    expect(diff.deletions).toBe(0);
    expect(diff.unifiedDiff).toBe(
      [
        "--- /dev/null",
        "+++ b/.env.local",
        "@@ -0,0 +1,2 @@",
        "+# local",
        "+VITE_CRITIQS_PROJECT_ID=abc",
      ].join("\n"),
    );
  });

  test("emits 3 lines of context and merges adjacent or overlapping hunks", () => {
    const base = Array.from({ length: 14 }, (_, idx) => `line ${idx + 1}`);
    const mergedTarget = [...base];
    mergedTarget[1] = "line 2 edited";
    mergedTarget[8] = "line 9 edited"; // Distance 6 lines -> context regions touch at index 5.

    const merged = buildUnifiedFileDiff({
      filePath: "/repo/a.txt",
      relativePath: "a.txt",
      original: `${base.join("\n")}\n`,
      updated: `${mergedTarget.join("\n")}\n`,
      kind: "source",
    });
    expect(merged.additions).toBe(2);
    expect(merged.deletions).toBe(2);
    expect(merged.unifiedDiff.match(/^@@ /gm)?.length).toBe(1);
    expect(merged.unifiedDiff).toContain(" line 5");
    expect(merged.unifiedDiff).toContain(" line 6");

    const separatedTarget = [...base];
    separatedTarget[1] = "line 2 edited";
    separatedTarget[11] = "line 12 edited"; // Distance 9 lines -> two distinct hunks.
    const separated = buildUnifiedFileDiff({
      filePath: "/repo/a.txt",
      relativePath: "a.txt",
      original: `${base.join("\n")}\n`,
      updated: `${separatedTarget.join("\n")}\n`,
      kind: "source",
    });
    expect(separated.unifiedDiff.match(/^@@ /gm)?.length).toBe(2);
  });

  test("handles empty files, unchanged files, and trailing newline changes cleanly", () => {
    const unchanged = buildUnifiedFileDiff({
      filePath: "/repo/same.txt",
      relativePath: "same.txt",
      original: "hello\n",
      updated: "hello\n",
      kind: "source",
    });
    expect(unchanged.unifiedDiff).toBe("");
    expect(unchanged.additions).toBe(0);
    expect(unchanged.deletions).toBe(0);

    const emptyExisting = buildUnifiedFileDiff({
      filePath: "/repo/empty.txt",
      relativePath: "empty.txt",
      original: "",
      updated: "",
      kind: "source",
    });
    expect(emptyExisting.unifiedDiff).toBe("");

    const emptyNew = buildUnifiedFileDiff({
      filePath: "/repo/new-empty.txt",
      relativePath: "new-empty.txt",
      original: null,
      updated: "",
      kind: "env",
    });
    expect(emptyNew.isNewFile).toBe(true);
    expect(emptyNew.unifiedDiff).toBe("--- /dev/null\n+++ b/new-empty.txt");
    expect(emptyNew.additions).toBe(0);
    expect(emptyNew.deletions).toBe(0);

    const newlineAdded = buildUnifiedFileDiff({
      filePath: "/repo/nl.txt",
      relativePath: "nl.txt",
      original: "a\nb",
      updated: "a\nb\n",
      kind: "source",
    });
    expect(newlineAdded.additions).toBe(1);
    expect(newlineAdded.deletions).toBe(1);
    expect(newlineAdded.unifiedDiff).toContain("\\ No newline at end of file");

    const combined = formatCombinedUnifiedDiff([unchanged, newlineAdded]);
    expect(combined).toBe(newlineAdded.unifiedDiff);
  });

  test("falls back gracefully to a single replace hunk when diff middle exceeds LCS cell budget", () => {
    const oldLines = Array.from({ length: 2100 }, (_, i) => `old-${i}`);
    const newLines = Array.from({ length: 2100 }, (_, i) => `new-${i}`);
    const diff = buildUnifiedFileDiff({
      filePath: "/repo/huge.txt",
      relativePath: "huge.txt",
      original: `header\n${oldLines.join("\n")}\nfooter\n`,
      updated: `header\n${newLines.join("\n")}\nfooter\n`,
      kind: "source",
    });

    expect(diff.additions).toBe(2100);
    expect(diff.deletions).toBe(2100);
    expect(diff.unifiedDiff.match(/^@@ /gm)?.length).toBe(1);
    expect(diff.unifiedDiff).toContain(" header");
    expect(diff.unifiedDiff).toContain(" footer");
  });
});

describe("framework detection", () => {
  const cases: { name: string; expectedId: FrameworkId; files: Record<string, string> }[] = [
    {
      name: "React (Vite)",
      expectedId: "react",
      files: {
        "package.json": JSON.stringify({ dependencies: { react: "^19.0.0", "react-dom": "^19.0.0" }, devDependencies: { vite: "^6.0.0" } }),
        "src/main.tsx": `import { createRoot } from "react-dom/client";\ncreateRoot(document.getElementById("root")!).render(<App />);\n`,
      },
    },
    {
      name: "Next.js (App Router)",
      expectedId: "next",
      files: {
        "package.json": JSON.stringify({ dependencies: { next: "^15.0.0", react: "^19.0.0", "react-dom": "^19.0.0" } }),
        "app/layout.tsx": `export default function RootLayout({ children }: { children: React.ReactNode }) { return <html><body>{children}</body></html>; }\n`,
      },
    },
    {
      name: "Vue",
      expectedId: "vue",
      files: {
        "package.json": JSON.stringify({ dependencies: { vue: "^3.5.0" }, devDependencies: { vite: "^6.0.0" } }),
        "src/main.ts": `import { createApp } from "vue";\nimport App from "./App.vue";\ncreateApp(App).mount("#app");\n`,
      },
    },
    {
      name: "Nuxt",
      expectedId: "nuxt",
      files: {
        "package.json": JSON.stringify({ dependencies: { nuxt: "^3.15.0", vue: "^3.5.0" } }),
        "nuxt.config.ts": `export default defineNuxtConfig({});\n`,
      },
    },
    {
      name: "Svelte",
      expectedId: "svelte",
      files: {
        "package.json": JSON.stringify({ devDependencies: { svelte: "^5.0.0", vite: "^6.0.0" } }),
        "src/main.ts": `import { mount } from "svelte";\nimport App from "./App.svelte";\nmount(App, { target: document.getElementById("app")! });\n`,
      },
    },
    {
      name: "SvelteKit",
      expectedId: "sveltekit",
      files: {
        "package.json": JSON.stringify({ devDependencies: { "@sveltejs/kit": "^2.0.0", svelte: "^5.0.0", vite: "^6.0.0" } }),
        "svelte.config.js": `export default {};\n`,
      },
    },
    {
      name: "Angular",
      expectedId: "angular",
      files: {
        "package.json": JSON.stringify({ dependencies: { "@angular/core": "^19.0.0" } }),
        "angular.json": JSON.stringify({ projects: {} }),
      },
    },
    {
      name: "Astro",
      expectedId: "astro",
      files: {
        "package.json": JSON.stringify({ dependencies: { astro: "^5.0.0" } }),
        "astro.config.mjs": `export default {};\n`,
      },
    },
    {
      name: "Solid",
      expectedId: "solid",
      files: {
        "package.json": JSON.stringify({ dependencies: { "solid-js": "^1.9.0" }, devDependencies: { vite: "^6.0.0" } }),
        "src/index.tsx": `import { render } from "solid-js/web";\nrender(() => <div />, document.getElementById("root")!);\n`,
      },
    },
    {
      name: "Rails",
      expectedId: "rails",
      files: {
        Gemfile: `source "https://rubygems.org"\ngem "rails", "~> 8.0"\n`,
        "config/environments/development.rb": `Rails.application.configure do\nend\n`,
      },
    },
    {
      name: "Django",
      expectedId: "django",
      files: {
        "manage.py": `import os\nfrom django.core.management import execute_from_command_line\n`,
        "requirements.txt": `django>=5.0\n`,
      },
    },
    {
      name: "Flask",
      expectedId: "flask",
      files: {
        "requirements.txt": `flask>=3.0\n`,
        "app.py": `from flask import Flask\napp = Flask(__name__)\n`,
      },
    },
  ];

  for (const item of cases) {
    test(`detects ${item.name}`, async () => {
      const dir = makeTempDir();
      writeFiles(dir, item.files);
      const inspection = await inspectProjectFolder(dir, { runDoctor: false });
      expect(inspection.exists).toBe(true);
      expect(inspection.isDirectory).toBe(true);
      expect(inspection.frameworkDetected).toBe(true);
      expect(inspection.frameworkId).toBe(item.expectedId);
      expect(inspection.frameworkName).toBeTruthy();
    });
  }
});

describe("package manager detection and install planning", () => {
  test("detects all 7 package managers accurately", () => {
    const bunDir = makeTempDir();
    writeFiles(bunDir, { ".git": "", "package.json": "{}", "bun.lock": "" });
    expect(detectPackageManager(bunDir, "npm")).toBe("bun");

    const pnpmDir = makeTempDir();
    writeFiles(pnpmDir, { ".git": "", "package.json": "{}", "pnpm-lock.yaml": "" });
    expect(detectPackageManager(pnpmDir, "npm")).toBe("pnpm");

    const yarnDir = makeTempDir();
    writeFiles(yarnDir, { ".git": "", "package.json": "{}", "yarn.lock": "" });
    expect(detectPackageManager(yarnDir, "npm")).toBe("yarn");

    const npmDir = makeTempDir();
    writeFiles(npmDir, { ".git": "", "package.json": "{}", "package-lock.json": "" });
    expect(detectPackageManager(npmDir, "npm")).toBe("npm");

    const priorityDir = makeTempDir();
    writeFiles(priorityDir, {
      ".git": "",
      "package.json": JSON.stringify({ packageManager: "bun@1.2.0" }),
      "pnpm-lock.yaml": "",
      "bun.lock": "",
    });
    expect(detectPackageManager(priorityDir, "npm")).toBe("pnpm");

    const fieldDir = makeTempDir();
    writeFiles(fieldDir, {
      ".git": "",
      "package.json": JSON.stringify({ packageManager: "yarn@4.5.0" }),
    });
    expect(detectPackageManager(fieldDir, "npm")).toBe("yarn");

    const pnpmWsDir = makeTempDir();
    writeFiles(pnpmWsDir, { ".git": "", "pnpm-workspace.yaml": "packages:\n  - apps/*\n" });
    expect(detectPackageManager(pnpmWsDir, "npm")).toBe("pnpm");

    const uvLockDir = makeTempDir();
    writeFiles(uvLockDir, { ".git": "", "uv.lock": "", "pyproject.toml": "[project]\nname='a'\n" });
    expect(detectPackageManager(uvLockDir, "pypi")).toBe("uv");

    const uvTomlDir = makeTempDir();
    writeFiles(uvTomlDir, { ".git": "", "pyproject.toml": "[tool.uv]\nmanaged = true\n" });
    expect(detectPackageManager(uvTomlDir, "pypi")).toBe("uv");

    const pipDir = makeTempDir();
    writeFiles(pipDir, { ".git": "", "requirements.txt": "flask>=3.0\n" });
    expect(detectPackageManager(pipDir, "pypi")).toBe("pip");

    const bundleDir = makeTempDir();
    writeFiles(bundleDir, { Gemfile: `gem "rails"\n` });
    expect(detectPackageManager(bundleDir, "rubygems")).toBe("bundle");
  });

  test("plans workspace-aware npm, pnpm, yarn, bun, rubygems, and pypi installs", () => {
    const reactAdapter = getAdapter("react");
    const railsAdapter = getAdapter("rails");
    const flaskAdapter = getAdapter("flask");

    const emptyDir = makeTempDir();
    expect(planPackageInstall(emptyDir, reactAdapter)).toBeNull();

    // pnpm workspace
    const pnpmWs = makeTempDir();
    writeFiles(pnpmWs, {
      ".git": "",
      "pnpm-lock.yaml": "",
      "pnpm-workspace.yaml": "packages:\n  - apps/*\n",
      "package.json": JSON.stringify({ name: "mono", private: true }),
      "apps/web/package.json": JSON.stringify({ name: "web", dependencies: { react: "^19.0.0" } }),
    });
    const pnpmPlan = planPackageInstall(join(pnpmWs, "apps/web"), reactAdapter);
    expect(pnpmPlan).toMatchObject({
      ecosystem: "npm",
      packageManager: "pnpm",
      command: "pnpm",
      args: ["--filter", "./apps/web", "add", "critiqs-react"],
      cwd: pnpmWs,
      needed: true,
      missingPackages: ["critiqs-react"],
    });

    // npm workspace with duplicate package name collision
    const npmWs = makeTempDir();
    writeFiles(npmWs, {
      ".git": "",
      "package-lock.json": "",
      "package.json": JSON.stringify({ name: "mono", workspaces: ["apps/*"] }),
      "apps/a/package.json": JSON.stringify({ name: "dup-app" }),
      "apps/b/package.json": JSON.stringify({ name: "dup-app" }),
    });
    const npmCollision = planPackageInstall(join(npmWs, "apps/a"), reactAdapter);
    expect(npmCollision?.args).toEqual(["install", "critiqs-react", "--workspace", "./apps/a"]);
    expect(npmCollision?.note).toContain("own name first");

    // already declared dependency
    const installedDir = makeTempDir();
    writeFiles(installedDir, {
      "package.json": JSON.stringify({ dependencies: { "critiqs-react": "^0.8.0" } }),
    });
    const alreadyPlan = planPackageInstall(installedDir, reactAdapter);
    expect(alreadyPlan).toMatchObject({ needed: false, missingPackages: [] });

    // yarn workspace without name collision
    const yarnWs = makeTempDir();
    writeFiles(yarnWs, {
      ".git": "",
      "yarn.lock": "",
      "package.json": JSON.stringify({ name: "mono", workspaces: ["apps/*"] }),
      "apps/web/package.json": JSON.stringify({ name: "web-yarn" }),
    });
    const yarnPlan = planPackageInstall(join(yarnWs, "apps/web"), reactAdapter);
    expect(yarnPlan).toMatchObject({
      ecosystem: "npm",
      packageManager: "yarn",
      command: "yarn",
      args: ["workspace", "web-yarn", "add", "critiqs-react"],
      cwd: yarnWs,
      needed: true,
    });

    // bun workspace stays in app directory
    const bunWs = makeTempDir();
    writeFiles(bunWs, {
      ".git": "",
      "bun.lock": "",
      "package.json": JSON.stringify({ name: "mono", workspaces: ["apps/*"] }),
      "apps/web/package.json": JSON.stringify({ name: "web-bun" }),
    });
    const bunPlan = planPackageInstall(join(bunWs, "apps/web"), reactAdapter);
    expect(bunPlan).toMatchObject({
      ecosystem: "npm",
      packageManager: "bun",
      command: "bun",
      args: ["add", "critiqs-react"],
      cwd: join(bunWs, "apps/web"),
      needed: true,
    });

    // rubygems missing and present
    const railsDir = makeTempDir();
    writeFiles(railsDir, { Gemfile: `gem "rails"\n` });
    const railsPlan = planPackageInstall(railsDir, railsAdapter);
    expect(railsPlan).toMatchObject({
      ecosystem: "rubygems",
      packageManager: "bundle",
      command: "bundle",
      args: ["add", "critiqs-rails"],
      needed: true,
    });
    writeFiles(railsDir, { Gemfile: `gem "rails"\ngem "critiqs-rails"\n` });
    expect(planPackageInstall(railsDir, railsAdapter)?.needed).toBe(false);

    // pypi with uv vs pip
    const uvDir = makeTempDir();
    writeFiles(uvDir, { ".git": "", "uv.lock": "", "pyproject.toml": "[project]\nname='demo'\n" });
    const uvPlan = planPackageInstall(uvDir, flaskAdapter);
    expect(uvPlan).toMatchObject({
      ecosystem: "pypi",
      packageManager: "uv",
      command: "uv",
      args: ["add", "flask-critiqs"],
      needed: true,
    });
    const pipDir = makeTempDir();
    writeFiles(pipDir, { ".git": "", "requirements.txt": "flask>=3.0\n" });
    const pipPlan = planPackageInstall(pipDir, flaskAdapter);
    expect(pipPlan).toMatchObject({
      ecosystem: "pypi",
      packageManager: "pip",
      command: "pip",
      args: ["install", "flask-critiqs"],
      needed: true,
    });
  });
});

describe("monorepo workspace inspection", () => {
  test("lists multiple workspace apps with framework info and Critiqs presence", async () => {
    const root = makeTempDir();
    writeFiles(root, {
      ".git": "",
      "package.json": JSON.stringify({ name: "my-monorepo", private: true, workspaces: ["apps/*"] }),
      "apps/web/package.json": JSON.stringify({
        name: "@acme/web",
        dependencies: { react: "^19.0.0", "react-dom": "^19.0.0" },
        devDependencies: { vite: "^6.0.0" },
      }),
      "apps/web/vite.config.ts": `export default {};\n`,
      "apps/web/src/main.tsx": [
        `import { createRoot } from "react-dom/client";`,
        `import App from "./App";`,
        `createRoot(document.getElementById("root")!).render(<App />);`,
      ].join("\n"),
      "apps/admin/package.json": JSON.stringify({
        name: "@acme/admin",
        dependencies: { next: "^15.0.0", react: "^19.0.0", "react-dom": "^19.0.0", "critiqs-react": "^0.8.0" },
      }),
      "apps/admin/app/layout.tsx": [
        `import { Critiqs } from "critiqs-react";`,
        `export default function RootLayout({ children }: { children: React.ReactNode }) {`,
        `  return <html><body>{children}<Critiqs projectId="${SELF_HOSTED_PROJECT_ID}" /></body></html>;`,
        `}`,
      ].join("\n"),
    });

    const inspection = await inspectProjectFolder(root, { runDoctor: false });
    expect(inspection.workspaceApps.length).toBe(2);
    const web = inspection.workspaceApps.find((app) => app.relativePath === "apps/web");
    const admin = inspection.workspaceApps.find((app) => app.relativePath === "apps/admin");
    expect(web).toMatchObject({ name: "web", frameworkId: "react", hasCritiqs: false, existingProjectId: null });
    expect(admin).toMatchObject({
      name: "admin",
      frameworkId: "next",
      hasCritiqs: true,
      existingProjectId: SELF_HOSTED_PROJECT_ID,
    });
    expect(inspection.doctor).toBeNull();

    const preview = await previewCritiqsInstall({ folderPath: root, projectId: VALID_PROJECT_ID });
    expect(preview.ok).toBe(false);
    if (!preview.ok) {
      expect(preview.reason).toBe("workspace-root");
      expect(preview.workspaceApps?.length).toBe(2);
    }
  });
});

describe("previewCritiqsInstall and applyCritiqsInstall", () => {
  test("preview returns source, .env.local, and .env.example diffs without touching disk", async () => {
    const dir = makeTempDir();
    createViteReactApp(dir);
    const before = snapshotDirectory(dir);

    const preview = await previewCritiqsInstall({
      folderPath: dir,
      projectId: VALID_PROJECT_ID,
      backendUrl: MOCK_BACKEND_URL,
    });

    const after = snapshotDirectory(dir);
    expect(after).toEqual(before);

    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    expect(preview.frameworkId).toBe("react");
    expect(preview.action).toBe("install");
    expect(preview.diffs.map((d) => d.kind)).toEqual(["source", "env", "env-example"]);
    expect(preview.diffs.map((d) => d.relativePath)).toEqual(["src/main.tsx", ".env.local", ".env.example"]);
    expect(preview.combinedDiff).toContain("--- a/src/main.tsx");
    expect(preview.combinedDiff).toContain("--- /dev/null\n+++ b/.env.local");
    expect(preview.combinedDiff).toContain(`+VITE_CRITIQS_PROJECT_ID=${VALID_PROJECT_ID}`);
    expect(preview.combinedDiff).toContain("--- /dev/null\n+++ b/.env.example");
    expect(preview.installPlan?.needed).toBe(true);
  });

  test("apply writes files, streams injected package install progress, and gets passing doctor checks", async () => {
    const dir = makeTempDir();
    createViteReactApp(dir);
    const events: InstallProgressEvent[] = [];

    const result = await applyCritiqsInstall(
      {
        folderPath: dir,
        projectId: VALID_PROJECT_ID,
        backendUrl: MOCK_BACKEND_URL,
      },
      {
        fetchFn: createPassingDoctorFetch(),
        onProgress: (event) => events.push(event),
        runInstallCommand: async ({ plan, onOutput }) => {
          expect(plan.missingPackages).toEqual(["critiqs-react"]);
          onOutput("stdout", "resolving critiqs-react");
          onOutput("stderr", "peer notice");
          onOutput("stdout", "done");
          return { exitCode: 0, output: "resolving critiqs-react\npeer notice\ndone" };
        },
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.action).toBe("install");
    expect(result.writtenFiles).toEqual([
      join(dir, "src/main.tsx"),
      join(dir, ".env.local"),
      join(dir, ".env.example"),
    ]);
    expect(readFileSync(join(dir, ".env.local"), "utf8")).toContain(
      `VITE_CRITIQS_PROJECT_ID=${VALID_PROJECT_ID}`,
    );
    expect(readFileSync(join(dir, "src/main.tsx"), "utf8")).toContain("critiqs-react");
    expect(result.packageInstall).toEqual({
      attempted: true,
      succeeded: true,
      exitCode: 0,
      output: "resolving critiqs-react\npeer notice\ndone",
    });
    expect(result.doctor?.ok).toBe(true);
    expect(result.doctor?.checks.some((c) => c.name === "Component" && c.status === "pass")).toBe(true);
    expect(result.doctor?.checks.some((c) => c.name === "Backend" && c.status === "pass")).toBe(true);
    expect(result.doctor?.checks.some((c) => c.name === "Project" && c.status === "pass")).toBe(true);

    const stages = events.filter((e) => e.kind === "stage").map((e) => e.stage);
    expect(stages).toEqual([
      "validating",
      "writing-files",
      "installing-packages",
      "running-doctor",
      "complete",
    ]);
    expect(events.filter((e) => e.kind === "output").map((e) => `${e.stream}:${e.line}`)).toEqual([
      "stdout:resolving critiqs-react",
      "stderr:peer notice",
      "stdout:done",
    ]);
    expect(events.at(-1)).toMatchObject({ kind: "done", ok: true });
  });

  test("streams real harmless subprocess output via runPackageInstallCommand", async () => {
    const dir = makeTempDir();
    const lines: { stream: "stdout" | "stderr"; line: string }[] = [];
    const result = await runPackageInstallCommand({
      plan: {
        ecosystem: "npm",
        packageManager: "npm",
        command: process.execPath,
        args: [
          "-e",
          "process.stdout.write('part1 '); setTimeout(() => { process.stdout.write('installed ok\\nfinal-partial'); process.stderr.write('warn line\\n'); }, 15);",
        ],
        cwd: dir,
        displayCommand: "node -e ...",
        missingPackages: ["critiqs-react"],
        needed: true,
      },
      env: process.env,
      onOutput: (stream, line) => lines.push({ stream, line }),
    });

    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("part1 installed ok");
    expect(result.output).toContain("final-partial");
    expect(lines).toContainEqual({ stream: "stdout", line: "part1 installed ok" });
    expect(lines).toContainEqual({ stream: "stdout", line: "final-partial" });
    expect(lines).toContainEqual({ stream: "stderr", line: "warn line" });
  });

  test("reports package install failure without running doctor", async () => {
    const dir = makeTempDir();
    createViteReactApp(dir);
    let doctorCalled = false;
    const result = await applyCritiqsInstall(
      { folderPath: dir, projectId: VALID_PROJECT_ID },
      {
        fetchFn: makeMockFetch(async () => {
          doctorCalled = true;
          return new Response("{}", { status: 500 });
        }),
        runInstallCommand: async ({ onOutput }) => {
          onOutput("stderr", "network offline");
          return { exitCode: 1, output: "network offline" };
        },
      },
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.stage).toBe("installing-packages");
    expect(result.reason).toBe("install-failed");
    expect(result.packageInstall?.succeeded).toBe(false);
    expect(result.packageInstall?.exitCode).toBe(1);
    expect(result.writtenFiles?.length).toBeGreaterThan(0);
    expect(doctorCalled).toBe(false);
  });

  test("handles invalid project ID, missing folder, file path, and unreadable .env", async () => {
    const dir = makeTempDir();
    createViteReactApp(dir);

    const badId = await previewCritiqsInstall({ folderPath: dir, projectId: "BAD-ID!" });
    expect(badId.ok).toBe(false);
    if (!badId.ok) expect(badId.reason).toBe("invalid-project-id");

    const missing = join(dir, "does-not-exist");
    const missingInspection = await inspectProjectFolder(missing, { runDoctor: false });
    expect(missingInspection.exists).toBe(false);
    expect(missingInspection.isDirectory).toBe(false);
    expect(missingInspection.problem).toBeTruthy();

    const missingPreview = await previewCritiqsInstall({ folderPath: missing, projectId: VALID_PROJECT_ID });
    expect(missingPreview.ok).toBe(false);
    if (!missingPreview.ok) expect(missingPreview.reason).toBe("invalid-folder");

    const filePath = join(dir, "package.json");
    const fileInspection = await inspectProjectFolder(filePath, { runDoctor: false });
    expect(fileInspection.exists).toBe(true);
    expect(fileInspection.isDirectory).toBe(false);
    expect(fileInspection.problem).toBeTruthy();

    // Unreadable .env.local check (skip when running as root since chmod 0o000 is bypassed).
    const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
    if (!isRoot) {
      const envDir = makeTempDir();
      createViteReactApp(envDir, { ".env.local": `VITE_CRITIQS_PROJECT_ID=${VALID_PROJECT_ID}\n` });
      chmodSync(join(envDir, ".env.local"), 0o000);
      const unreadable = await previewCritiqsInstall({
        folderPath: envDir,
        projectId: VALID_PROJECT_ID,
      });
      expect(unreadable.ok).toBe(false);
      if (!unreadable.ok) {
        expect(unreadable.reason).toBe("unreadable-env");
      }
    }
  });

  test("produces git-apply-compatible diffs when old file lacks a trailing newline and lines are appended", () => {
    const cases: Array<{ name: string; file: string; original: string; updated: string }> = [
      {
        name: "append with trailing newline",
        file: ".env.local",
        original: "FOO=1",
        updated: "FOO=1\n# c\nCRITIQS=x\n",
      },
      {
        name: "append without trailing newline on either side",
        file: "notes.txt",
        original: "a",
        updated: "a\nb",
      },
    ];

    for (const entry of cases) {
      const repo = makeTempDir("critiqs-diff-apply-");
      writeFileSync(join(repo, entry.file), entry.original, "utf8");
      const init = Bun.spawnSync(["git", "init", "-q"], { cwd: repo });
      expect(init.exitCode).toBe(0);

      const diff = buildUnifiedFileDiff({
        filePath: join(repo, entry.file),
        relativePath: entry.file,
        original: entry.original,
        updated: entry.updated,
        kind: "env",
      });
      expect(diff.unifiedDiff).toContain("\\ No newline at end of file");

      const patchPath = join(repo, "change.patch");
      writeFileSync(patchPath, `${diff.unifiedDiff}\n`, "utf8");
      const check = Bun.spawnSync(["git", "apply", "--check", patchPath], { cwd: repo });
      expect([entry.name, check.exitCode, check.stderr.toString()]).toEqual([entry.name, 0, ""]);
      const apply = Bun.spawnSync(["git", "apply", patchPath], { cwd: repo });
      expect([entry.name, apply.exitCode, apply.stderr.toString()]).toEqual([entry.name, 0, ""]);
      expect(readFileSync(join(repo, entry.file), "utf8")).toBe(entry.updated);
    }
  });

  test("removes the stale package install step from nextSteps after a successful package install", async () => {
    const installedDir = makeTempDir("critiqs-nextsteps-installed-");
    createViteReactApp(installedDir);
    const installed = await applyCritiqsInstall(
      { folderPath: installedDir, projectId: VALID_PROJECT_ID, backendUrl: MOCK_BACKEND_URL },
      {
        fetchFn: createPassingDoctorFetch(),
        runInstallCommand: async () => ({ exitCode: 0, output: "added critiqs-react\n" }),
      },
    );
    expect(installed.ok).toBe(true);
    if (installed.ok) {
      expect(installed.packageInstall.attempted).toBe(true);
      expect(installed.packageInstall.succeeded).toBe(true);
      expect(installed.nextSteps.some((step) => step.includes("critiqs-react"))).toBe(false);
    }

    const skippedDir = makeTempDir("critiqs-nextsteps-skipped-");
    createViteReactApp(skippedDir);
    const skipped = await applyCritiqsInstall(
      {
        folderPath: skippedDir,
        projectId: VALID_PROJECT_ID,
        backendUrl: MOCK_BACKEND_URL,
        installPackages: false,
      },
      { fetchFn: createPassingDoctorFetch() },
    );
    expect(skipped.ok).toBe(true);
    if (skipped.ok) {
      expect(skipped.packageInstall.attempted).toBe(false);
      expect(skipped.nextSteps.some((step) => step.includes("Install critiqs-react"))).toBe(true);
    }
  });

  test("plans pip installs through project .venv or venv Python when present", () => {
    const dotVenvDir = makeTempDir("critiqs-dotvenv-");
    writeFiles(dotVenvDir, {
      "requirements.txt": "django>=5.0\n",
      "manage.py": "import os\n",
      ".venv/bin/python3": "#!/bin/sh\n",
    });
    const dotVenvPlan = planPackageInstall(dotVenvDir, getAdapter("django"));
    expect(dotVenvPlan?.command).toBe(join(dotVenvDir, ".venv/bin/python3"));
    expect(dotVenvPlan?.args).toEqual(["-m", "pip", "install", "django-critiqs"]);
    expect(dotVenvPlan?.displayCommand).toBe(".venv/bin/python3 -m pip install django-critiqs");

    const plainVenvDir = makeTempDir("critiqs-venv-");
    writeFiles(plainVenvDir, {
      "requirements.txt": "flask>=3.0\n",
      "app.py": "from flask import Flask\n",
      "venv/bin/python": "#!/bin/sh\n",
    });
    const plainVenvPlan = planPackageInstall(plainVenvDir, getAdapter("flask"));
    expect(plainVenvPlan?.command).toBe(join(plainVenvDir, "venv/bin/python"));
    expect(plainVenvPlan?.args).toEqual(["-m", "pip", "install", "flask-critiqs"]);
    expect(plainVenvPlan?.displayCommand).toBe("venv/bin/python -m pip install flask-critiqs");
  });

  test("extracts PATH cleanly between markers from an interactive login shell with banner noise", () => {
    const dir = makeTempDir("critiqs-fake-shell-");
    const fakeShell = join(dir, "fake-shell.sh");
    writeFileSync(
      fakeShell,
      [
        "#!/bin/sh",
        'printf "MOTD banner line\\n"',
        'if [ "$1" = "-ilc" ]; then',
        '  PATH="/fake/nvm/bin:$PATH"',
        '  export PATH',
        '  eval "$2"',
        "  exit 0",
        "fi",
        "exit 1",
        "",
      ].join("\n"),
      "utf8",
    );
    chmodSync(fakeShell, 0o755);

    resetLoginShellPathCache();
    const resolved = resolveLoginShellPath({
      platform: "linux",
      home: dir,
      bypassCache: true,
      env: { SHELL: fakeShell, PATH: "/usr/bin:/bin", HOME: dir },
    });
    expect(resolved.split(":")).toContain("/fake/nvm/bin");
    expect(resolved).not.toContain("MOTD");
    expect(resolved).not.toContain("__CDW_PATH_");
  });

  test("terminates a slow interactive login shell probe within timeout using SIGKILL and does not cache timeouts", () => {
    const dir = makeTempDir("critiqs-slow-shell-");
    writeFileSync(join(dir, ".bash_profile"), "sleep 8\n", "utf8");
    const bashPath = existsSync("/bin/bash") ? "/bin/bash" : "/usr/bin/bash";
    if (!existsSync(bashPath)) return;

    resetLoginShellPathCache();
    const start = Date.now();
    const resolved = resolveLoginShellPath({
      platform: "linux",
      home: dir,
      timeoutMs: 300,
      env: { SHELL: bashPath, PATH: "/usr/bin:/bin", HOME: dir },
    });
    const elapsedMs = Date.now() - start;

    expect(elapsedMs).toBeLessThan(2000);
    expect(resolved.split(":")).toContain("/usr/bin");

    // Because the timed-out probe is not cached, fixing the slow profile lets
    // the next call pick up the profile PATH without resetting the cache.
    writeFileSync(join(dir, ".bash_profile"), 'export PATH="/recovered/after/timeout:$PATH"\n', "utf8");
    const recovered = resolveLoginShellPath({
      platform: "linux",
      home: dir,
      timeoutMs: 1000,
      env: { SHELL: bashPath, PATH: "/usr/bin:/bin", HOME: dir },
    });
    expect(recovered.split(":")).toContain("/recovered/after/timeout");
  });

  test("falls back to -lc when interactive startup times out and preserves marked PATH when a background job holds stdout", () => {
    const bashPath = existsSync("/bin/bash") ? "/bin/bash" : "/usr/bin/bash";
    if (!existsSync(bashPath)) return;

    // 1) Interactive branch (-ilc) is slow while non-interactive login (-lc) exports PATH quickly.
    const slowInteractiveDir = makeTempDir("critiqs-slow-interactive-");
    writeFileSync(
      join(slowInteractiveDir, ".bash_profile"),
      [
        'export PATH="/custom/profile/bin:$PATH"',
        'case "$-" in *i*) sleep 6 ;; esac',
        "",
      ].join("\n"),
      "utf8",
    );
    resetLoginShellPathCache();
    const fallbackStart = Date.now();
    const fallbackResolved = resolveLoginShellPath({
      platform: "linux",
      home: slowInteractiveDir,
      timeoutMs: 300,
      bypassCache: true,
      env: { SHELL: bashPath, PATH: "/usr/bin:/bin", HOME: slowInteractiveDir },
    });
    expect(Date.now() - fallbackStart).toBeLessThan(2000);
    expect(fallbackResolved.split(":")).toContain("/custom/profile/bin");

    // 2) Startup file leaves a background job holding stdout open after the shell prints the marked PATH.
    const bgJobDir = makeTempDir("critiqs-bg-job-");
    writeFileSync(
      join(bgJobDir, ".bash_profile"),
      [
        'export PATH="/custom/bgjob/bin:$PATH"',
        "sleep 6 &",
        "",
      ].join("\n"),
      "utf8",
    );
    resetLoginShellPathCache();
    const bgStart = Date.now();
    const bgResolved = resolveLoginShellPath({
      platform: "linux",
      home: bgJobDir,
      timeoutMs: 300,
      bypassCache: true,
      env: { SHELL: bashPath, PATH: "/usr/bin:/bin", HOME: bgJobDir },
    });
    expect(Date.now() - bgStart).toBeLessThan(2000);
    expect(bgResolved.split(":")).toContain("/custom/bgjob/bin");
  });

  test("keeps a requirements reminder after pip install on Django while dropping it after uv add", async () => {
    const pipDir = makeTempDir("critiqs-django-pip-next-");
    writeFiles(pipDir, {
      "manage.py":
        'import os\nfrom django.core.management import execute_from_command_line\nos.environ.setdefault("DJANGO_SETTINGS_MODULE", "demo.settings")\n',
      "requirements.txt": "Django==5.2\n",
      "demo/__init__.py": "",
      "demo/settings.py": 'INSTALLED_APPS = [\n    "django.contrib.staticfiles",\n]\nTEMPLATES = [{"DIRS": ["templates"]}]\n',
      "templates/base.html": "<!doctype html><html><body></body></html>\n",
    });

    const pipResult = await applyCritiqsInstall(
      { folderPath: pipDir, projectId: VALID_PROJECT_ID, backendUrl: MOCK_BACKEND_URL },
      {
        fetchFn: createPassingDoctorFetch(),
        runInstallCommand: async () => ({ exitCode: 0, output: "Successfully installed django-critiqs\n" }),
      },
    );
    expect(pipResult.ok).toBe(true);
    if (pipResult.ok) {
      expect(pipResult.installPlan?.packageManager).toBe("pip");
      expect(pipResult.nextSteps.some((step) => step.includes("Add django-critiqs to the app's requirements"))).toBe(true);
      expect(pipResult.nextSteps.some((step) => step.includes("pip install django-critiqs"))).toBe(false);
    }

    const uvDir = makeTempDir("critiqs-django-uv-next-");
    writeFiles(uvDir, {
      "manage.py":
        'import os\nfrom django.core.management import execute_from_command_line\nos.environ.setdefault("DJANGO_SETTINGS_MODULE", "demo.settings")\n',
      "pyproject.toml": '[project]\nname = "demo"\ndependencies = ["django>=5.0"]\n\n[tool.uv]\n',
      "uv.lock": "version = 1\n",
      "demo/__init__.py": "",
      "demo/settings.py": 'INSTALLED_APPS = [\n    "django.contrib.staticfiles",\n]\nTEMPLATES = [{"DIRS": ["templates"]}]\n',
      "templates/base.html": "<!doctype html><html><body></body></html>\n",
    });

    const uvResult = await applyCritiqsInstall(
      { folderPath: uvDir, projectId: VALID_PROJECT_ID, backendUrl: MOCK_BACKEND_URL },
      {
        fetchFn: createPassingDoctorFetch(),
        runInstallCommand: async () => ({ exitCode: 0, output: "Added django-critiqs\n" }),
      },
    );
    expect(uvResult.ok).toBe(true);
    if (uvResult.ok) {
      expect(uvResult.installPlan?.packageManager).toBe("uv");
      expect(uvResult.nextSteps.some((step) => step.includes("django-critiqs"))).toBe(false);
    }
  });
});

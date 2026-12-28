import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { next as nextAdapter } from "../../critiqs/bin/frameworks/next.mjs";
import { react as reactAdapter } from "../../critiqs/bin/frameworks/react.mjs";
import { MAX_PROJECT_NAME_LENGTH } from "../../core/src/project-name.ts";
import {
  type ApplyCritiqsInstallInput,
  type ApplyCritiqsInstallResult,
  type CreateProjectInput,
  type CreateProjectResult,
  isValidCritiqsProjectId,
  type LocalProjectRecord,
  type StarterTemplateId,
} from "../src/client.ts";
import { createProject, generateLocalProjectId } from "../src/create.ts";
import {
  DEFAULT_CRITIQS_VERSION,
  listStarterTemplates,
  renderStarterTemplateFiles,
  slugifyProjectName,
  STARTER_TEMPLATES,
} from "../src/templates.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function fileMap(files: Array<{ relativePath: string; content: string }>): Map<string, string> {
  return new Map(files.map((file) => [file.relativePath, file.content]));
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe("starter templates", () => {
  test("listStarterTemplates returns fresh copies of all 3 templates with accurate metadata", () => {
    const first = listStarterTemplates();
    const second = listStarterTemplates();

    expect(first.map((template) => template.id)).toEqual(["react-vite", "nextjs-app", "plain-html"]);
    expect(first).toEqual([...STARTER_TEMPLATES]);
    expect(first[0]?.requiresInstall).toBe(true);
    expect(first[1]?.requiresInstall).toBe(true);
    expect(first[2]?.requiresInstall).toBe(false);

    first[0]?.filesSummary.push("mutated.txt");
    if (first[0] !== undefined) first[0].name = "Mutated";

    expect(second[0]?.name).toBe("React + Vite");
    expect(second[0]?.filesSummary).not.toContain("mutated.txt");
    expect(STARTER_TEMPLATES[0]?.name).toBe("React + Vite");
  });

  test("slugifyProjectName produces safe npm slugs with fallback", () => {
    expect(slugifyProjectName("My Prototype!")).toBe("my-prototype");
    expect(slugifyProjectName('  <My "App" & Co>  ')).toBe("my-app-co");
    expect(slugifyProjectName("Café Dashboard")).toBe("cafe-dashboard");
    expect(slugifyProjectName("!!!")).toBe("critiqs-prototype");
    expect(slugifyProjectName("")).toBe("critiqs-prototype");
    const longSlug = slugifyProjectName("word-".repeat(30));
    expect(longSlug.length).toBeLessThanOrEqual(64);
    expect(longSlug.endsWith("-")).toBe(false);
  });

  test("renders react-vite template with valid package.json and framework-compatible Critiqs wiring", () => {
    const projectId = generateLocalProjectId();
    const files = renderStarterTemplateFiles({
      templateId: "react-vite",
      projectName: '<My "App" & Co>',
      projectId,
      backendUrl: "https://critiqs.example.com",
    });
    const map = fileMap(files);
    const info = STARTER_TEMPLATES.find((entry) => entry.id === "react-vite");
    expect(files.map((file) => file.relativePath)).toEqual(info?.filesSummary ?? []);

    const pkg = JSON.parse(map.get("package.json") ?? "{}") as {
      name: string;
      scripts: Record<string, string>;
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(pkg.name).toBe("my-app-co");
    expect(pkg.scripts).toEqual({
      dev: "vite",
      build: "vite build",
      typecheck: "tsc --noEmit",
    });
    expect(pkg.dependencies["critiqs-react"]).toBe(`^${DEFAULT_CRITIQS_VERSION}`);
    expect(pkg.dependencies.react).toBeDefined();
    expect(pkg.dependencies["react-dom"]).toBeDefined();
    expect(pkg.devDependencies["@vitejs/plugin-react"]).toBeDefined();
    expect(pkg.devDependencies.vite).toBeDefined();
    expect(pkg.devDependencies.typescript).toBeDefined();

    // Ensure tsconfig.json is strict valid JSON.
    expect(() => JSON.parse(map.get("tsconfig.json") ?? "")).not.toThrow();

    const indexHtml = map.get("index.html") ?? "";
    expect(indexHtml).toContain("<title>&lt;My &quot;App&quot; &amp; Co&gt;</title>");
    expect(indexHtml).not.toContain('<My "App" & Co>');

    const mainTsx = map.get("src/main.tsx") ?? "";
    expect(mainTsx).toContain("<Critiqs");
    expect(mainTsx).toContain("import.meta.env.VITE_CRITIQS_PROJECT_ID");
    expect(mainTsx).toContain("requireProjectId");
    expect(mainTsx).toContain('backend={"https://critiqs.example.com"}');

    const appTsx = map.get("src/App.tsx") ?? "";
    expect(appTsx).toContain('const PROJECT_NAME = "<My \\"App\\" & Co>";');
    expect(appTsx).toContain("data-critiqs-id=");

    expect(map.get("src/vite-env.d.ts")).toContain('/// <reference types="vite/client" />');
    expect(map.get("src/vite-env.d.ts")).toContain("VITE_CRITIQS_PROJECT_ID");
    expect(map.get(".env.local")).toBe(`VITE_CRITIQS_PROJECT_ID=${projectId}\n`);
    expect(map.get(".env.example")).toBe("VITE_CRITIQS_PROJECT_ID=\n");
    expect(map.get(".gitignore")).toContain(".env.local");

    // Prove compatibility with packages/critiqs/bin/frameworks/react.mjs detection.
    const dir = makeTempDir("critiqs-react-detect-");
    for (const file of files) {
      const fullPath = join(dir, file.relativePath);
      mkdirSync(resolve(fullPath, ".."), { recursive: true });
      writeFileSync(fullPath, file.content, "utf8");
    }
    expect(reactAdapter.detect(dir)).toBe(true);
    const usages = reactAdapter.find(dir);
    expect(usages).toHaveLength(1);
    expect(usages[0]?.projectId).toEqual({ kind: "env", variable: "VITE_CRITIQS_PROJECT_ID" });
    expect(usages[0]?.backend).toEqual({ kind: "literal", value: "https://critiqs.example.com" });
    expect(usages[0]?.requireProjectId).toBe(true);
  });

  test("renders nextjs-app template with valid package.json and framework-compatible Server Component layout", () => {
    const projectId = generateLocalProjectId();
    const files = renderStarterTemplateFiles({
      templateId: "nextjs-app",
      projectName: '<Next "Demo" & Co>',
      projectId,
    });
    const map = fileMap(files);
    const info = STARTER_TEMPLATES.find((entry) => entry.id === "nextjs-app");
    expect(files.map((file) => file.relativePath)).toEqual(info?.filesSummary ?? []);

    const pkg = JSON.parse(map.get("package.json") ?? "{}") as {
      name: string;
      scripts: Record<string, string>;
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(pkg.name).toBe("next-demo-co");
    expect(pkg.scripts.dev).toBe("next dev");
    expect(pkg.scripts.build).toBe("next build");
    expect(pkg.scripts.start).toBe("next start");
    expect(pkg.dependencies.next).toBeDefined();
    expect(pkg.dependencies["critiqs-react"]).toBe(`^${DEFAULT_CRITIQS_VERSION}`);
    expect(pkg.devDependencies["@types/node"]).toBeDefined();

    expect(() => JSON.parse(map.get("tsconfig.json") ?? "")).not.toThrow();

    const layout = map.get("app/layout.tsx") ?? "";
    expect(layout).not.toContain('"use client"');
    expect(layout).toContain('title: "<Next \\"Demo\\" & Co>"');
    expect(layout).toContain("<Critiqs");
    expect(layout).toContain("process.env.NEXT_PUBLIC_CRITIQS_PROJECT_ID");
    expect(layout).toContain("requireProjectId");
    expect(layout).not.toContain("backend=");

    const page = map.get("app/page.tsx") ?? "";
    expect(page).toContain('"use client";');
    expect(page).toContain("data-critiqs-id=");

    expect(map.get(".env.local")).toBe(`NEXT_PUBLIC_CRITIQS_PROJECT_ID=${projectId}\n`);
    expect(map.get(".env.example")).toBe("NEXT_PUBLIC_CRITIQS_PROJECT_ID=\n");
    expect(map.get(".gitignore")).toContain(".next");

    // Prove compatibility with packages/critiqs/bin/frameworks/next.mjs detection.
    const dir = makeTempDir("critiqs-next-detect-");
    for (const file of files) {
      const fullPath = join(dir, file.relativePath);
      mkdirSync(resolve(fullPath, ".."), { recursive: true });
      writeFileSync(fullPath, file.content, "utf8");
    }
    expect(nextAdapter.detect(dir)).toBe(true);
    const usages = nextAdapter.find(dir);
    expect(usages).toHaveLength(1);
    expect(usages[0]?.projectId).toEqual({ kind: "env", variable: "NEXT_PUBLIC_CRITIQS_PROJECT_ID" });
    expect(usages[0]?.backend).toBeNull();
    expect(usages[0]?.requireProjectId).toBe(true);
  });

  test("renders plain-html template with pinned script tag, escaped attributes, and optional data-backend", () => {
    const projectId = generateLocalProjectId();
    const withoutBackend = fileMap(
      renderStarterTemplateFiles({
        templateId: "plain-html",
        projectName: '<My "App" & Co>',
        projectId,
      }),
    );
    const html = withoutBackend.get("index.html") ?? "";
    expect(html).toContain(`https://cdn.jsdelivr.net/npm/critiqs@${DEFAULT_CRITIQS_VERSION}/dist/critiqs.js`);
    expect(html).not.toContain("latest");
    expect(html).toContain(`data-project-id="${projectId}"`);
    expect(html).not.toContain("data-backend=");
    expect(html).toContain("<title>&lt;My &quot;App&quot; &amp; Co&gt;</title>");
    expect(html).toContain("<h1>&lt;My &quot;App&quot; &amp; Co&gt;</h1>");
    expect(withoutBackend.get("app.js")).toContain("window.Critiqs?.setContext");

    const withBackend = fileMap(
      renderStarterTemplateFiles({
        templateId: "plain-html",
        projectName: "Custom Backend Demo",
        projectId,
        backendUrl: 'https://critiqs.example.com/api?a=1&b=2',
      }),
    );
    expect(withBackend.get("index.html")).toContain(
      'data-backend="https://critiqs.example.com/api?a=1&amp;b=2"',
    );
  });

  test("rejects invalid critiqsVersion values including latest and semver ranges", () => {
    const projectId = generateLocalProjectId();
    for (const badVersion of ["latest", "^0.8.0", "~0.8.0", "0.8", "", "0.8.0/evil"]) {
      expect(() =>
        renderStarterTemplateFiles({
          templateId: "plain-html",
          projectName: "Bad Version",
          projectId,
          critiqsVersion: badVersion,
        }),
      ).toThrow();
    }

    const prerelease = fileMap(
      renderStarterTemplateFiles({
        templateId: "plain-html",
        projectName: "Prerelease",
        projectId,
        critiqsVersion: "0.9.0-beta.1",
      }),
    );
    expect(prerelease.get("index.html")).toContain("critiqs@0.9.0-beta.1/dist/critiqs.js");
  });
});

describe("generateLocalProjectId", () => {
  test("produces unique p_<32-hex> IDs matching CRITIQS_PROJECT_ID_PATTERN", () => {
    const ids = new Set(Array.from({ length: 20 }, () => generateLocalProjectId()));
    expect(ids.size).toBe(20);
    for (const id of ids) {
      expect(id).toMatch(/^p_[0-9a-f]{32}$/);
      expect(isValidCritiqsProjectId(id)).toBe(true);
    }
  });
});

describe("createProject", () => {
  test("validates all local constraints before calling createCloudProject or writing to disk", async () => {
    const base = makeTempDir("critiqs-validate-");
    const nonEmptyDir = join(base, "non-empty");
    mkdirSync(nonEmptyDir);
    writeFileSync(join(nonEmptyDir, "keep.txt"), "existing content", "utf8");

    const fileInsteadOfDir = join(base, "file.txt");
    writeFileSync(fileInsteadOfDir, "not a directory", "utf8");

    const missingFolder = join(base, "does-not-exist");
    const freshTarget = join(base, "never-created");

    let cloudCalls = 0;
    const createCloudProject = async () => {
      cloudCalls += 1;
      return generateLocalProjectId();
    };

    const cases: Array<{
      input: CreateProjectInput;
      expectedReason: Extract<CreateProjectResult, { ok: false }>["reason"];
      critiqsVersion?: string;
    }> = [
      {
        input: { name: "   ", storage: "cloud", target: { kind: "attach-url", reviewUrl: "https://example.com" } },
        expectedReason: "invalid-name",
      },
      {
        input: {
          name: "a".repeat(MAX_PROJECT_NAME_LENGTH + 1),
          storage: "cloud",
          target: { kind: "attach-url", reviewUrl: "https://example.com" },
        },
        expectedReason: "invalid-name",
      },
      {
        input: { name: "Bad URL", storage: "cloud", target: { kind: "attach-url", reviewUrl: "javascript:alert(1)" } },
        expectedReason: "invalid-url",
      },
      {
        input: { name: "FTP URL", storage: "cloud", target: { kind: "attach-url", reviewUrl: "ftp://example.com" } },
        expectedReason: "invalid-url",
      },
      {
        input: { name: "Empty URL", storage: "cloud", target: { kind: "attach-url", reviewUrl: "   " } },
        expectedReason: "invalid-url",
      },
      {
        input: {
          name: "Bad Backend",
          storage: "cloud",
          backendUrl: "javascript:void(0)",
          target: { kind: "starter-template", templateId: "plain-html", targetDir: freshTarget },
        },
        expectedReason: "invalid-url",
      },
      {
        input: {
          name: "Bad Review URL",
          storage: "cloud",
          reviewUrl: "not-a-url",
          target: { kind: "starter-template", templateId: "plain-html", targetDir: freshTarget },
        },
        expectedReason: "invalid-url",
      },
      {
        input: { name: "Missing Folder", storage: "cloud", target: { kind: "attach-folder", folderPath: missingFolder } },
        expectedReason: "invalid-folder",
      },
      {
        input: { name: "File Folder", storage: "cloud", target: { kind: "attach-folder", folderPath: fileInsteadOfDir } },
        expectedReason: "invalid-folder",
      },
      {
        input: {
          name: "Target Is File",
          storage: "cloud",
          target: { kind: "starter-template", templateId: "plain-html", targetDir: fileInsteadOfDir },
        },
        expectedReason: "invalid-folder",
      },
      {
        input: {
          name: "Non-Empty Dir",
          storage: "cloud",
          target: { kind: "starter-template", templateId: "plain-html", targetDir: nonEmptyDir },
        },
        expectedReason: "non-empty-directory",
      },
      {
        input: {
          name: "Invalid Version",
          storage: "cloud",
          target: { kind: "starter-template", templateId: "plain-html", targetDir: freshTarget },
        },
        expectedReason: "scaffold-failed",
        critiqsVersion: "latest",
      },
    ];

    for (const testCase of cases) {
      const result = await createProject(testCase.input, {
        createCloudProject,
        ...(testCase.critiqsVersion !== undefined ? { critiqsVersion: testCase.critiqsVersion } : {}),
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).toBe(testCase.expectedReason);
        if (testCase.expectedReason === "non-empty-directory") {
          expect(result.needsOverwriteConfirmation).toBe(true);
        }
      }
    }

    expect(cloudCalls).toBe(0);
    expect(existsSync(freshTarget)).toBe(false);
    expect(readFileSync(join(nonEmptyDir, "keep.txt"), "utf8")).toBe("existing content");
    expect(existsSync(join(nonEmptyDir, "index.html"))).toBe(false);

    // Missing createCloudProject callback fails cleanly without touching disk.
    const missingCloudResult = await createProject(
      {
        name: "Cloud Missing",
        storage: "cloud",
        target: { kind: "starter-template", templateId: "plain-html", targetDir: freshTarget },
      },
      {},
    );
    expect(missingCloudResult).toMatchObject({ ok: false, reason: "cloud-error" });
    expect(existsSync(freshTarget)).toBe(false);
  });

  test("creates cloud and local-sqlite attach-url projects", async () => {
    const saved: LocalProjectRecord[] = [];
    const cloudCalls: Array<{ name: string; reviewUrl: string | null; orgId?: string }> = [];

    const cloudResult = await createProject(
      {
        name: "  Staging Preview  ",
        storage: "cloud",
        organizationId: "org_123",
        target: { kind: "attach-url", reviewUrl: "https://staging.example.com/app" },
      },
      {
        now: () => 1700000000000,
        createCloudProject: async (name, reviewUrl, orgId) => {
          cloudCalls.push({ name, reviewUrl, orgId });
          return { projectId: "k1234567890abcdef", reviewUrl: "https://staging.example.com/app/" };
        },
        saveLocalProject: (record) => {
          saved.push(record);
        },
      },
    );

    expect(cloudCalls).toEqual([{ name: "Staging Preview", reviewUrl: "https://staging.example.com/app", orgId: "org_123" }]);
    expect(cloudResult.ok).toBe(true);
    if (cloudResult.ok) {
      expect(cloudResult.project).toEqual({
        projectId: "k1234567890abcdef",
        name: "Staging Preview",
        storage: "cloud",
        organizationId: "org_123",
        folderPath: null,
        reviewUrl: "https://staging.example.com/app/",
        templateId: null,
        critiqsInstalled: false,
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
        devCommand: null,
      });
    }

    const localResult = await createProject(
      {
        name: "Local URL",
        storage: "local-sqlite",
        target: { kind: "attach-url", reviewUrl: "http://127.0.0.1:4173" },
      },
      {
        now: () => 1700000000100,
        saveLocalProject: (record) => {
          saved.push(record);
        },
      },
    );
    expect(localResult.ok).toBe(true);
    if (localResult.ok) {
      expect(isValidCritiqsProjectId(localResult.project.projectId)).toBe(true);
      expect(localResult.project.projectId.startsWith("p_")).toBe(true);
      expect(localResult.project.storage).toBe("local-sqlite");
    }
    expect(saved).toHaveLength(2);
  });

  test("handles cloud creation error and invalid returned ID", async () => {
    const failed = await createProject(
      { name: "Boom", storage: "cloud", target: { kind: "attach-url", reviewUrl: "https://example.com" } },
      {
        createCloudProject: async () => {
          throw new Error("quota exceeded");
        },
      },
    );
    expect(failed).toEqual({ ok: false, reason: "cloud-error", message: "quota exceeded" });

    const invalidId = await createProject(
      { name: "Bad ID", storage: "cloud", target: { kind: "attach-url", reviewUrl: "https://example.com" } },
      { createCloudProject: async () => "NOT-VALID" },
    );
    expect(invalidId.ok).toBe(false);
    if (!invalidId.ok) {
      expect(invalidId.reason).toBe("cloud-error");
    }
  });

  test("attaches existing folder with and without installCritiqs and reports createdProjectId on failure", async () => {
    const folder = makeTempDir("critiqs-attach-folder-");
    const saved: LocalProjectRecord[] = [];

    const plainAttach = await createProject(
      { name: "Existing App", storage: "local-sqlite", target: { kind: "attach-folder", folderPath: folder } },
      {
        detectDevCommand: (cwd) => ({
          kind: "npm-script",
          command: "npm",
          args: ["run", "dev"],
          displayCommand: "npm run dev",
          cwd,
          packageManager: "npm",
        }),
        saveLocalProject: (record) => {
          saved.push(record);
        },
      },
    );
    expect(plainAttach.ok).toBe(true);
    if (plainAttach.ok) {
      expect(plainAttach.project.critiqsInstalled).toBe(false);
      expect(plainAttach.project.devCommand).toBe("npm run dev");
      expect(plainAttach.createdFiles).toEqual([]);
      expect(plainAttach.installResult).toBeNull();
    }

    const receivedInstallInputs: ApplyCritiqsInstallInput[] = [];
    const installOk: ApplyCritiqsInstallResult = {
      ok: true,
      folderPath: folder,
      projectId: "p_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      frameworkId: "react",
      frameworkName: "React",
      action: "install",
      message: "Installed.",
      targetFile: "src/main.tsx",
      targetLine: 1,
      changed: ["src/main.tsx"],
      writtenFiles: [join(folder, "src/main.tsx")],
      installPlan: null,
      packageInstall: { attempted: true, succeeded: true, exitCode: 0, output: "ok" },
      env: null,
      doctor: null,
      nextSteps: [],
    };
    const installed = await createProject(
      {
        name: "Installed App",
        storage: "cloud",
        backendUrl: "https://selfhost.example.com",
        target: { kind: "attach-folder", folderPath: folder, installCritiqs: true, installPackages: true },
      },
      {
        createCloudProject: async () => "p_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        applyInstall: async (input) => {
          receivedInstallInputs.push(input);
          return installOk;
        },
        saveLocalProject: (record) => {
          saved.push(record);
        },
      },
    );
    expect(receivedInstallInputs[0]).toMatchObject({
      folderPath: folder,
      projectId: "p_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      backendUrl: "https://selfhost.example.com",
      installPackages: true,
    });
    expect(installed.ok).toBe(true);
    if (installed.ok) {
      expect(installed.project.critiqsInstalled).toBe(true);
      expect(installed.createdFiles).toEqual([join(folder, "src/main.tsx")]);
      expect(installed.packageInstall).toEqual({ attempted: true, succeeded: true, exitCode: 0, output: "ok" });
    }

    const installFailed = await createProject(
      {
        name: "Failing Install",
        storage: "cloud",
        target: { kind: "attach-folder", folderPath: folder, installCritiqs: true },
      },
      {
        createCloudProject: async () => "p_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        applyInstall: async () => ({
          ok: false,
          folderPath: folder,
          stage: "validating",
          reason: "ambiguous",
          message: "Multiple roots found.",
        }),
      },
    );
    expect(installFailed).toEqual({
      ok: false,
      reason: "install-failed",
      message: "Multiple roots found.",
      createdProjectId: "p_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    });

    const throwingInstaller = await createProject(
      {
        name: "Throwing Installer",
        storage: "cloud",
        target: { kind: "attach-folder", folderPath: folder, installCritiqs: true },
      },
      {
        createCloudProject: async () => "p_cccccccccccccccccccccccccccccccc",
        applyInstall: async () => {
          throw new Error("Installer crashed.");
        },
      },
    );
    expect(throwingInstaller).toEqual({
      ok: false,
      reason: "install-failed",
      message: "Installer crashed.",
      createdProjectId: "p_cccccccccccccccccccccccccccccccc",
    });
    expect(saved).toHaveLength(2);
  });

  test("scaffolds all 3 starter templates to temp dirs, writes .env.local, and saves records", async () => {
    const base = makeTempDir("critiqs-scaffold-");
    const templates: Array<{ id: StarterTemplateId; envKey: string | null }> = [
      { id: "react-vite", envKey: "VITE_CRITIQS_PROJECT_ID" },
      { id: "nextjs-app", envKey: "NEXT_PUBLIC_CRITIQS_PROJECT_ID" },
      { id: "plain-html", envKey: null },
    ];

    const saved: LocalProjectRecord[] = [];
    for (const entry of templates) {
      const targetDir = join(base, entry.id);
      const installCalls: Array<{ command: string; args: string[]; folderPath: string }> = [];
      const result = await createProject(
        {
          name: `Demo ${entry.id}`,
          storage: "local-sqlite",
          target: {
            kind: "starter-template",
            templateId: entry.id,
            targetDir,
            installPackages: true,
          },
        },
        {
          now: () => 1700000000500,
          runPackageInstall: async (call) => {
            installCalls.push({ command: call.command, args: call.args, folderPath: call.folderPath });
            return { exitCode: 0, output: "installed" };
          },
          saveLocalProject: (record) => {
            saved.push(record);
          },
        },
      );

      expect(result.ok).toBe(true);
      if (!result.ok) continue;

      expect(result.project.templateId).toBe(entry.id);
      expect(result.project.critiqsInstalled).toBe(true);
      expect(result.project.folderPath).toBe(targetDir);
      expect(result.createdFiles.length).toBeGreaterThan(0);

      for (const filePath of result.createdFiles) {
        expect(existsSync(filePath)).toBe(true);
      }

      if (entry.envKey !== null) {
        expect(readFileSync(join(targetDir, ".env.local"), "utf8")).toBe(
          `${entry.envKey}=${result.project.projectId}\n`,
        );
        expect(installCalls).toEqual([{ command: "npm", args: ["install"], folderPath: targetDir }]);
        expect(result.packageInstall).toEqual({ attempted: true, succeeded: true, exitCode: 0, output: "installed" });
      } else {
        expect(installCalls).toEqual([]);
        expect(result.packageInstall).toBeNull();
        expect(readFileSync(join(targetDir, "index.html"), "utf8")).toContain(
          `data-project-id="${result.project.projectId}"`,
        );
      }
    }
    expect(saved).toHaveLength(3);
  });

  test("allows scaffolding into non-empty directory only with allowNonEmpty: true and preserves unrelated files", async () => {
    const targetDir = makeTempDir("critiqs-allow-nonempty-");
    writeFileSync(join(targetDir, "notes.txt"), "do not delete", "utf8");

    const blocked = await createProject({
      name: "Overwrite Check",
      storage: "local-sqlite",
      target: { kind: "starter-template", templateId: "plain-html", targetDir },
    });
    expect(blocked).toMatchObject({
      ok: false,
      reason: "non-empty-directory",
      needsOverwriteConfirmation: true,
    });
    expect(existsSync(join(targetDir, "index.html"))).toBe(false);

    const allowed = await createProject({
      name: "Overwrite Check",
      storage: "local-sqlite",
      target: { kind: "starter-template", templateId: "plain-html", targetDir, allowNonEmpty: true },
    });
    expect(allowed.ok).toBe(true);
    expect(readFileSync(join(targetDir, "notes.txt"), "utf8")).toBe("do not delete");
    expect(existsSync(join(targetDir, "index.html"))).toBe(true);
  });

  test("keeps scaffolded project and record when package install fails", async () => {
    const targetDir = join(makeTempDir("critiqs-install-fail-"), "app");
    const saved: LocalProjectRecord[] = [];
    const result = await createProject(
      {
        name: "Install Failure Demo",
        storage: "cloud",
        target: {
          kind: "starter-template",
          templateId: "react-vite",
          targetDir,
          installPackages: true,
        },
      },
      {
        createCloudProject: async () => "p_dddddddddddddddddddddddddddddddd",
        runPackageInstall: async () => ({ exitCode: 1, output: "network unavailable" }),
        saveLocalProject: (record) => {
          saved.push(record);
        },
      },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.project.projectId).toBe("p_dddddddddddddddddddddddddddddddd");
      expect(result.packageInstall).toEqual({
        attempted: true,
        succeeded: false,
        exitCode: 1,
        output: "network unavailable",
      });
    }
    expect(existsSync(join(targetDir, "package.json"))).toBe(true);
    expect(saved).toHaveLength(1);
  });

  test("refuses cloud attach-and-install on a workspace root before calling createCloudProject", async () => {
    const root = makeTempDir("critiqs-create-ws-");
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ name: "mono", private: true, workspaces: ["apps/*"] }),
      "utf8",
    );
    const webDir = join(root, "apps", "web");
    mkdirSync(join(webDir, "src"), { recursive: true });
    writeFileSync(
      join(webDir, "package.json"),
      JSON.stringify({
        name: "web",
        dependencies: { react: "^19.0.0", "react-dom": "^19.0.0" },
        devDependencies: { vite: "^6.0.0" },
      }),
      "utf8",
    );
    writeFileSync(join(webDir, "vite.config.ts"), "export default {};\n", "utf8");
    writeFileSync(
      join(webDir, "src", "main.tsx"),
      'import { createRoot } from "react-dom/client";\ncreateRoot(document.getElementById("root")!).render(<div />);\n',
      "utf8",
    );

    let cloudCalls = 0;
    const result = await createProject(
      {
        name: "Mono Root",
        storage: "cloud",
        target: { kind: "attach-folder", folderPath: root, installCritiqs: true },
      },
      {
        createCloudProject: async () => {
          cloudCalls++;
          return "p_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
        },
      },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("install-failed");
      expect(result.createdProjectId).toBeUndefined();
    }
    expect(cloudCalls).toBe(0);
  });

  test("keeps cloud attach-folder project record when package install fails after writing files", async () => {
    const folder = makeTempDir("critiqs-attach-pkg-fail-");
    const saved: LocalProjectRecord[] = [];
    const result = await createProject(
      {
        name: "Attach Package Failure",
        storage: "cloud",
        target: {
          kind: "attach-folder",
          folderPath: folder,
          installCritiqs: true,
          installPackages: true,
        },
      },
      {
        createCloudProject: async () => "p_ffffffffffffffffffffffffffffffff",
        previewInstall: async () => ({
          ok: true,
          folderPath: folder,
          projectId: "p_00000000000000000000000000000000",
          frameworkId: "react",
          frameworkName: "React",
          action: "install",
          message: "Would add Critiqs.",
          targetFile: join(folder, "src/main.tsx"),
          targetLine: 1,
          changed: ["projectId"],
          diffs: [],
          combinedDiff: "",
          installPlan: null,
          env: null,
          nextSteps: [],
        }),
        applyInstall: async () => ({
          ok: false,
          folderPath: folder,
          stage: "installing-packages",
          reason: "install-failed",
          message: "Package install failed (npm install critiqs-react, exit code 1).",
          writtenFiles: [join(folder, "src/main.tsx")],
          packageInstall: {
            attempted: true,
            succeeded: false,
            exitCode: 1,
            output: "network offline",
          },
          doctor: null,
        }),
        saveLocalProject: (record) => {
          saved.push(record);
        },
      },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.project.projectId).toBe("p_ffffffffffffffffffffffffffffffff");
      expect(result.project.critiqsInstalled).toBe(true);
      expect(result.packageInstall).toEqual({
        attempted: true,
        succeeded: false,
        exitCode: 1,
        output: "network offline",
      });
    }
    expect(saved).toHaveLength(1);
  });

  test("refuses to overwrite through pre-existing symlinks when allowNonEmpty is true", async () => {
    const outer = makeTempDir("critiqs-symlink-outer-");
    const targetDir = join(outer, "app");
    const outsideFile = join(outer, "outside.txt");
    mkdirSync(targetDir, { recursive: true });
    writeFileSync(outsideFile, "ORIGINAL_OUTSIDE_CONTENT", "utf8");
    symlinkSync(outsideFile, join(targetDir, "index.html"));

    const result = await createProject({
      name: "Symlink Escape Test",
      storage: "local-sqlite",
      target: {
        kind: "starter-template",
        templateId: "plain-html",
        targetDir,
        allowNonEmpty: true,
        installPackages: false,
      },
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("path-traversal");
    }
    expect(readFileSync(outsideFile, "utf8")).toBe("ORIGINAL_OUTSIDE_CONTENT");
  });
});

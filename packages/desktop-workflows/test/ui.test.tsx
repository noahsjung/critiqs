import { afterEach, describe, expect, test } from "bun:test";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type {
  ApplyCritiqsInstallInput,
  ApplyCritiqsInstallResult,
  CreateProjectInput,
  CreateProjectResult,
  DesktopWorkflowClient,
  DevServerEvent,
  DevServerLogLine,
  DevServerState,
  InstallProgressEvent,
  LocalProjectRecord,
  OrganizationOption,
  PreviewCritiqsInstallInput,
  PreviewCritiqsInstallResult,
  ProjectInspection,
  StarterTemplateInfo,
} from "../src/client.ts";
import {
  CreateProjectWizard,
  DevServerDrawer,
  InstallCritiqsWizard,
} from "../src/ui/index.ts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mountedRoots: Root[] = [];

afterEach(async () => {
  while (mountedRoots.length > 0) {
    const root = mountedRoots.pop()!;
    await act(async () => {
      root.unmount();
    });
  }
});

async function render(node: ReactNode): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mountedRoots.push(root);
  await act(async () => {
    root.render(node);
  });
  await flush();
  return container;
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function click(element: Element) {
  await act(async () => {
    (element as HTMLElement).click();
  });
  await flush();
}

async function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function setSelectValue(select: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function getButton(container: HTMLElement, label: string): HTMLButtonElement {
  const buttons = [...container.querySelectorAll("button")];
  const found = buttons.find((button) => button.textContent?.trim() === label);
  if (!found) {
    throw new Error(`Button "${label}" not found. Present: ${buttons.map((b) => b.textContent?.trim()).join(", ")}`);
  }
  return found;
}

function findInputByLabel(container: HTMLElement, labelText: string): HTMLInputElement {
  const labels = [...container.querySelectorAll("label")];
  const label = labels.find((item) => item.textContent?.trim() === labelText);
  if (!label || !label.htmlFor) {
    throw new Error(`Label "${labelText}" not found.`);
  }
  const input = container.querySelector<HTMLInputElement>(`#${CSS.escape(label.htmlFor)}`);
  if (!input) {
    throw new Error(`Input for label "${labelText}" (#${label.htmlFor}) not found.`);
  }
  return input;
}

const TEMPLATES: StarterTemplateInfo[] = [
  {
    id: "react-vite",
    name: "React + Vite",
    tagline: "Fast single-page React prototype.",
    frameworkLabel: "React",
    defaultDevCommand: "npm run dev",
    requiresInstall: true,
    filesSummary: ["index.html", "src/main.tsx"],
  },
  {
    id: "nextjs-app",
    name: "Next.js App Router",
    tagline: "Multi-page App Router prototype.",
    frameworkLabel: "Next.js",
    defaultDevCommand: "npm run dev",
    requiresInstall: true,
    filesSummary: ["app/layout.tsx", "app/page.tsx"],
  },
  {
    id: "plain-html",
    name: "Plain HTML",
    tagline: "Zero-build HTML prototype.",
    frameworkLabel: "HTML",
    defaultDevCommand: "static",
    requiresInstall: false,
    filesSummary: ["index.html"],
  },
];

const ORGANIZATIONS: OrganizationOption[] = [
  { id: "org_acme", name: "Acme Design", role: "admin", plan: "pro" },
  { id: "org_beta", name: "Beta Studio", role: "member", plan: "free" },
];

function createStubClient(overrides: Partial<DesktopWorkflowClient> = {}): DesktopWorkflowClient {
  return {
    async inspectProjectFolder(folderPath): Promise<ProjectInspection> {
      return {
        folderPath,
        exists: true,
        isDirectory: true,
        projectName: "demo",
        workspaceApps: [],
        frameworkId: "react",
        frameworkName: "React",
        frameworkDetected: true,
        ecosystem: "npm",
        packageManager: "bun",
        wiringMode: "env",
        envVariable: "VITE_CRITIQS_PROJECT_ID",
        envFile: ".env.local",
        existingWiring: [],
        existingProjectId: null,
        existingBackendUrl: null,
        installPlan: {
          ecosystem: "npm",
          packageManager: "bun",
          command: "bun",
          args: ["add", "critiqs-react"],
          cwd: folderPath,
          displayCommand: "bun add critiqs-react",
          missingPackages: ["critiqs-react"],
          needed: true,
        },
        problem: null,
        doctor: null,
      };
    },
    async previewCritiqsInstall(input: PreviewCritiqsInstallInput): Promise<PreviewCritiqsInstallResult> {
      return {
        ok: true,
        folderPath: input.folderPath,
        projectId: input.projectId,
        frameworkId: "react",
        frameworkName: "React",
        action: "install",
        message: "Ready to wire Critiqs into src/main.tsx.",
        targetFile: `${input.folderPath}/src/main.tsx`,
        targetLine: 1,
        changed: ["src/main.tsx"],
        diffs: [
          {
            filePath: `${input.folderPath}/src/main.tsx`,
            relativePath: "src/main.tsx",
            isNewFile: false,
            unifiedDiff: [
              "--- a/src/main.tsx",
              "+++ b/src/main.tsx",
              "@@ -1,2 +1,3 @@",
              '-render(<App />);',
              '+import { Critiqs } from "critiqs-react";',
              '+render(<><App /><Critiqs projectId={import.meta.env.VITE_CRITIQS_PROJECT_ID} /></>);',
            ].join("\n"),
            additions: 2,
            deletions: 1,
            kind: "source",
          },
        ],
        combinedDiff: "",
        installPlan: {
          ecosystem: "npm",
          packageManager: "bun",
          command: "bun",
          args: ["add", "critiqs-react"],
          cwd: input.folderPath,
          displayCommand: "bun add critiqs-react",
          missingPackages: ["critiqs-react"],
          needed: true,
        },
        env: {
          name: "VITE_CRITIQS_PROJECT_ID",
          file: ".env.local",
          advice: "Commit .env.example instead of .env.local.",
          changed: true,
        },
        nextSteps: ["Restart your dev server."],
      };
    },
    async applyCritiqsInstall(
      input: ApplyCritiqsInstallInput,
      onProgress?: (event: InstallProgressEvent) => void,
    ): Promise<ApplyCritiqsInstallResult> {
      onProgress?.({ kind: "stage", stage: "validating", message: "Checking files", timestamp: 1000 });
      onProgress?.({ kind: "stage", stage: "writing-files", message: "Writing src/main.tsx", timestamp: 1010 });
      onProgress?.({ kind: "output", stream: "stdout", line: "bun add critiqs-react", timestamp: 1020 });
      onProgress?.({ kind: "output", stream: "stderr", line: "peer dep notice", timestamp: 1030 });
      onProgress?.({ kind: "stage", stage: "installing-packages", message: "Installing packages", timestamp: 1040 });
      onProgress?.({ kind: "stage", stage: "running-doctor", message: "Running doctor checks", timestamp: 1050 });
      onProgress?.({ kind: "done", ok: true, message: "Critiqs installed.", timestamp: 1060 });
      return {
        ok: true,
        folderPath: input.folderPath,
        projectId: input.projectId,
        frameworkId: "react",
        frameworkName: "React",
        action: "install",
        message: "Critiqs installed in src/main.tsx.",
        targetFile: `${input.folderPath}/src/main.tsx`,
        targetLine: 1,
        changed: ["src/main.tsx"],
        writtenFiles: ["src/main.tsx", ".env.local"],
        installPlan: null,
        packageInstall: {
          attempted: true,
          succeeded: true,
          exitCode: 0,
          output: "installed",
        },
        env: null,
        doctor: {
          ok: true,
          note: "All local configuration checks completed.",
          checks: [
            {
              status: "pass",
              name: "Critiqs mount",
              detail: "Found in src/main.tsx:2",
              stage: "code",
              basis: "configuration",
            },
            {
              status: "warn",
              name: "Dev server",
              detail: "Restart to pick up .env.local",
              stage: "service",
              basis: "observed",
            },
            {
              status: "fail",
              name: "Backend reachability",
              detail: "Offline in sandbox",
              stage: "project",
              basis: "observed",
            },
            {
              status: "info",
              name: "Reviewers",
              detail: "No reviewers invited yet",
              stage: "reviewers",
              basis: "configuration",
            },
          ],
        },
        nextSteps: ["Restart your dev server.", "Open your app and leave a comment."],
      };
    },
    async listStarterTemplates() {
      return TEMPLATES;
    },
    async createProject(input: CreateProjectInput): Promise<CreateProjectResult> {
      const project: LocalProjectRecord = {
        projectId: "p_0123456789abcdef0123456789abcdef",
        name: input.name,
        storage: input.storage,
        organizationId: input.organizationId ?? null,
        folderPath:
          input.target.kind === "attach-folder"
            ? input.target.folderPath
            : input.target.kind === "starter-template"
              ? input.target.targetDir
              : null,
        reviewUrl: input.target.kind === "attach-url" ? input.target.reviewUrl : (input.reviewUrl ?? null),
        templateId: input.target.kind === "starter-template" ? input.target.templateId : null,
        critiqsInstalled: true,
        createdAt: 1000,
        updatedAt: 1000,
        devCommand: "npm run dev",
      };
      return {
        ok: true,
        project,
        createdFiles: ["index.html"],
        installResult: null,
        packageInstall: {
          attempted: true,
          succeeded: true,
          exitCode: 0,
          output: "",
        },
      };
    },
    async detectDevServer(folderPath) {
      return {
        kind: "npm-script",
        command: "bun",
        args: ["run", "dev"],
        displayCommand: "bun run dev",
        cwd: folderPath,
        packageManager: "bun",
      };
    },
    async startDevServer(input): Promise<DevServerState> {
      return {
        sessionId: input.sessionId,
        folderPath: input.folderPath,
        status: "starting",
        url: null,
        pid: 4242,
        command: {
          kind: input.customCommand ? "custom" : "npm-script",
          command: "bun",
          args: ["run", "dev"],
          displayCommand: input.customCommand ?? "bun run dev",
          cwd: input.folderPath,
          packageManager: "bun",
        },
        exitCode: null,
        signal: null,
        error: null,
        startedAt: 2000,
        stoppedAt: null,
      };
    },
    async stopDevServer(sessionId): Promise<DevServerState> {
      return {
        sessionId,
        folderPath: "/repo/app",
        status: "stopped",
        url: null,
        pid: null,
        command: null,
        exitCode: 0,
        signal: null,
        error: null,
        startedAt: 2000,
        stoppedAt: 3000,
      };
    },
    async restartDevServer(sessionId): Promise<DevServerState> {
      return {
        sessionId,
        folderPath: "/repo/app",
        status: "starting",
        url: null,
        pid: 4243,
        command: null,
        exitCode: null,
        signal: null,
        error: null,
        startedAt: 3100,
        stoppedAt: null,
      };
    },
    async getDevServerState() {
      return null;
    },
    async getDevServerLogs() {
      return [];
    },
    subscribeDevServer() {
      return () => {};
    },
    ...overrides,
  };
}

describe("InstallCritiqsWizard", () => {
  test("picks workspace root, selects sub-app, previews diff, streams install, and shows doctor checks", async () => {
    const inspectedPaths: string[] = [];
    const applyInputs: ApplyCritiqsInstallInput[] = [];
    const completedProjectIds: string[] = [];
    let closed = false;
    let emitDeferredResolve: ((value: ApplyCritiqsInstallResult) => void) | null = null;
    let capturedProgress: ((event: InstallProgressEvent) => void) | undefined;

    const base = createStubClient();
    const client = createStubClient({
      async pickFolder() {
        return "/repo/monorepo";
      },
      async inspectProjectFolder(folderPath) {
        inspectedPaths.push(folderPath);
        if (folderPath === "/repo/monorepo") {
          return {
            ...(await base.inspectProjectFolder(folderPath)),
            workspaceApps: [
              {
                folderPath: "/repo/monorepo/apps/web",
                relativePath: "apps/web",
                name: "web",
                frameworkId: "react",
                frameworkName: "React",
                hasCritiqs: false,
                existingProjectId: null,
              },
              {
                folderPath: "/repo/monorepo/apps/docs",
                relativePath: "apps/docs",
                name: "docs",
                frameworkId: "astro",
                frameworkName: "Astro",
                hasCritiqs: true,
                existingProjectId: "p_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
              },
            ],
            frameworkDetected: false,
            frameworkName: null,
            installPlan: null,
          };
        }
        return base.inspectProjectFolder(folderPath);
      },
      async applyCritiqsInstall(input, onProgress) {
        applyInputs.push(input);
        capturedProgress = onProgress;
        return await new Promise<ApplyCritiqsInstallResult>((resolve) => {
          emitDeferredResolve = resolve;
        });
      },
    });

    const container = await render(
      <InstallCritiqsWizard
        client={client}
        projectId="p_0123456789abcdef0123456789abcdef"
        onComplete={(result) => {
          completedProjectIds.push(result.projectId);
        }}
        onClose={() => {
          closed = true;
        }}
      />,
    );

    expect(container.querySelector("style[data-critiqs-desktop-workflows]") !== null).toBe(true);
    expect(container.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("Step 1 of 4");

    await click(getButton(container, "Choose folder"));
    expect(inspectedPaths.length).toBe(1);
    expect(inspectedPaths[0]).toBe("/repo/monorepo");
    expect(container.textContent).toContain("Workspace apps");
    expect(container.textContent).toContain("apps/web");
    expect(container.textContent).toContain("Critiqs installed");
    expect(getButton(container, "Preview changes").disabled).toBe(true);

    const webRow = [...container.querySelectorAll<HTMLButtonElement>("button.cdw-nav-row")].find((btn) =>
      btn.textContent?.includes("apps/web"),
    )!;
    await click(webRow);

    expect(inspectedPaths[1]).toBe("/repo/monorepo/apps/web");
    expect(container.textContent).toContain("React");
    expect(container.textContent).toContain("bun");
    expect(container.textContent).toContain("VITE_CRITIQS_PROJECT_ID");
    expect(container.textContent).toContain("critiqs-react");

    await click(getButton(container, "Preview changes"));
    expect(container.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("Step 2 of 4");
    expect(container.textContent).toContain("src/main.tsx");
    expect(container.textContent).toContain("+2");
    expect(container.textContent).toContain("-1");
    expect(container.querySelector(".cdw-diff-add") !== null).toBe(true);
    expect(container.querySelector(".cdw-diff-del") !== null).toBe(true);
    expect(container.querySelector(".cdw-diff-hunk") !== null).toBe(true);
    expect(container.textContent).toContain("bun add critiqs-react");

    const pkgSwitch = container.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(pkgSwitch.getAttribute("aria-checked")).toBe("true");

    await click(getButton(container, "Install Critiqs"));
    expect(container.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("Step 3 of 4");

    await act(async () => {
      capturedProgress?.({
        kind: "stage",
        stage: "installing-packages",
        message: "Running bun add critiqs-react",
        timestamp: 1000,
      });
      capturedProgress?.({
        kind: "output",
        stream: "stdout",
        line: "Installed critiqs-react@0.8.0",
        timestamp: 1010,
      });
    });

    const logEl = container.querySelector('[role="log"]')!;
    expect(logEl.textContent).toContain("Installed critiqs-react@0.8.0");

    const finalResult = await base.applyCritiqsInstall(applyInputs[0]!);
    await act(async () => {
      emitDeferredResolve?.(finalResult);
    });
    await flush();

    expect(container.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("Step 4 of 4");
    expect(container.textContent).toContain("Critiqs mount");
    expect(container.textContent).toContain("Pass");
    expect(container.textContent).toContain("Warning");
    expect(container.textContent).toContain("Fail");
    expect(container.textContent).toContain("Info");
    expect(container.textContent).toContain("Restart your dev server.");
    expect(completedProjectIds.length).toBe(0);

    await click(getButton(container, "Done"));
    expect(completedProjectIds[0]).toBe("p_0123456789abcdef0123456789abcdef");
    expect(closed).toBe(true);
  });

  test("preserves inputs on preview error and allows retry after install error", async () => {
    let previewCalls = 0;
    let applyCalls = 0;
    const base = createStubClient();
    const client = createStubClient({
      async previewCritiqsInstall(input) {
        previewCalls += 1;
        if (previewCalls === 1) {
          return {
            ok: false,
            folderPath: input.folderPath,
            reason: "ambiguous",
            message: "Multiple entry files found.",
          };
        }
        return base.previewCritiqsInstall(input);
      },
      async applyCritiqsInstall(input, onProgress) {
        applyCalls += 1;
        if (applyCalls === 1) {
          return {
            ok: false,
            folderPath: input.folderPath,
            stage: "installing-packages",
            reason: "exit-1",
            message: "Package install exited with code 1.",
          };
        }
        return base.applyCritiqsInstall(input, onProgress);
      },
    });

    const container = await render(
      <InstallCritiqsWizard
        client={client}
        projectId="p_0123456789abcdef0123456789abcdef"
        initialFolderPath="/repo/app"
      />,
    );

    const entryInput = findInputByLabel(container, "Entry file");
    const mountInput = findInputByLabel(container, "Mount element");
    const envInput = findInputByLabel(container, "Env file");
    await setInputValue(entryInput, "src/index.tsx");
    await setInputValue(mountInput, "#app");
    await setInputValue(envInput, ".env.development");

    await click(getButton(container, "Preview changes"));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Multiple entry files found.");
    expect(findInputByLabel(container, "App folder").value).toBe("/repo/app");
    expect(findInputByLabel(container, "Entry file").value).toBe("src/index.tsx");
    expect(findInputByLabel(container, "Mount element").value).toBe("#app");
    expect(findInputByLabel(container, "Env file").value).toBe(".env.development");

    await click(getButton(container, "Preview changes"));
    expect(container.textContent).toContain("Preview changes");

    await click(getButton(container, "Install Critiqs"));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Package install exited with code 1.",
    );

    await click(getButton(container, "Back to preview"));
    expect(container.textContent).toContain("bun add critiqs-react");

    await click(getButton(container, "Install Critiqs"));
    expect(applyCalls).toBe(2);
    expect(container.textContent).toContain("Check setup");
  });

  test("omits injected style tag when includeStyles is false", async () => {
    const container = await render(
      <InstallCritiqsWizard
        client={createStubClient()}
        projectId="p_0123456789abcdef0123456789abcdef"
        includeStyles={false}
      />,
    );
    expect(container.querySelector("style[data-critiqs-desktop-workflows]") === null).toBe(true);
  });
});

describe("CreateProjectWizard", () => {
  test("toggles Cloud vs Local SQLite, selects org, loads 3 templates, creates project, and opens in Critique", async () => {
    const calls: CreateProjectInput[] = [];
    const openedProjectIds: string[] = [];
    const createdProjectIds: string[] = [];
    const base = createStubClient();

    const client = createStubClient({
      async createProject(input) {
        calls.push(input);
        return base.createProject(input);
      },
    });

    const container = await render(
      <CreateProjectWizard
        client={client}
        organizations={ORGANIZATIONS}
        onCreated={(result) => {
          createdProjectIds.push(result.project.projectId);
        }}
        onOpenInCritique={(project) => {
          openedProjectIds.push(project.projectId);
        }}
      />,
    );

    expect(container.textContent).toContain("React + Vite");
    expect(container.textContent).toContain("Next.js App Router");
    expect(container.textContent).toContain("Plain HTML");
    expect(container.querySelector("select") !== null).toBe(true);

    await click(getButton(container, "Local SQLite"));
    expect(getButton(container, "Local SQLite").getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector("select") === null).toBe(true);

    await click(getButton(container, "Critiqs Cloud"));
    const orgSelect = container.querySelector("select")!;
    await setSelectValue(orgSelect, "org_beta");

    await setInputValue(findInputByLabel(container, "Project name"), "Design Review");
    const nextRow = [...container.querySelectorAll<HTMLButtonElement>("button.cdw-choice-row")].find((btn) =>
      btn.textContent?.includes("Next.js App Router"),
    )!;
    await click(nextRow);
    expect(nextRow.getAttribute("aria-pressed")).toBe("true");

    await setInputValue(findInputByLabel(container, "Destination folder"), "/projects/design-review");
    await click(getButton(container, "Create project"));

    expect(calls.length).toBe(1);
    const call = calls[0]!;
    expect(call.name).toBe("Design Review");
    expect(call.storage).toBe("cloud");
    expect(call.organizationId).toBe("org_beta");
    expect(call.target.kind).toBe("starter-template");
    if (call.target.kind === "starter-template") {
      expect(call.target.templateId).toBe("nextjs-app");
      expect(call.target.targetDir).toBe("/projects/design-review");
      expect(call.target.allowNonEmpty).toBe(false);
    }

    expect(createdProjectIds[0]).toBe("p_0123456789abcdef0123456789abcdef");
    expect(container.textContent).toContain("Project created");
    expect(container.textContent).toContain("p_0123456789abcdef0123456789abcdef");

    await click(getButton(container, "Open in Critique"));
    expect(openedProjectIds[0]).toBe("p_0123456789abcdef0123456789abcdef");
  });

  test("validates attach URL, attaches folder, and handles non-empty directory confirmation", async () => {
    const calls: CreateProjectInput[] = [];
    const base = createStubClient();
    const client = createStubClient({
      async createProject(input) {
        calls.push(input);
        if (input.target.kind === "starter-template" && !input.target.allowNonEmpty) {
          return {
            ok: false,
            reason: "non-empty-directory",
            message: "This folder already contains files. Use it anyway?",
            needsOverwriteConfirmation: true,
          };
        }
        return base.createProject(input);
      },
    });

    const container = await render(<CreateProjectWizard client={client} />);

    await setInputValue(findInputByLabel(container, "Project name"), "Portal");
    await setInputValue(findInputByLabel(container, "Destination folder"), "/projects/existing");
    await click(getButton(container, "Create project"));

    const dialog = container.querySelector('[role="alertdialog"]');
    expect(dialog !== null).toBe(true);
    expect(dialog?.textContent).toContain("This folder already contains files.");
    const keepButton = getButton(container, "Keep folder as is");
    expect(document.activeElement === keepButton).toBe(true);

    await act(async () => {
      dialog?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await flush();
    expect(container.querySelector('[role="alertdialog"]') === null).toBe(true);
    expect(calls.length).toBe(1);

    await click(getButton(container, "Create project"));
    await click(getButton(container, "Use this folder"));
    expect(calls.length).toBe(3);
    expect(
      calls[2]?.target.kind === "starter-template" && calls[2].target.allowNonEmpty === true,
    ).toBe(true);
    expect(container.textContent).toContain("Project created");

    const urlContainer = await render(<CreateProjectWizard client={client} />);
    await setInputValue(findInputByLabel(urlContainer, "Project name"), "Live App");
    await click(getButton(urlContainer, "Attach existing"));
    await click(getButton(urlContainer, "Preview URL"));
    await setInputValue(findInputByLabel(urlContainer, "Preview URL"), "not-a-valid-url");
    await click(getButton(urlContainer, "Create project"));

    expect(urlContainer.querySelector('[role="alert"]')?.textContent).toContain(
      "Enter a valid HTTP or HTTPS preview URL.",
    );
    expect(findInputByLabel(urlContainer, "Preview URL").value).toBe("not-a-valid-url");
    expect(calls.length).toBe(3);

    await setInputValue(findInputByLabel(urlContainer, "Preview URL"), "https://proto.example.com");
    await click(getButton(urlContainer, "Create project"));
    expect(calls.length).toBe(4);
    expect(calls[3]?.target.kind).toBe("attach-url");

    const folderContainer = await render(<CreateProjectWizard client={client} />);
    await setInputValue(findInputByLabel(folderContainer, "Project name"), "Local App");
    await click(getButton(folderContainer, "Attach existing"));
    await setInputValue(findInputByLabel(folderContainer, "Folder"), "/projects/local-app");
    await click(getButton(folderContainer, "Create project"));
    expect(calls.length).toBe(5);
    expect(calls[4]?.target.kind).toBe("attach-folder");
    if (calls[4]?.target.kind === "attach-folder") {
      expect(calls[4].target.folderPath).toBe("/projects/local-app");
      expect(calls[4].target.installCritiqs).toBe(true);
      expect(calls[4].target.installPackages).toBe(true);
    }
  });

  test("warns on Created screen when template package installation failed", async () => {
    const base = createStubClient();
    const client = createStubClient({
      async createProject(input) {
        const res = await base.createProject(input);
        if (!res.ok) return res;
        return {
          ...res,
          packageInstall: {
            attempted: true,
            succeeded: false,
            exitCode: 1,
            output: "network error",
          },
        };
      },
    });

    const container = await render(<CreateProjectWizard client={client} />);
    await setInputValue(findInputByLabel(container, "Project name"), "Offline Demo");
    await setInputValue(findInputByLabel(container, "Destination folder"), "/projects/offline");
    await click(getButton(container, "Create project"));

    expect(container.textContent).toContain("Packages did not finish installing.");
  });
});

describe("DevServerDrawer", () => {
  test("subscribes to live events, filters logs, copies to clipboard, clears view, restarts, and stops", async () => {
    let listener: ((event: DevServerEvent) => void) | null = null;
    let unsubscribed = false;
    let startedCommand: string | undefined;
    const stopCalls: string[] = [];
    const restartCalls: string[] = [];
    const critiqueUrls: string[] = [];
    const externalUrls: string[] = [];
    const copiedTexts: string[] = [];

    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copiedTexts.push(text);
        },
      },
    });

    try {
      const initialLogs: DevServerLogLine[] = [
        { id: 1, stream: "system", text: "Session ready", timestamp: 1000 },
      ];
      const client = createStubClient({
        async getDevServerState(sessionId) {
          return {
            sessionId,
            folderPath: "/repo/app",
            status: "stopped",
            url: null,
            pid: null,
            command: null,
            exitCode: null,
            signal: null,
            error: null,
            startedAt: null,
            stoppedAt: null,
          };
        },
        async getDevServerLogs() {
          return initialLogs;
        },
        subscribeDevServer(_sessionId, cb) {
          listener = cb;
          return () => {
            unsubscribed = true;
          };
        },
        async startDevServer(input) {
          startedCommand = input.customCommand ?? undefined;
          return {
            sessionId: input.sessionId,
            folderPath: input.folderPath,
            status: "starting",
            url: null,
            pid: 9001,
            command: {
              kind: "custom",
              command: "bun",
              args: ["run", "dev"],
              displayCommand: input.customCommand ?? "bun run dev",
              cwd: input.folderPath,
              packageManager: "bun",
            },
            exitCode: null,
            signal: null,
            error: null,
            startedAt: 2000,
            stoppedAt: null,
          };
        },
        async stopDevServer(sessionId) {
          stopCalls.push(sessionId);
          return {
            sessionId,
            folderPath: "/repo/app",
            status: "stopped",
            url: null,
            pid: null,
            command: null,
            exitCode: 0,
            signal: null,
            error: null,
            startedAt: 2000,
            stoppedAt: 4000,
          };
        },
        async restartDevServer(sessionId) {
          restartCalls.push(sessionId);
          return {
            sessionId,
            folderPath: "/repo/app",
            status: "starting",
            url: null,
            pid: 9002,
            command: null,
            exitCode: null,
            signal: null,
            error: null,
            startedAt: 4100,
            stoppedAt: null,
          };
        },
      });

      const container = await render(
        <DevServerDrawer
          client={client}
          sessionId="sess-1"
          folderPath="/repo/app"
          onOpenInCritique={(url) => critiqueUrls.push(url)}
          onOpenExternal={(url) => externalUrls.push(url)}
        />,
      );

      expect(container.textContent).toContain("Stopped");
      expect(container.textContent).toContain("bun run dev");
      expect(container.querySelector('[role="log"]')?.textContent).toContain("Session ready");

      await setInputValue(findInputByLabel(container, "Command override"), "npm run dev -- --port 4000");
      await click(getButton(container, "Start"));
      expect(startedCommand).toBe("npm run dev -- --port 4000");

      await act(async () => {
        listener?.({
          kind: "status",
          sessionId: "sess-1",
          status: "running",
          state: {
            sessionId: "sess-1",
            folderPath: "/repo/app",
            status: "running",
            url: null,
            pid: 9001,
            command: null,
            exitCode: null,
            signal: null,
            error: null,
            startedAt: 2000,
            stoppedAt: null,
          },
          timestamp: 2100,
        });
        listener?.({
          kind: "log",
          sessionId: "sess-1",
          entry: { id: 2, stream: "stdout", text: "Local: http://localhost:5173", timestamp: 2200 },
          timestamp: 2200,
        });
        listener?.({
          kind: "log",
          sessionId: "sess-1",
          entry: { id: 3, stream: "stderr", text: "Warning: slow transform", timestamp: 2300 },
          timestamp: 2300,
        });
        listener?.({
          kind: "url-detected",
          sessionId: "sess-1",
          url: "http://localhost:5173",
          timestamp: 2400,
        });
      });
      await flush();

      expect(container.textContent).toContain("Running");
      expect(container.textContent).toContain("http://localhost:5173");
      expect(container.textContent).toContain("3 lines");

      await click(getButton(container, "Open in Critique"));
      await click(getButton(container, "Open external"));
      expect(critiqueUrls[0]).toBe("http://localhost:5173");
      expect(externalUrls[0]).toBe("http://localhost:5173");

      await click(getButton(container, "Stderr"));
      expect(container.textContent).toContain("1 line");
      expect(container.querySelector('[role="log"]')?.textContent).toContain("Warning: slow transform");
      expect(container.querySelector('[role="log"]')?.textContent).not.toContain("Session ready");

      await click(getButton(container, "Copy logs"));
      expect(copiedTexts[0]).toBe("Warning: slow transform");
      expect(container.textContent).toContain("Copied");

      const search = container.querySelector<HTMLInputElement>('[role="searchbox"]')!;
      await setInputValue(search, "no-match-xyz");
      expect(container.textContent).toContain("No lines match the current filter.");
      expect(container.textContent).toContain("0 lines");

      await setInputValue(search, "slow");
      expect(container.textContent).toContain("1 line");

      await click(getButton(container, "Clear view"));
      expect(container.textContent).toContain("No output yet.");
      expect(stopCalls.length).toBe(0);

      await click(getButton(container, "Restart"));
      expect(restartCalls[0]).toBe("sess-1");

      // Editing the command override while running must keep displaying the active
      // command until Restart is clicked, and Restart must apply the edited command.
      await act(async () => {
        listener?.({
          kind: "status",
          sessionId: "sess-1",
          status: "running",
          state: {
            sessionId: "sess-1",
            folderPath: "/repo/app",
            status: "running",
            url: "http://localhost:5173",
            pid: 9002,
            command: {
              kind: "custom",
              command: "npm",
              args: ["run", "dev", "--", "--port", "4000"],
              displayCommand: "npm run dev -- --port 4000",
              cwd: "/repo/app",
              packageManager: "npm",
            },
            exitCode: null,
            signal: null,
            error: null,
            startedAt: 4100,
            stoppedAt: null,
          },
          timestamp: 4200,
        });
      });
      await flush();

      await setInputValue(findInputByLabel(container, "Command override"), "npm run dev -- --port 5000");
      expect(container.querySelector(".cdw-code-inline")?.textContent).toBe("npm run dev -- --port 4000");

      await click(getButton(container, "Restart"));
      expect(startedCommand).toBe("npm run dev -- --port 5000");
      expect(container.querySelector(".cdw-code-inline")?.textContent).toBe("npm run dev -- --port 5000");

      await click(getButton(container, "Stop"));
      expect(stopCalls[0]).toBe("sess-1");

      const root = mountedRoots.pop()!;
      await act(async () => {
        root.unmount();
      });
      expect(unsubscribed).toBe(true);
    } finally {
      if (originalClipboard) {
        Object.defineProperty(navigator, "clipboard", originalClipboard);
      }
    }
  });
});

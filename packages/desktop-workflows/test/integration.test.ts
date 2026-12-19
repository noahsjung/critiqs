import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { get as httpGet } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

function fetchLocalHtml(url: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpGet(url, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        body += chunk;
      });
      res.on("end", () => {
        resolve({ status: res.statusCode ?? 0, body });
      });
    });
    req.on("error", reject);
  });
}
import {
  createDesktopWorkflowService,
  type DevServerEvent,
  type LocalProjectRecord,
} from "../src/node.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe("desktop-workflows end-to-end integration", () => {
  test("scaffolds all 3 starter templates and inspects framework + existing Critiqs wiring", async () => {
    const base = makeTempDir("cdw-int-templates-");
    const saved: LocalProjectRecord[] = [];
    const service = createDesktopWorkflowService({
      saveLocalProject: (record) => {
        saved.push(record);
      },
      devServer: { registerProcessExitHooks: false },
    });

    try {
      const reactDir = join(base, "react-app");
      const reactCreated = await service.createProject({
        name: "Acme React Prototype",
        storage: "local-sqlite",
        target: {
          kind: "starter-template",
          templateId: "react-vite",
          targetDir: reactDir,
          installPackages: false,
        },
      });
      expect(reactCreated.ok).toBe(true);
      if (!reactCreated.ok) return;

      const reactInspect = await service.inspectProjectFolder(reactDir, { runDoctor: false });
      expect(reactInspect.frameworkId).toBe("react");
      expect(reactInspect.existingWiring.length).toBe(1);
      expect(reactInspect.existingProjectId).toBe(reactCreated.project.projectId);

      const nextDir = join(base, "next-app");
      const nextCreated = await service.createProject({
        name: "Acme Next Prototype",
        storage: "local-sqlite",
        target: {
          kind: "starter-template",
          templateId: "nextjs-app",
          targetDir: nextDir,
          installPackages: false,
        },
      });
      expect(nextCreated.ok).toBe(true);
      if (!nextCreated.ok) return;

      const nextInspect = await service.inspectProjectFolder(nextDir, { runDoctor: false });
      expect(nextInspect.frameworkId).toBe("next");
      expect(nextInspect.existingWiring.length).toBe(1);
      expect(nextInspect.existingProjectId).toBe(nextCreated.project.projectId);

      const htmlDir = join(base, "html-app");
      const htmlCreated = await service.createProject({
        name: "Acme HTML Prototype",
        storage: "local-sqlite",
        target: {
          kind: "starter-template",
          templateId: "plain-html",
          targetDir: htmlDir,
        },
      });
      expect(htmlCreated.ok).toBe(true);
      if (!htmlCreated.ok) return;

      const events: DevServerEvent[] = [];
      const unsubscribe = service.subscribeDevServer("html-session", (event) => events.push(event));
      const started = await service.startDevServer({
        sessionId: "html-session",
        folderPath: htmlDir,
      });
      expect(started.status).toBe("running");
      expect(started.url).not.toBeNull();
      const url = started.url!;
      expect(events.some((event) => event.kind === "url-detected" && event.url === url)).toBe(true);

      const response = await fetchLocalHtml(url);
      expect(response.status).toBe(200);
      expect(response.body).toContain("https://cdn.jsdelivr.net/npm/critiqs@0.8.0/dist/critiqs.js");
      expect(response.body).toContain(`data-project-id="${htmlCreated.project.projectId}"`);

      const stopped = await service.stopDevServer("html-session");
      expect(stopped.status).toBe("stopped");
      unsubscribe();
      await expect(fetchLocalHtml(url)).rejects.toThrow();

      expect(saved.length).toBe(3);
    } finally {
      await service.dispose();
    }
  });

  test("attaches an existing Vite React folder using default applyCritiqsInstall and doctor", async () => {
    const appDir = makeTempDir("cdw-int-attach-");
    writeFileSync(
      join(appDir, "package.json"),
      JSON.stringify(
        {
          name: "attach-demo",
          type: "module",
          dependencies: { react: "^19.0.0", "react-dom": "^19.0.0", "critiqs-react": "^0.8.0" },
          devDependencies: { vite: "^6.0.0" },
        },
        null,
        2,
      ),
    );
    writeFileSync(
      join(appDir, "index.html"),
      '<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>\n',
    );
    writeFileSync(join(appDir, "vite.config.ts"), "export default {};\n");
    const srcDir = join(appDir, "src");
    mkdirSync(srcDir, { recursive: true });
    writeFileSync(
      join(srcDir, "main.tsx"),
      'import { createRoot } from "react-dom/client";\ncreateRoot(document.getElementById("root")!).render(<div>Hello</div>);\n',
    );

    const mockFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/critiqs/config")) {
        return new Response(
          JSON.stringify({
            protocol: 1,
            signInProtocol: 1,
            siteUrl: "https://critiqs-test.convex.site",
            signInUrl: "https://critiqs-test.convex.site",
            transport: "convex",
            organizations: true,
            billing: false,
            website: "https://critiqs.app",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/critiqs/health")) {
        return new Response(
          JSON.stringify({
            project: "found",
            reviewAddress: true,
            reviewAddressLocal: false,
            signIn: "ready",
            email: "ready",
            queue: "ready",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const service = createDesktopWorkflowService({
      fetchFn: mockFetch,
      devServer: { registerProcessExitHooks: false },
    });

    try {
      const created = await service.createProject({
        name: "Attached Vite App",
        storage: "local-sqlite",
        backendUrl: "https://critiqs-test.convex.cloud",
        target: {
          kind: "attach-folder",
          folderPath: appDir,
          installCritiqs: true,
          installPackages: false,
        },
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      expect(created.project.critiqsInstalled).toBe(true);
      expect(created.installResult?.ok).toBe(true);
      expect(readFileSync(join(srcDir, "main.tsx"), "utf8")).toContain("Critiqs");
      expect(readFileSync(join(appDir, ".env.local"), "utf8")).toContain(
        `VITE_CRITIQS_PROJECT_ID=${created.project.projectId}`,
      );
      expect(created.installResult?.ok && created.installResult.doctor?.checks.some((c) => c.status === "pass")).toBe(true);
    } finally {
      await service.dispose();
    }
  });

  test("browser entrypoint bundles cleanly for target=browser with zero node: imports", async () => {
    const outDir = makeTempDir("cdw-browser-bundle-");
    const entry = join(import.meta.dir, "..", "src", "browser.ts");
    const result = await Bun.build({
      entrypoints: [entry],
      outdir: outDir,
      target: "browser",
      external: ["react", "react-dom", "react/jsx-runtime"],
    });
    expect(result.success).toBe(true);
    expect(result.outputs.length).toBeGreaterThan(0);
    for (const output of result.outputs) {
      const text = await output.text();
      expect(text).not.toMatch(/["']node:/);
      expect(text).not.toMatch(/["']electron["']/);
    }
  });
});

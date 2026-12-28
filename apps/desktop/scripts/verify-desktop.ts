import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright-core";
import { createRequire } from "node:module";

const DESKTOP_DIR = fileURLToPath(new URL("../", import.meta.url));
const MAIN_ENTRY = join(DESKTOP_DIR, "dist/main/index.js");
const PRIMARY_EVIDENCE_DIR =
  process.env.CRITIQS_DESKTOP_EVIDENCE_DIR?.trim() || join(tmpdir(), "critiqs-desktop-shell-evidence");
const RETAINED_EVIDENCE_DIR = process.env.CRITIQS_DESKTOP_RETAIN_DIR?.trim() || null;

function resolveElectronExecutable(): string {
  const require = createRequire(import.meta.url);
  const electronDir = dirname(require.resolve("electron/package.json"));
  const pathFile = join(electronDir, "path.txt");
  if (!existsSync(pathFile)) {
    throw new Error("Electron binary not installed. Run `bun run --filter '@critiqs/desktop' ensure-electron` first.");
  }
  const binaryRel = readFileSync(pathFile, "utf8").trim();
  const executablePath = join(electronDir, "dist", binaryRel);
  if (!existsSync(executablePath)) {
    throw new Error(`Electron binary missing at ${executablePath}. Run ensure-electron.`);
  }
  return executablePath;
}

const SAMPLE_APP_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Northwind Billing — Staging</title>
    <style>
      * { box-sizing: border-box; }
      body {
        margin: 0;
        font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
        background: #f6f6f4;
        color: #161616;
      }
      header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 16px 28px;
        background: #ffffff;
        border-bottom: 1px solid #e4e4df;
      }
      .brand { font-weight: 600; font-size: 15px; display: flex; align-items: center; gap: 10px; }
      .dot { width: 10px; height: 10px; border-radius: 3px; background: #0d63f3; }
      nav { display: flex; gap: 20px; font-size: 13px; color: #5c5c5c; }
      nav span.active { color: #111; font-weight: 500; }
      main { max-width: 980px; margin: 28px auto; padding: 0 24px 80px; }
      h1 { font-size: 24px; margin: 0 0 6px; letter-spacing: -0.02em; }
      .sub { font-size: 14px; color: #5c5c5c; margin: 0 0 22px; }
      .grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; margin-bottom: 20px; }
      @media (max-width: 680px) { .grid { grid-template-columns: 1fr; } nav { display: none; } }
      .card { background: #fff; border: 1px solid #e4e4df; border-radius: 12px; padding: 18px; }
      .label { font-size: 12px; color: #686862; margin-bottom: 6px; }
      .value { font-size: 26px; font-weight: 600; letter-spacing: -0.02em; }
      .trend { font-size: 12px; color: #1a7f4b; margin-top: 4px; }
      table { width: 100%; border-collapse: collapse; background: #fff; border: 1px solid #e4e4df; border-radius: 12px; overflow: hidden; }
      th, td { text-align: left; padding: 12px 16px; border-bottom: 1px solid #ededeb; font-size: 13px; }
      th { color: #666; font-weight: 500; background: #fafaf8; }
      tr:last-child td { border-bottom: 0; }
      .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 500; }
      .badge.paid { background: #e7f6ee; color: #176c40; }
      .badge.pending { background: #fff5db; color: #825800; }
      .cta { background: #111; color: #fff; border: 0; border-radius: 8px; padding: 8px 14px; font: 500 13px/1 system-ui; cursor: pointer; }
    </style>
  </head>
  <body>
    <header>
      <div class="brand"><span class="dot"></span>Northwind Billing</div>
      <nav>
        <span class="active">Overview</span>
        <span>Invoices</span>
        <span>Customers</span>
        <span>Settings</span>
      </nav>
      <button class="cta" type="button">New invoice</button>
    </header>
    <main>
      <h1>Revenue overview</h1>
      <p class="sub">Zero-edit preview page with no Critiqs package installed. Click Comment below to pin feedback.</p>
      <div class="grid">
        <div class="card">
          <div class="label">Monthly recurring revenue</div>
          <div class="value">$84,210</div>
          <div class="trend">+12.4% vs last month</div>
        </div>
        <div class="card">
          <div class="label">Active workspaces</div>
          <div class="value">1,428</div>
          <div class="trend">+84 this week</div>
        </div>
        <div class="card">
          <div class="label">Net retention</div>
          <div class="value">118%</div>
          <div class="trend">Steady quarter over quarter</div>
        </div>
      </div>
      <table>
        <thead>
          <tr><th>Customer</th><th>Plan</th><th>Amount</th><th>Status</th></tr>
        </thead>
        <tbody>
          <tr><td>Linear Studio</td><td>Pro</td><td>$1,200</td><td><span class="badge paid">Paid</span></td></tr>
          <tr><td>Meadow Labs</td><td>Plus</td><td>$420</td><td><span class="badge pending">Pending</span></td></tr>
          <tr><td>Harbor Systems</td><td>Pro</td><td>$2,400</td><td><span class="badge paid">Paid</span></td></tr>
        </tbody>
      </table>
    </main>
  </body>
</html>`;

const BUILT_IN_HTML = SAMPLE_APP_HTML.replace(
  "Zero-edit preview page with no Critiqs package installed. Click Comment below to pin feedback.",
  "This page already embeds Critiqs (&lt;critiqs-root&gt;). The desktop overlay stands aside so it never double-mounts.",
).replace(
  "</body>",
  `  <critiqs-root data-fixture-builtin="true"></critiqs-root>\n  </body>`,
);

async function startSampleAppServer(): Promise<{ server: Server; baseUrl: string }> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    if (pathname === "/already-installed") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(BUILT_IN_HTML);
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(SAMPLE_APP_HTML);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as AddressInfo).port;
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

async function startMockCloudBackend(): Promise<{ servers: Server[]; backendUrl: string; siteUrl: string }> {
  for (let attempt = 0; attempt < 25; attempt++) {
    const backend = createServer((_req, res) => {
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => backend.listen(0, "127.0.0.1", () => resolve()));
    const backendPort = (backend.address() as AddressInfo).port;
    const sitePort = backendPort + 1;
    const backendUrl = `http://127.0.0.1:${backendPort}`;
    const siteUrl = `http://127.0.0.1:${sitePort}`;

    const site = createServer((req, res) => {
      const url = new URL(req.url ?? "/", siteUrl);
      res.setHeader("Cache-Control", "no-store");
      if (req.method === "GET" && url.pathname === "/critiqs/config") {
        res.writeHead(200, { "Content-Type": "application/json" }).end(
          JSON.stringify({
            protocol: 5,
            signInUrl: siteUrl,
            deviceSignIn: true,
            deviceSessions: true,
          }),
        );
        return;
      }
      if (req.method === "POST" && url.pathname === "/auth/device/start") {
        res.writeHead(200, { "Content-Type": "application/json" }).end(
          JSON.stringify({
            deviceCode: "verify-desktop-device-code",
            userCode: "BCDF-GHJK",
            verificationUrl: `${siteUrl}/auth/device`,
            expiresIn: 600,
            interval: 60,
            backend: backendUrl,
            site: siteUrl,
          }),
        );
        return;
      }
      if (req.method === "POST" && url.pathname === "/auth/device/token") {
        res.writeHead(400, { "Content-Type": "application/json" }).end(
          JSON.stringify({ error: "authorization_pending", interval: 60 }),
        );
        return;
      }
      res.writeHead(404).end();
    });

    const bound = await new Promise<boolean>((resolve) => {
      site.once("error", () => resolve(false));
      site.listen(sitePort, "127.0.0.1", () => resolve(true));
    });
    if (bound) {
      return { servers: [backend, site], backendUrl, siteUrl };
    }
    await new Promise<void>((resolve) => backend.close(() => resolve()));
  }
  throw new Error("Could not bind paired mock backend/site ports on 127.0.0.1.");
}

async function closeServer(server: Server): Promise<void> {
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function saveShot(page: { screenshot(opts: { path: string }): Promise<Buffer> }, name: string): Promise<string> {
  const filePath = join(PRIMARY_EVIDENCE_DIR, name);
  const bytes = await page.screenshot({ path: filePath });
  if (RETAINED_EVIDENCE_DIR !== null) {
    cpSync(filePath, join(RETAINED_EVIDENCE_DIR, name));
  }
  const sha256 = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
  console.log(`Captured ${filePath} (${bytes.length} bytes, sha256:${sha256})`);
  return filePath;
}

async function startXvfbIfNeeded(): Promise<{ display: string; proc: ReturnType<typeof Bun.spawn> } | null> {
  if (process.platform !== "linux" || process.env.DISPLAY) return null;
  for (let displayNum = 105; displayNum < 200; displayNum++) {
    const socketPath = `/tmp/.X11-unix/X${displayNum}`;
    const lockPath = `/tmp/.X${displayNum}-lock`;
    if (existsSync(socketPath) || existsSync(lockPath)) continue;
    const display = `:${displayNum}`;
    const proc = Bun.spawn(
      ["Xvfb", display, "-screen", "0", "1440x900x24", "-nolisten", "tcp", "-ac"],
      { stdin: "ignore", stdout: "pipe", stderr: "pipe" },
    );
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      if (existsSync(socketPath)) {
        console.log(`Started Xvfb on ${display} (pid=${proc.pid})`);
        return { display, proc };
      }
      if (proc.exitCode !== null) {
        break;
      }
      await Bun.sleep(50);
    }
    try {
      proc.kill("SIGKILL");
    } catch {
      // Ignore already-exited Xvfb.
    }
  }
  throw new Error("Could not start Xvfb on any display :105-:199.");
}

async function run(): Promise<void> {
  if (!existsSync(MAIN_ENTRY)) {
    throw new Error(`Missing built main entry ${MAIN_ENTRY}. Run \`bun run --filter '@critiqs/desktop' build\` first.`);
  }

  const executablePath = resolveElectronExecutable();
  rmSync(PRIMARY_EVIDENCE_DIR, { recursive: true, force: true });
  mkdirSync(PRIMARY_EVIDENCE_DIR, { recursive: true });
  if (RETAINED_EVIDENCE_DIR !== null) {
    mkdirSync(RETAINED_EVIDENCE_DIR, { recursive: true });
  }

  const userDataDir = mkdtempSync(join(tmpdir(), "critiqs-desktop-e2e-"));
  const shimBinDir = join(userDataDir, "shim-bin");
  mkdirSync(shimBinDir, { recursive: true, mode: 0o700 });
  const xdgOpenShim = join(shimBinDir, "xdg-open");
  const openedUrlsLog = join(userDataDir, "opened-urls.log");
  await Bun.write(xdgOpenShim, `#!/bin/sh\nprintf '%s\\n' "$1" >> "${openedUrlsLog}"\nexit 0\n`);
  Bun.spawnSync(["chmod", "+x", xdgOpenShim]);

  const sample = await startSampleAppServer();
  const mockCloud = await startMockCloudBackend();
  const xvfb = await startXvfbIfNeeded();

  const childEnv: Record<string, string | undefined> = {
    ...process.env,
    PATH: `${shimBinDir}:${process.env.PATH ?? ""}`,
    CRITIQS_DESKTOP_USER_DATA: userDataDir,
    CRITIQS_BACKEND: mockCloud.backendUrl,
    CRITIQS_DESKTOP_ALLOW_MULTI: "1",
    DBUS_SESSION_BUS_ADDRESS: "/dev/null",
  };
  if (xvfb) {
    childEnv.DISPLAY = xvfb.display;
  }
  delete childEnv.ELECTRON_RUN_AS_NODE;

  console.log(`Launching Electron (${executablePath})...`);
  let electronApp: Awaited<ReturnType<typeof electron.launch>> | null = null;

  try {
    electronApp = await electron.launch({
      executablePath,
      args: [MAIN_ENTRY, "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
      env: Object.fromEntries(
        Object.entries(childEnv).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
      ),
    });
    const proc = electronApp.process();
    proc.stdout?.on("data", (chunk: Buffer) => {
      process.stdout.write(`[electron:out] ${chunk.toString()}`);
    });
    proc.stderr?.on("data", (chunk: Buffer) => {
      process.stderr.write(`[electron:err] ${chunk.toString()}`);
    });
    console.log("Waiting for shell window...");
    let shellPage = electronApp.windows().find((page) => page.url().includes("dist/renderer/index.html"));
    if (!shellPage) {
      await electronApp.firstWindow();
      const deadline = Date.now() + 15_000;
      while (!shellPage && Date.now() < deadline) {
        shellPage = electronApp.windows().find((page) => page.url().includes("dist/renderer/index.html"));
        if (!shellPage) await Bun.sleep(50);
      }
    }
    if (!shellPage) {
      throw new Error(
        `Shell renderer window not found. Open windows: ${JSON.stringify(electronApp.windows().map((w) => w.url()))}`,
      );
    }
    console.log(`Got shell window (${shellPage.url()}), setting viewport...`);
    await shellPage.setViewportSize({ width: 1440, height: 900 });
    await shellPage.waitForLoadState("domcontentloaded");
    await shellPage.waitForSelector('input[aria-label="Preview URL"]', { timeout: 15_000 });
    shellPage.on("console", (msg) => {
      if (msg.type() === "error") {
        console.error(`[shell:console.error] ${msg.text()}`);
      }
    });
    shellPage.on("pageerror", (error) => {
      console.error(`[shell:pageerror] ${error.message}`);
    });
    console.log("Shell UI ready.");

    // M3: Verify native preview WebContentsView starts hidden while state.url === "" so the welcome screen stays visible.
    const initialViewVisible = await electronApp.evaluate(({ BaseWindow }) => {
      const win = BaseWindow.getAllWindows()[0];
      const views = (win?.contentView.children ?? []) as unknown as Array<{
        getVisible?(): boolean;
        webContents?: unknown;
      }>;
      const previewView = views.find((child) => child.webContents !== undefined);
      return previewView?.getVisible?.() ?? null;
    });
    if (initialViewVisible !== false) {
      throw new Error(`Expected preview WebContentsView to stay hidden before navigation, got ${String(initialViewVisible)}`);
    }
    console.log("Initial empty-state visibility check passed (preview hidden).");

    // 1. Device Sign-In view screenshot (real IPC -> local mock /auth/device/start -> live 8-letter code).
    const signInButton = shellPage.getByRole("button", { name: /sign in to critiqs cloud/i }).first();
    await signInButton.click();
    await shellPage.getByRole("button", { name: /start sign-in/i }).click();
    await shellPage.waitForSelector('[data-testid="device-user-code"]', { timeout: 10_000 });
    const shownCode = (await shellPage.locator('[data-testid="device-user-code"]').innerText()).trim();
    if (shownCode !== "BCDF-GHJK") {
      throw new Error(`Expected live device sign-in code BCDF-GHJK, got ${JSON.stringify(shownCode)}`);
    }
    await shellPage.waitForTimeout(250);
    await saveShot(shellPage, "01-device-sign-in.png");
    await shellPage.getByRole("button", { name: /cancel/i }).click();
    await shellPage.getByRole("button", { name: /^close$/i }).first().click();
    await shellPage.waitForSelector(".modal-backdrop", { state: "detached", timeout: 5_000 });
    await shellPage.waitForTimeout(200);

    // 2. Create a real local SQLite project via Electron IPC (verifying loopback secret header + persistence).
    const localInfo = await shellPage.evaluate(async (sampleUrl) => {
      const api = (window as unknown as {
        critiqsDesktop: {
          createLocalProject(input: { name: string; previewUrl: string }): Promise<{ id: string; name: string }>;
          previewSetActiveTarget(target: { mode: "local"; projectId: string; localServerUrl: string }): Promise<unknown>;
          previewNavigate(url: string): Promise<unknown>;
          previewSetViewport(preset: "mobile" | "tablet" | "desktop" | "fit"): Promise<unknown>;
          getPreviewState(): Promise<{ overlayStatus: string; url: string }>;
          getStoreState(): Promise<{ localProjects: { id: string; name: string }[] }>;
        };
      }).critiqsDesktop;
      const project = await api.createLocalProject({
        name: "Northwind Billing",
        previewUrl: `${sampleUrl}/app`,
      });
      await api.previewSetActiveTarget({ mode: "local", projectId: project.id, localServerUrl: "" });
      await api.previewNavigate(`${sampleUrl}/app`);
      return { project, localCount: (await api.getStoreState()).localProjects.length };
    }, sample.baseUrl);
    console.log("Created local SQLite project:", JSON.stringify(localInfo));

    // Wait for WebContentsView to load /app and mount the zero-edit overlay.
    await shellPage.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="overlay-status"]');
        return el?.textContent?.includes("Overlay active") ?? false;
      },
      undefined,
      { timeout: 15_000 },
    );

    // Verify WebContentsView main-world security isolation + real capturePage() + unauthorized 403 on local SQLite port.
    const securityReport = await electronApp.evaluate(async ({ BaseWindow }) => {
      const win = BaseWindow.getAllWindows()[0];
      if (!win) throw new Error("No Electron BaseWindow found.");
      const views = win.contentView.children as unknown as Array<{
        webContents?: {
          executeJavaScript(code: string): Promise<unknown>;
          capturePage(): Promise<{ isEmpty(): boolean; getSize(): { width: number; height: number } }>;
          getURL(): string;
        };
      }>;
      const previewWc = views.find((child) => child.webContents !== undefined)?.webContents;
      if (!previewWc) throw new Error("No embedded preview WebContentsView found.");

      const mainWorld = (await previewWc.executeJavaScript(`({
        hasCritiqsDesktop: typeof window.critiqsDesktop !== "undefined",
        hasRequire: typeof window.require !== "undefined",
        hasProcess: typeof window.process !== "undefined",
        hasForeignRoot: document.querySelectorAll("critiqs-root").length,
        hasOverlayHost: document.querySelectorAll("div[data-critiqs-host]").length,
      })`)) as {
        hasCritiqsDesktop: boolean;
        hasRequire: boolean;
        hasProcess: boolean;
        hasForeignRoot: number;
        hasOverlayHost: number;
      };

      const captured = await previewWc.capturePage();
      const previewView = views.find((child) => child.webContents !== undefined) as
        | { getVisible?(): boolean }
        | undefined;
      return {
        previewUrl: previewWc.getURL(),
        previewVisible: previewView?.getVisible?.() ?? null,
        mainWorld,
        captureEmpty: captured.isEmpty(),
        captureSize: captured.getSize(),
      };
    });
    console.log("Security & capture report:", JSON.stringify(securityReport));
    if (securityReport.previewVisible !== true) {
      throw new Error(`Expected preview WebContentsView to be visible after navigation, got ${String(securityReport.previewVisible)}`);
    }
    if (securityReport.mainWorld.hasCritiqsDesktop || securityReport.mainWorld.hasRequire || securityReport.mainWorld.hasProcess) {
      throw new Error(`Preview isolation violated: ${JSON.stringify(securityReport.mainWorld)}`);
    }
    if (securityReport.mainWorld.hasOverlayHost !== 1) {
      throw new Error(`Expected exactly 1 injected overlay host on /app, got ${securityReport.mainWorld.hasOverlayHost}`);
    }
    if (securityReport.captureEmpty || securityReport.captureSize.width === 0) {
      throw new Error(`capturePage() returned empty image: ${JSON.stringify(securityReport.captureSize)}`);
    }

    // Check renderer storage holds zero refresh tokens.
    const storageCheck = await shellPage.evaluate(() => ({
      localKeys: Object.keys(window.localStorage),
      sessionKeys: Object.keys(window.sessionStorage),
      hasRefreshInLocal: Object.values(window.localStorage).some((v) => v.includes("refreshToken")),
      hasRefreshInSession: Object.values(window.sessionStorage).some((v) => v.includes("refreshToken")),
    }));
    if (storageCheck.hasRefreshInLocal || storageCheck.hasRefreshInSession) {
      throw new Error(`Refresh token leaked into renderer storage: ${JSON.stringify(storageCheck)}`);
    }

    // Verify direct unauthenticated HTTP hit to the live Electron loopback SQLite port returns 403.
    const electronPid = electronApp.process().pid;
    if (electronPid !== undefined) {
      const ssOut = Bun.spawnSync(["ss", "-lntp"]).stdout.toString();
      const ports = [...ssOut.matchAll(/127\.0\.0\.1:(\d+).*?pid=(\d+)/g)]
        .filter((match) => Number(match[2]) === electronPid)
        .map((match) => Number(match[1]));
      let sqlitePortCount = 0;
      for (const port of ports) {
        const res = await fetch(`http://127.0.0.1:${port}/critiqs/critiqs/config`);
        const body = await res.text();
        const isDevTools =
          res.status === 404 && (await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.ok, () => false));
        const isNodeInspector = res.status === 400 && body.includes("WebSockets request was expected");
        console.log(
          `Live loopback listener 127.0.0.1:${port} -> HTTP ${res.status}` +
            (isDevTools ? " (CDP DevTools)" : isNodeInspector ? " (Node inspector)" : " (Local SQLite)"),
        );
        if (isDevTools || isNodeInspector) continue;
        sqlitePortCount++;
        if (res.status !== 403) {
          throw new Error(`Expected 403 from unauthenticated local SQLite port ${port}, got ${res.status}`);
        }
      }
      if (sqlitePortCount !== 1) {
        throw new Error(`Expected exactly 1 local SQLite listener for pid=${electronPid}, found ${sqlitePortCount} (ports=${JSON.stringify(ports)})`);
      }
    }

    // Screenshot 02-05: Composite shell page + embedded WebContentsView capture at exact view bounds
    // so every PNG accurately shows both the React shell and the live Chromium preview + Critiqs overlay.
    const captureWindow = async (filename: string) => {
      await shellPage.waitForTimeout(500);
      const shellBytes = await shellPage.screenshot();
      const launchedApp = electronApp;
      if (!launchedApp) throw new Error("Electron app is not running.");
      const overlayCapture = await launchedApp.evaluate(async ({ BaseWindow }) => {
        const win = BaseWindow.getAllWindows()[0];
        if (!win) throw new Error("Missing window for capture.");
        const views = win.contentView.children as unknown as Array<{
          getVisible?(): boolean;
          getBounds?(): { x: number; y: number; width: number; height: number };
          webContents?: { capturePage(): Promise<{ isEmpty(): boolean; toDataURL(): string }> };
        }>;
        const previewView = views.find((child) => child.webContents !== undefined);
        if (!previewView?.webContents || previewView.getVisible?.() === false) return null;
        const bounds = previewView.getBounds?.() ?? { x: 0, y: 0, width: 0, height: 0 };
        if (bounds.width <= 0 || bounds.height <= 0) return null;
        const img = await previewView.webContents.capturePage();
        if (img.isEmpty()) return null;
        return { bounds, dataUrl: img.toDataURL() };
      });

      let bytes = shellBytes;
      if (overlayCapture !== null) {
        const mergedDataUrl = await shellPage.evaluate(
          async ({ shellBase64, previewDataUrl, bounds }) => {
            const load = (src: string) =>
              new Promise<HTMLImageElement>((resolve, reject) => {
                const img = new Image();
                img.onload = () => resolve(img);
                img.onerror = () => reject(new Error("Failed to decode captured image."));
                img.src = src;
              });
            const [shellImg, previewImg] = await Promise.all([
              load(`data:image/png;base64,${shellBase64}`),
              load(previewDataUrl),
            ]);
            const canvas = document.createElement("canvas");
            canvas.width = shellImg.width;
            canvas.height = shellImg.height;
            const ctx = canvas.getContext("2d");
            if (!ctx) throw new Error("2D canvas unavailable for composite capture.");
            ctx.drawImage(shellImg, 0, 0);
            ctx.drawImage(previewImg, bounds.x, bounds.y, bounds.width, bounds.height);
            return canvas.toDataURL("image/png");
          },
          {
            shellBase64: shellBytes.toString("base64"),
            previewDataUrl: overlayCapture.dataUrl,
            bounds: overlayCapture.bounds,
          },
        );
        bytes = Buffer.from(mergedDataUrl.replace(/^data:image\/png;base64,/, ""), "base64");
      }

      const outPath = join(PRIMARY_EVIDENCE_DIR, filename);
      await Bun.write(outPath, bytes);
      if (RETAINED_EVIDENCE_DIR !== null) {
        cpSync(outPath, join(RETAINED_EVIDENCE_DIR, filename));
      }
      const sha256 = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
      console.log(`Captured window ${outPath} (${bytes.length} bytes, sha256:${sha256})`);
    };

    await captureWindow("02-project-sidebar-and-overlay.png");

    // 3. Switch viewport preset to Mobile (390px) and capture.
    await shellPage.locator('[data-viewport="mobile"]').click();
    await captureWindow("03-viewport-presets-mobile.png");

    // 4. Switch viewport preset to Tablet (768px) and capture.
    await shellPage.locator('[data-viewport="tablet"]').click();
    await captureWindow("04-viewport-presets-tablet.png");

    // 5. Navigate to /already-installed and prove installedCritiqs() prevents double-mount.
    await shellPage.locator('[data-viewport="fit"]').click();
    const urlInput = shellPage.locator('input[aria-label="Preview URL"]');
    await urlInput.fill(`${sample.baseUrl}/already-installed`);
    await urlInput.press("Enter");
    await urlInput.blur();
    await shellPage.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="overlay-status"]');
        return el?.textContent?.includes("Built-in Critiqs") ?? false;
      },
      undefined,
      { timeout: 15_000 },
    );
    const builtinCheck = await electronApp.evaluate(async ({ BaseWindow }) => {
      const win = BaseWindow.getAllWindows()[0];
      const views = (win?.contentView.children ?? []) as unknown as Array<{
        webContents?: { executeJavaScript(code: string): Promise<unknown> };
      }>;
      const previewWc = views.find((child) => child.webContents !== undefined)?.webContents;
      return (await previewWc?.executeJavaScript(`({
        builtinRoots: document.querySelectorAll('critiqs-root[data-fixture-builtin="true"]').length,
        injectedOverlays: document.querySelectorAll("div[data-critiqs-host]").length,
      })`)) as { builtinRoots: number; injectedOverlays: number };
    });
    console.log("Built-in guard report:", JSON.stringify(builtinCheck));
    if (builtinCheck.builtinRoots !== 1 || builtinCheck.injectedOverlays !== 0) {
      throw new Error(`Double-mount guard failed: ${JSON.stringify(builtinCheck)}`);
    }
    await captureWindow("05-external-browser-and-builtin-guard.png");

    // B1: Verify shell window refuses navigation away from packaged renderer HTML (run last so
    // Playwright's actionability tracker does not wait on a cancelled navigation).
    await shellPage.evaluate((attackerUrl) => {
      window.location.href = attackerUrl;
    }, `${sample.baseUrl}/app`);
    await shellPage.waitForTimeout(300);
    if (!shellPage.url().includes("dist/renderer/index.html")) {
      throw new Error(`Shell navigation guard failed; navigated to ${shellPage.url()}`);
    }
    const stillPackaged = await electronApp.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      return win?.webContents.getURL() ?? "";
    });
    if (!stillPackaged.includes("dist/renderer/index.html")) {
      throw new Error(`Main BrowserWindow navigated away from packaged renderer: ${stillPackaged}`);
    }
    console.log("Shell navigation guard check passed (stayed on packaged renderer).");

    console.log("All Electron E2E assertions and 5 screenshot captures passed.");
  } finally {
    if (electronApp) {
      const electronProc = electronApp.process();
      await Promise.race([
        electronApp.close().catch(() => undefined),
        Bun.sleep(3_000).then(() => {
          try {
            electronProc.kill("SIGKILL");
          } catch {
            // Ignore already-exited Electron process.
          }
        }),
      ]);
      if (electronProc.exitCode === null) {
        try {
          electronProc.kill("SIGKILL");
        } catch {
          // Ignore already-exited Electron process.
        }
      }
    }
    if (xvfb) {
      try {
        xvfb.proc.kill("SIGKILL");
      } catch {
        // Ignore already-exited Xvfb process.
      }
    }
    await closeServer(sample.server);
    await Promise.all(mockCloud.servers.map(closeServer));
    rmSync(userDataDir, { recursive: true, force: true });
  }
}

void run().catch((error: unknown) => {
  console.error("Desktop verification failed:", error);
  process.exit(1);
});

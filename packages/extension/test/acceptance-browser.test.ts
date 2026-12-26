import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Browser } from "../scripts/acceptance/browser.ts";

test("Browser.launch clears stale DevToolsActivePort before spawning Chrome and keeps the newly written file during polling", async () => {
  const scratch = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "critiqs-browser-launch-"));
  const profile = join(scratch, "profile");
  const playwrightDir = join(scratch, "playwright");
  mkdirSync(profile, { recursive: true });
  mkdirSync(playwrightDir, { recursive: true });

  // Stale HTTP server simulating a leftover DevToolsActivePort from a previous Chrome run on the same profile.
  const staleServer = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
    res.end(JSON.stringify({ webSocketDebuggerUrl: "ws://127.0.0.1:1/stale" }));
  });
  await new Promise<void>((resolve) => staleServer.listen(0, "127.0.0.1", resolve));
  const stalePort = (staleServer.address() as { port: number }).port;

  const cdpUrls: string[] = [];
  // Write a fake playwright-core module so Browser.launch needs neither real Chrome nor npm install.
  writeFileSync(
    join(playwrightDir, "index.mjs"),
    `export const chromium = {
  async connectOverCDP(url) {
    globalThis.__critiqsTestCdpUrls.push(url);
    return {
      contexts: () => [{ on: () => undefined, pages: () => [] }],
      close: async () => undefined,
    };
  },
};
`,
  );

  // Seed a stale DevToolsActivePort pointing at the live stale server.
  const activePortFile = join(profile, "DevToolsActivePort");
  writeFileSync(activePortFile, `${stalePort}\n/devtools/browser/stale\n`);

  // Synthetic Chrome executable: runs a clean Bun DevTools HTTP+WebSocket server, waits past the first 100 ms
  // poll attempt, and writes its fresh port to DevToolsActivePort.
  const fakeChromeScript = join(scratch, "fake-chrome.ts");
  writeFileSync(
    fakeChromeScript,
    `const server = Bun.serve({
  port: 0,
  fetch(request, srv) {
    const url = new URL(request.url);
    if (url.pathname === "/json/version") {
      return Response.json(
        { webSocketDebuggerUrl: \`ws://127.0.0.1:\${srv.port}/devtools/browser/fake\` },
        { headers: { "Access-Control-Allow-Origin": "*" } },
      );
    }
    if (url.pathname === "/devtools/browser/fake" && srv.upgrade(request)) return undefined;
    return new Response("not found", { status: 404 });
  },
  websocket: {
    message(ws, raw) {
      const message = JSON.parse(String(raw));
      const result = message.method === "Target.getTargets" ? { targetInfos: [] } : {};
      ws.send(JSON.stringify({ id: message.id, result }));
    },
  },
});
await Bun.sleep(150);
await Bun.write(${JSON.stringify(activePortFile)}, \`\${server.port}\\n/devtools/browser/fake\\n\`);
await Bun.sleep(10_000);
`,
  );
  const fakeChrome = join(scratch, "fake-chrome.sh");
  writeFileSync(fakeChrome, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fakeChromeScript)}\n`);
  chmodSync(fakeChrome, 0o755);

  const prevChrome = process.env.CHROME_PATH;
  const prevPlaywright = process.env.PLAYWRIGHT_CORE;
  const prevPort = process.env.CRITIQS_DEVTOOLS_PORT;
  (globalThis as { __critiqsTestCdpUrls?: string[] }).__critiqsTestCdpUrls = cdpUrls;

  let browser: Browser | null = null;
  try {
    delete process.env.CRITIQS_DEVTOOLS_PORT;
    process.env.CHROME_PATH = fakeChrome;
    process.env.PLAYWRIGHT_CORE = playwrightDir;

    browser = await Browser.launch({ extensionDir: scratch, scratch, profile, waitForWorker: false });
    expect(browser.debugging).not.toBe(`http://127.0.0.1:${stalePort}`);
    expect(browser.debugging).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(cdpUrls).toEqual([browser.debugging]);
    expect(existsSync(activePortFile)).toBe(true);
  } finally {
    await browser?.close();
    browser?.devtools.close();
    staleServer.close();
    if (prevChrome === undefined) delete process.env.CHROME_PATH;
    else process.env.CHROME_PATH = prevChrome;
    if (prevPlaywright === undefined) delete process.env.PLAYWRIGHT_CORE;
    else process.env.PLAYWRIGHT_CORE = prevPlaywright;
    if (prevPort === undefined) delete process.env.CRITIQS_DEVTOOLS_PORT;
    else process.env.CRITIQS_DEVTOOLS_PORT = prevPort;
    delete (globalThis as { __critiqsTestCdpUrls?: string[] }).__critiqsTestCdpUrls;
    rmSync(scratch, { recursive: true, force: true });
  }
});

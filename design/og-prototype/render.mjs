// Renders design/og-prototype/og.html to og.png (1200x630) and og@2x.png (2400x1260).
// Usage: bun design/og-prototype/render.mjs
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { chromium } from "playwright";

const DIR = new URL("./", import.meta.url).pathname;
const WIDTH = 1200;
const HEIGHT = 630;
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
};

const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname);
  const rel = path === "/" ? "og.html" : path.replace(/^\/+/, "");
  const file = join(DIR, rel);
  if (!file.startsWith(DIR) || !existsSync(file)) {
    res.writeHead(404).end("Not found");
    return;
  }
  res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" });
  res.end(readFileSync(file));
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const url = `http://127.0.0.1:${port}/og.html`;

const CHROME_CANDIDATES = [
  process.env.CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);

const executablePath = CHROME_CANDIDATES.find((candidate) => existsSync(candidate));
const browser = await chromium.launch(executablePath ? { executablePath } : {});
try {
  for (const [scale, filename] of [
    [1, "og.png"],
    [2, "og@2x.png"],
  ]) {
    const context = await browser.newContext({
      viewport: { width: WIDTH, height: HEIGHT },
      deviceScaleFactor: scale,
    });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready);
    const loadedFonts = await page.evaluate(() =>
      [...document.fonts].filter((f) => f.status === "loaded").map((f) => `${f.family}:${f.weight}`),
    );
    const bounds = await page.evaluate(() => {
      const rect = (sel) => {
        const el = document.querySelector(sel);
        const r = el.getBoundingClientRect();
        return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), scrollH: el.scrollHeight, clientH: el.clientHeight };
      };
      return {
        frame: rect(".browser-frame"),
        acme: rect(".acme"),
        thread: rect(".thread-win"),
        reply: rect(".tw-reply"),
        toolbar: rect(".toolbar"),
        crumb: rect(".acme-crumb"),
      };
    });
    if (bounds.reply.bottom > bounds.thread.bottom) {
      throw new Error(`Thread reply bar clipped: reply bottom ${bounds.reply.bottom} > thread bottom ${bounds.thread.bottom}`);
    }
    if (bounds.thread.bottom >= bounds.toolbar.top) {
      throw new Error(`Thread window overlaps toolbar: thread bottom ${bounds.thread.bottom} >= toolbar top ${bounds.toolbar.top}`);
    }
    const outPath = join(DIR, filename);
    await page.screenshot({ path: outPath, clip: { x: 0, y: 0, width: WIDTH, height: HEIGHT } });
    console.log(
      `Rendered ${filename} (${WIDTH * scale}x${HEIGHT * scale}) | thread-to-toolbar gap: ${bounds.toolbar.top - bounds.thread.bottom}px | fonts: ${[...new Set(loadedFonts)].join(", ") || "fallback"}`,
    );
    await context.close();
  }
} finally {
  await browser.close();
  server.close();
}

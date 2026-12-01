// A review link's page never sends its address as a referrer, even after it
// shows a hostile page copy (Chrome). Some Chromium builds apply a
// `<meta name="referrer">` from a document parsed by `DOMParser` to the
// window that parsed it, overriding the page's `Referrer-Policy: no-referrer`
// header, so every later request would carry `/r/<key>`. The unit tests run
// on happy-dom and can't see this.
//
// The check serves page.ts with the review page's headers (`reviewPageHeaders`)
// on one port and a stand-in for the prototype's host on another, which
// records each request's Referer. Cases:
//
// - control: the copy parsed with the page's own DOMParser. It must leak, or
//   this browser doesn't apply parsed policies and the check proves nothing
//   (it fails as inconclusive; set CRITIQS_CHROME to a build that does, such
//   as Chrome for Testing 145).
// - header only: the copy cleaned by the review frame's endpoint and shown by
//   Mockup mode's renderer; no request has a Referer.
// - header and meta: the same, with the page's own `no-referrer` meta tag, as
//   the review page adds.
//
// Run with `bun run --cwd apps/web check:referrer`. It uses the verify kit's
// playwright-core and newest Playwright Chromium when present
// (.agents/skills/verify-critiqs/scripts/setup-tools.sh), else installs
// playwright-core and uses CHROME_PATH or the installed Chrome.
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chrome, playwright } from "../../../scripts/consumer-kit.ts";
import { reviewPageHeaders } from "../vite.config.ts";

const KEY = "rk_check0referrer0key0000000000";

/** CRITIQS_CHROME, else the newest Chromium Playwright downloaded, else Chrome. */
function browserPath(): string {
  if (process.env.CRITIQS_CHROME) return process.env.CRITIQS_CHROME;
  for (const cache of [join(homedir(), "Library/Caches/ms-playwright"), join(homedir(), ".cache/ms-playwright")]) {
    if (!existsSync(cache)) continue;
    const builds = readdirSync(cache).filter((name) => /^chromium-\d+$/.test(name)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)));
    for (const build of builds) {
      for (const inside of [
        "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
        "chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
        "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
        "chrome-linux64/chrome",
        "chrome-linux/chrome",
      ]) {
        const path = join(cache, build, inside);
        if (existsSync(path)) return path;
      }
    }
  }
  return chrome();
}

async function chromium() {
  const tools = join(process.env.VERIFY_CRITIQS_TOOLS ?? join(homedir(), ".cache/verify-critiqs/tools"), "node_modules/playwright-core/index.mjs");
  return (existsSync(tools) ? await import(tools) : await playwright()).chromium;
}

const built = await Bun.build({ entrypoints: [fileURLToPath(new URL("./check-copy-referrer/page.ts", import.meta.url))], target: "browser" });
if (!built.success) throw new AggregateError(built.logs, "page.ts didn't build");
const script = await built.outputs[0]!.text();

const PIXEL = Uint8Array.from(atob("R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=="), (c) => c.charCodeAt(0));
const requests: { path: string; referer: string | null }[] = [];
const prototype = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(request) {
    const path = new URL(request.url).pathname;
    requests.push({ path, referer: request.headers.get("referer") });
    return path.endsWith(".css") ? new Response("img { width: 10px; }", { headers: { "content-type": "text/css" } }) : new Response(PIXEL, { headers: { "content-type": "image/gif" } });
  },
});
const PROTOTYPE = `http://127.0.0.1:${prototype.port}`;

const site = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/page.js") return new Response(script, { headers: { "content-type": "text/javascript" } });
    const meta = url.searchParams.has("meta") ? '<meta name="referrer" content="no-referrer">' : "";
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8">${meta}<title>Review</title></head><body><script type="module" src="/page.js"></script></body></html>`;
    return new Response(html, { headers: { "content-type": "text/html", ...reviewPageHeaders(PROTOTYPE) } });
  },
});

const cases = [
  { name: "control: parsed in the page's own window", query: "control", expectLeak: true },
  { name: "header only: cleaned and shown", query: "", expectLeak: false },
  { name: "header and meta: cleaned and shown", query: "meta", expectLeak: false },
];

const browser = await (await chromium()).launch({ executablePath: browserPath(), args: ["--no-sandbox"] });
console.log(`browser: ${browser.version()}`);
let failed = false;
try {
  for (const { name, query, expectLeak } of cases) {
    requests.length = 0;
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(String(error)));
    await page.goto(`http://localhost:${site.port}/r/${KEY}?prototype=${encodeURIComponent(PROTOTYPE)}&${query}`);
    await page.waitForFunction(() => (window as { checkResult?: string }).checkResult !== undefined, undefined, { timeout: 10_000 });
    const result: string = await page.evaluate(() => (window as { checkResult?: string }).checkResult!);
    const wanted = expectLeak ? ["/after.png"] : ["/after.png", "/copy.png", "/copy.css"];
    for (let waited = 0; waited < 5_000 && !wanted.every((path) => requests.some((seen) => seen.path === path)); waited += 50) await Bun.sleep(50);
    await page.close();
    const seen = requests.map((request) => `${request.path} ${request.referer === null ? "no referer" : `referer ${request.referer}`}`).sort();
    const missing = wanted.filter((path) => !requests.some((request) => request.path === path));
    const leaked = requests.some((request) => request.referer?.includes(`/r/${KEY}`));
    const ok = missing.length === 0 && errors.length === 0 && !result.startsWith("error") && leaked === expectLeak;
    if (!ok) failed = true;
    const verdict = ok ? "pass" : expectLeak && missing.length === 0 && !leaked ? "inconclusive (this browser doesn't apply a parsed referrer policy)" : "fail";
    console.log(`${verdict}  ${name}: ${result}; ${seen.join(", ")}${missing.length > 0 ? `; never requested: ${missing.join(", ")}` : ""}${errors.length > 0 ? `; page errors: ${errors.join("; ")}` : ""}`);
  }
} finally {
  await browser.close();
  site.stop(true);
  prototype.stop(true);
}
process.exit(failed ? 1 : 0);

// Real-browser verification of PostHog's outgoing HTTP payloads against the
// production Vite build of apps/web. Intercepts PostHog hosts in headless
// Chromium and decodes every POST /e/ request body to prove:
//
// 1. Repro 1 (query & campaign params + form submit):
//    Opening /r/fake-key?token=abc&email=a@b.com&utm_source=email_leak&gclid=gclid_leak#frag,
//    clicking a button, and submitting a form sends $pageview and click $autocapture
//    without any $session_entry_*, utm_*, click IDs, submit autocapture, secrets,
//    cookies, or browser storage.
// 2. Repro 2a (unsafe-url search referrer):
//    Navigating from http://www.google.com/search?q=secret+acme+project with
//    <meta name="referrer" content="unsafe-url"> to /start sends $referrer="[address]"
//    and never leaks $search_engine, ph_keyword, $session_entry_*, "google", or the query.
// 3. Repro 2b (default referrer policy):
//    Navigating from http://www.google.com/search?q=secret+acme+project under the
//    browser's default referrer policy to /start never leaks $search_engine or "google".
// 4. No-key production build:
//    Building without VITE_POSTHOG_KEY emits no posthog-js code and makes zero
//    requests to PostHog hosts in Chromium.
//
// Run with `bun run --cwd apps/web check:posthog`.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { chrome, playwright } from "../../../scripts/consumer-kit.ts";
import { reviewHeadersFor } from "../vite.config.ts";

const WEB_DIR = fileURLToPath(new URL("..", import.meta.url));
const FAKE_KEY = "phc_test_key_00000000000000000000000000";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
};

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

function buildApp(outDir: string, posthogKey?: string) {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.VITE_POSTHOG_KEY;
  delete env.VITE_POSTHOG_HOST;
  delete env.SENTRY_AUTH_TOKEN;
  if (posthogKey !== undefined) env.VITE_POSTHOG_KEY = posthogKey;
  const result = Bun.spawnSync(["bunx", "vite", "build", "--outDir", outDir, "--emptyOutDir"], {
    cwd: WEB_DIR,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(`vite build failed:\n${result.stdout.toString()}\n${result.stderr.toString()}`);
  }
}

function serveDist(dir: string) {
  return Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const url = new URL(request.url);
      const candidate = join(dir, url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, ""));
      if (existsSync(candidate) && !candidate.endsWith("/")) {
        const file = Bun.file(candidate);
        if (file.size > 0) {
          const contentType = MIME[extname(candidate)] ?? "application/octet-stream";
          return new Response(file, { headers: { "content-type": contentType } });
        }
      }
      const headers = reviewHeadersFor(url.pathname, undefined) ?? {};
      return new Response(Bun.file(join(dir, "index.html")), {
        headers: { "content-type": "text/html; charset=utf-8", ...headers },
      });
    },
  });
}

type DecodedPost = {
  url: string;
  rawText: string;
  events: Array<{ event: string; properties?: Record<string, unknown>; $set?: Record<string, unknown>; $set_once?: Record<string, unknown> }>;
};

function decodePostBody(url: string, buffer: Buffer | null): DecodedPost {
  if (!buffer || buffer.length === 0) return { url, rawText: "", events: [] };
  const parsedUrl = new URL(url);
  const compression = parsedUrl.searchParams.get("compression");
  let decodedText: string;
  if (compression === "gzip-js" || (buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b)) {
    decodedText = gunzipSync(buffer).toString("utf8");
  } else {
    const raw = buffer.toString("utf8");
    if (compression === "base64") {
      const data = new URLSearchParams(raw).get("data") ?? raw;
      decodedText = Buffer.from(data, "base64").toString("utf8");
    } else if (raw.startsWith("data=")) {
      const data = new URLSearchParams(raw).get("data") ?? raw;
      decodedText = data.trim().startsWith("{") || data.trim().startsWith("[") ? data : Buffer.from(data, "base64").toString("utf8");
    } else {
      decodedText = raw;
    }
  }
  const parsed = JSON.parse(decodedText) as DecodedPost["events"] | DecodedPost["events"][number] | { batch?: DecodedPost["events"] };
  const events = Array.isArray(parsed)
    ? parsed
    : "batch" in parsed && Array.isArray(parsed.batch)
      ? parsed.batch
      : [parsed as DecodedPost["events"][number]];
  return { url, rawText: decodedText, events };
}

function collectKeys(events: DecodedPost["events"]): string[] {
  const keys: string[] = [];
  const walk = (value: unknown) => {
    if (typeof value !== "object" || value === null) return;
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    for (const [k, v] of Object.entries(value)) {
      keys.push(k);
      walk(v);
    }
  };
  for (const event of events) {
    walk(event.properties);
    walk(event.$set);
    walk(event.$set_once);
  }
  return keys;
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const REAL_CHROME_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36";

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "*",
};

async function interceptPostHog(page: any, posts: DecodedPost[]) {
  await page.route("**/*posthog.com/**", async (route: any) => {
    const req = route.request();
    if (req.method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: CORS_HEADERS });
      return;
    }
    const reqUrl = req.url();
    if (new URL(reqUrl).pathname.startsWith("/e")) {
      posts.push(decodePostBody(reqUrl, req.postDataBuffer()));
      await route.fulfill({ status: 200, headers: CORS_HEADERS, contentType: "application/json", body: JSON.stringify({ status: 1 }) });
      return;
    }
    await route.fulfill({ status: 200, headers: CORS_HEADERS, contentType: "application/json", body: JSON.stringify({ autocapture_opt_out: false }) });
  });
}

const workDir = mkdtempSync(join(tmpdir(), "critiqs-posthog-wire-"));
const withKeyDir = join(workDir, "with-key");
const noKeyDir = join(workDir, "no-key");
buildApp(withKeyDir, FAKE_KEY);
buildApp(noKeyDir);

const withKeyServer = serveDist(withKeyDir);
const noKeyServer = serveDist(noKeyDir);
const withKeyOrigin = `http://127.0.0.1:${withKeyServer.port}`;
const noKeyOrigin = `http://127.0.0.1:${noKeyServer.port}`;

const browser = await (await chromium()).launch({
  executablePath: browserPath(),
  args: ["--no-sandbox", "--disable-blink-features=AutomationControlled"],
});
console.log(`browser: ${browser.version()}`);

try {
  // Check 1: Repro 1 — query & campaign params + click + form submit
  {
    const context = await browser.newContext({ userAgent: REAL_CHROME_UA });
    const page = await context.newPage();
    const posts: DecodedPost[] = [];
    await interceptPostHog(page, posts);

    await page.goto(
      `${withKeyOrigin}/r/fake-key?token=abc&email=a@b.com&utm_source=email_leak&gclid=gclid_leak#frag`,
      { waitUntil: "domcontentloaded" },
    );
    await page.waitForTimeout(1500);

    // Inject a visible button and form inside the page, click the button and submit the form.
    await page.evaluate(() => {
      const btn = document.createElement("button");
      btn.id = "qa-click-btn";
      btn.textContent = "Secret Customer Button staging.acme-internal.com";
      document.body.appendChild(btn);

      const form = document.createElement("form");
      form.id = "qa-submit-form";
      form.addEventListener("submit", (e) => e.preventDefault());
      const input = document.createElement("input");
      input.value = "MySecretTypedInput99";
      form.appendChild(input);
      document.body.appendChild(form);
    });
    await page.click("#qa-click-btn");
    await page.evaluate(() => {
      document.getElementById("qa-submit-form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    // Wait for PostHog's batch flush interval (3s) plus margin.
    for (let waited = 0; waited < 6000 && posts.flatMap((p) => p.events).filter((e) => e.event === "$autocapture").length === 0; waited += 100) {
      await page.waitForTimeout(100);
    }

    const storage = await page.evaluate(() => ({
      cookie: document.cookie,
      local: localStorage.length,
      session: sessionStorage.length,
    }));
    const cookies = await context.cookies();
    await context.close();

    const events = posts.flatMap((p) => p.events);
    const names = events.map((e) => e.event);
    assert(names.includes("$pageview"), `Repro 1 missing $pageview (got ${JSON.stringify(names)})`);
    assert(names.includes("$autocapture"), `Repro 1 missing click $autocapture (got ${JSON.stringify(names)})`);

    const autocaptures = events.filter((e) => e.event === "$autocapture");
    assert(!autocaptures.some((e) => e.properties?.$event_type === "submit"), "Repro 1 captured a submit event");
    const keys = collectKeys(events);
    const sessionEntryKeys = keys.filter((k) => k.toLowerCase().startsWith("$session_entry_"));
    assert(sessionEntryKeys.length === 0, `Repro 1 leaked $session_entry_* keys: ${sessionEntryKeys.join(", ")}`);
    const utmKeys = keys.filter((k) => /^\$?utm_/i.test(k));
    assert(utmKeys.length === 0, `Repro 1 leaked utm keys: ${utmKeys.join(", ")}`);
    const clickIdKeys = keys.filter((k) => /^\$?(?:gclid|gad_source|gclsrc|dclid|gbraid|wbraid|fbclid|msclkid|twclid|li_fat_id|mc_cid|igshid|ttclid)$/i.test(k));
    assert(clickIdKeys.length === 0, `Repro 1 leaked click ID keys: ${clickIdKeys.join(", ")}`);

    const wireText = posts.map((p) => `${p.url}\n${p.rawText}`).join("\n");
    for (const leak of ["fake-key", "token=abc", "a@b.com", "email_leak", "gclid_leak", "#frag", "staging.acme-internal.com", "MySecretTypedInput99"]) {
      assert(!wireText.includes(leak), `Repro 1 wire payload leaked ${JSON.stringify(leak)}`);
    }
    assert(storage.cookie === "" && cookies.length === 0 && storage.local === 0 && storage.session === 0, `Repro 1 wrote storage/cookies: ${JSON.stringify({ storage, cookies })}`);
    console.log(`pass  repro 1 (query/campaign/click-id/submit): ${events.length} events across ${posts.length} POST /e/ requests, 0 leaks`);
  }

  // Check 2: Repro 2a (unsafe-url search referrer) and Repro 2b (default referrer policy)
  for (const mode of ["unsafe-url", "default"] as const) {
    const context = await browser.newContext({ userAgent: REAL_CHROME_UA });
    const page = await context.newPage();
    const posts: DecodedPost[] = [];

    await page.route("http://www.google.com/**", async (route: any) => {
      const meta = mode === "unsafe-url" ? '<meta name="referrer" content="unsafe-url">' : "";
      await route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: `<!doctype html><html><head>${meta}</head><body><a id="go" href="${withKeyOrigin}/start">Open Critiqs</a></body></html>`,
      });
    });

    await interceptPostHog(page, posts);

    await page.goto("http://www.google.com/search?q=secret+acme+project", { waitUntil: "domcontentloaded" });
    await Promise.all([page.waitForURL(`${withKeyOrigin}/start`), page.click("#go")]);

    const actualReferrer: string = await page.evaluate(() => document.referrer);
    if (mode === "unsafe-url") {
      assert(actualReferrer === "http://www.google.com/search?q=secret+acme+project", `Expected full unsafe-url referrer, got ${JSON.stringify(actualReferrer)}`);
    } else {
      assert(actualReferrer === "http://www.google.com/", `Expected origin-only referrer, got ${JSON.stringify(actualReferrer)}`);
    }

    for (let waited = 0; waited < 6000 && posts.flatMap((p) => p.events).filter((e) => e.event === "$pageview").length === 0; waited += 100) {
      await page.waitForTimeout(100);
    }
    await context.close();

    const events = posts.flatMap((p) => p.events);
    const pageview = events.find((e) => e.event === "$pageview");
    assert(pageview, `Repro 2 (${mode}) missing $pageview`);
    assert(pageview.properties?.$referrer === "[address]", `Repro 2 (${mode}) expected $referrer="[address]", got ${JSON.stringify(pageview.properties?.$referrer)}`);
    assert(pageview.properties?.$referring_domain === "[address]", `Repro 2 (${mode}) expected $referring_domain="[address]", got ${JSON.stringify(pageview.properties?.$referring_domain)}`);

    const keys = collectKeys(events);
    assert(!keys.includes("$search_engine"), `Repro 2 (${mode}) leaked $search_engine`);
    assert(!keys.includes("ph_keyword"), `Repro 2 (${mode}) leaked ph_keyword`);
    const sessionEntryKeys = keys.filter((k) => k.toLowerCase().startsWith("$session_entry_"));
    assert(sessionEntryKeys.length === 0, `Repro 2 (${mode}) leaked $session_entry_* keys: ${sessionEntryKeys.join(", ")}`);

    const wireText = posts.map((p) => p.rawText).join("\n").toLowerCase();
    for (const leak of ["google", "secret acme project", "secret+acme+project", "secret", "acme", "ph_keyword", "search_engine"]) {
      assert(!wireText.includes(leak), `Repro 2 (${mode}) wire payload leaked ${JSON.stringify(leak)}`);
    }
    console.log(`pass  repro 2 (${mode}, document.referrer=${actualReferrer}): ${events.length} events, $referrer="[address]", 0 leaks`);
  }

  // Check 3: No-key production build loads no posthog chunk and makes zero PostHog requests
  {
    const noKeyAssets = readdirSync(join(noKeyDir, "assets")).filter((f) => f.endsWith(".js"));
    for (const file of noKeyAssets) {
      const text = readFileSync(join(noKeyDir, "assets", file), "utf8");
      assert(!text.includes("us.i.posthog.com") && !text.includes("ph_keyword"), `No-key asset ${file} contains posthog-js`);
    }
    const context = await browser.newContext({ userAgent: REAL_CHROME_UA });
    const page = await context.newPage();
    const posthogRequests: string[] = [];
    page.on("request", (req: any) => {
      if (req.url().includes("posthog")) posthogRequests.push(req.url());
    });
    await page.goto(`${noKeyOrigin}/start`, { waitUntil: "networkidle" });
    await context.close();
    assert(posthogRequests.length === 0, `No-key build made PostHog requests: ${posthogRequests.join(", ")}`);
    console.log(`pass  no-key production build: 0 posthog chunks, 0 PostHog requests`);
  }
} finally {
  await browser.close();
  withKeyServer.stop(true);
  noKeyServer.stop(true);
  rmSync(workDir, { recursive: true, force: true });
}

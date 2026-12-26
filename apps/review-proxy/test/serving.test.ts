import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import http from "node:http";
import { DEFAULT_LIMITS, parseProxyConfig, type ProxyConfig, proxyPolicy } from "../src/config.ts";
import { memoryDirectory, type MemoryLease, type ReviewResolution } from "../src/directory.ts";
import { createEgress } from "../src/egress.ts";
import { cachedReputation, fixtureReputation } from "../src/reputation.ts";
import { createReviewProxy } from "../src/server.ts";
import { markReviewFrame, refusedByProxy } from "../runtime/shim.ts";
import { close, listen, PUBLIC_A, PUBLIC_B, testWeb, v4 } from "./fixtures.ts";

// How the proxy serves what comes back, and how its limits treat real
// viewers, each reproduced against the real handler and pinned connector:
//
// - a response is a page if a browser would render it as a document,
//   whatever its label: the proxy reads the type the way a browser does (the
//   last valid type of a list, any case), rewrites HTML, and serves anything
//   else so that it can never be the frame's document;
// - every response says nosniff;
// - the per-client lookup limit holds under a burst, and never refuses a
//   frame host the proxy has seen live;
// - reads over a lease's share wait their turn, briefly, instead of failing,
//   while one link or one site still can't hold the whole process;
// - a browser that stops reading gives its read back within seconds;
// - a file the proxy refuses says so, for the frame's notice.

const LABEL = `v-${"a".repeat(26)}`;
const label = (index: number) => `v-${"abcdefghijklmnopqrstuvwxyz234567"[index]!.repeat(26)}`;
const randomLabel = () => `v-${Array.from({ length: 26 }, () => "abcdefghijklmnopqrstuvwxyz234567"[Math.floor(Math.random() * 32)]).join("")}`;
const DOMAIN = "review.localhost:5120";
const config = parseProxyConfig({
  CRITIQS_PROXY_DOMAIN: `http://${DOMAIN}`,
  CRITIQS_WEB_ORIGINS: "http://web.localhost:5110",
  CRITIQS_PROXY_BACKEND: "http://convex.localhost:5111",
  CRITIQS_PROXY_SECRET: "a-test-secret-that-is-long-enough-to-pass",
});
const RUNTIME = "runtime.0123456789abcdef.js";

const XHTML = '<html xmlns="http://www.w3.org/1999/xhtml"><body><a id="a" href="http://evil.example/clicked">leave</a></body></html>';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="http://evil.example/svg"><text y="20">leave</text></a></svg>';
/** Content types a browser renders as a document, or that the proxy doesn't know: never served as one. */
const NOT_PAGES: Record<string, [string | null, string]> = {
  "/xml": ["text/xml", XHTML],
  "/app-xml": ["application/xml", XHTML],
  "/svg": ["image/svg+xml", SVG],
  "/rss": ["application/rss+xml", XHTML],
  "/xsl": ["application/xslt+xml", XHTML],
  "/mixed": ["multipart/x-mixed-replace; boundary=x", `--x\r\nContent-Type: text/html\r\n\r\n${XHTML}\r\n--x--`],
  "/pdf": ["application/pdf", "%PDF-1.4"],
  "/plain": ["text/plain", XHTML],
  "/none": [null, XHTML],
  "/unknown": ["application/x-critiqs-unknown", XHTML],
  "/html-then-plain": ["text/html, text/plain", XHTML],
  "/smuggled-charset": ['image/png; charset="utf-8, text/html"', XHTML],
  "/bad-type": ["html", XHTML],
};
/** Labels a browser reads as HTML: always the proxy's rewritten page. */
const PAGES: Record<string, string> = {
  "/comma": "text/plain, text/html",
  "/upper": "TEXT/HTML; Charset=UTF-8",
  "/quoted": 'text/plain;a="b,c", text/html',
  "/star-then-html": "*/*, text/html",
  "/xhtml": "application/xhtml+xml",
};

const BIG = Buffer.alloc(15 * 1024 * 1024, 7);
const primary = http.createServer((request, response) => {
  const path = request.url ?? "/";
  const notPage = NOT_PAGES[path];
  if (notPage !== undefined) {
    response.writeHead(200, notPage[0] === null ? {} : { "Content-Type": notPage[0] });
    return void response.end(notPage[1]);
  }
  if (PAGES[path] !== undefined) {
    response.writeHead(200, { "Content-Type": PAGES[path]! });
    return void response.end(XHTML);
  }
  if (path.startsWith("/img/")) {
    // An image that takes 60 ms, as a real one over the internet does.
    return void setTimeout(() => {
      response.writeHead(200, { "Content-Type": "image/png" });
      response.end("png");
    }, 60);
  }
  if (path === "/big.bin") {
    response.writeHead(200, { "Content-Type": "application/octet-stream" });
    return void response.end(BIG);
  }
  if (path === "/style.css") {
    response.writeHead(200, { "Content-Type": "text/css" });
    return void response.end("body{color:red}");
  }
  if (path === "/hang.js") {
    response.writeHead(200, { "Content-Type": "text/javascript" });
    return void response.write("/");
  }
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  response.end("<!doctype html><p>page</p>");
});
const cdn = http.createServer((_request, response) => {
  response.writeHead(200, { "Content-Type": "text/html" });
  response.end("<p>not an image</p>");
});

let ports = { primary: 0, cdn: 0 };
beforeAll(async () => {
  ports = { primary: await listen(primary), cdn: await listen(cdn) };
});
afterAll(async () => {
  await Promise.all([close(primary), close(cdn)]);
});

const lease = (overrides: Partial<MemoryLease> = {}): MemoryLease => ({
  label: LABEL,
  linkId: "link-1",
  leaseId: "lease-1",
  origin: "http://proto.example.com",
  assetOrigins: [],
  expiresAt: Date.now() + 600_000,
  ...overrides,
});

function setup(
  options: {
    config?: ProxyConfig;
    leases?: MemoryLease[];
    lookupMs?: number;
    now?: () => number;
    resolve?: (name: string, next: () => Promise<ReviewResolution | null>, signal?: AbortSignal) => Promise<ReviewResolution | null>;
  } = {},
) {
  const settings = options.config ?? config;
  const web = testWeb({ "proto.example.com": [v4(PUBLIC_A)], "cdn.example.net": [v4(PUBLIC_B)] }, { [PUBLIC_A]: ports.primary, [PUBLIC_B]: ports.cdn });
  const reputation = cachedReputation(fixtureReputation());
  const policy = proxyPolicy(settings);
  const directory = memoryDirectory(options.leases ?? [lease()], options.now);
  let lookups = 0;
  const counted = {
    ...directory,
    resolve: async (name: string, signal?: AbortSignal) => {
      lookups++;
      if (options.resolve !== undefined) return await options.resolve(name, () => directory.resolve(name), signal);
      if (options.lookupMs !== undefined) {
        await new Promise<void>((resolve, reject) => {
          if (signal?.aborted) return reject(signal.reason ?? new Error("aborted"));
          const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
          }, options.lookupMs);
          const onAbort = () => {
            clearTimeout(timer);
            reject(signal?.reason ?? new Error("aborted"));
          };
          signal?.addEventListener("abort", onAbort, { once: true });
        });
      }
      return await directory.resolve(name);
    },
  };
  const proxy = createReviewProxy(settings, {
    directory: counted,
    egress: {
      primary: createEgress({ web, policy, reputation, userAgent: settings.userAgent, limits: settings.limits, reputationScope: "path" }),
      asset: createEgress({ web, policy, reputation, userAgent: settings.assetUserAgent, limits: settings.limits, reputationScope: "origin" }),
    },
    assets: { runtime: { file: RUNTIME, body: "/* runtime */" }, layer: { file: "layer.0123456789abcdef.js", body: "/* layer */" } },
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  return { proxy, directory, lookups: () => lookups };
}

type Ask = RequestInit & { host?: string; dest?: string | null; client?: string };
const ask = (proxy: ReturnType<typeof setup>["proxy"], path: string, init: Ask = {}) => {
  const headers = new Headers(init.headers);
  if (init.dest !== null) headers.set("sec-fetch-dest", init.dest ?? "iframe");
  const host = init.host ?? `${LABEL}.${DOMAIN}`;
  headers.set("host", host);
  return proxy.fetch(new Request(`http://${host}${path}`, { ...init, headers }), { client: init.client ?? "203.0.113.7" });
};

describe("a response is a page if a browser would show it as one", () => {
  for (const [path, type] of Object.entries(PAGES)) {
    for (const dest of ["iframe", "empty", null] as const) {
      test(`${JSON.stringify(type)} asked for as ${dest ?? "nothing"} is the rewritten page`, async () => {
        const { proxy } = setup();
        const response = await ask(proxy, path, { dest });
        const body = await response.text();
        expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
        expect(body).toContain(RUNTIME);
        expect(body).toContain("/__critiqs/leave?");
        expect(response.headers.get("content-security-policy")).toContain("default-src 'self'");
        expect(response.headers.get("content-disposition")).toBeNull();
      });
    }
  }
  for (const [path, [type]] of Object.entries(NOT_PAGES)) {
    for (const dest of ["iframe", "empty", "image", null] as const) {
      test(`${JSON.stringify(type)} asked for as ${dest ?? "nothing"} can't be the frame's document`, async () => {
        const { proxy } = setup();
        const response = await ask(proxy, path, { dest });
        const body = await response.text();
        // A navigation to it is a download, which the frame's sandbox refuses; files loaded by the page don't read this header.
        expect(response.headers.get("content-disposition")).toBe("attachment");
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        expect(response.headers.get("content-security-policy")).toContain("sandbox");
        // The browser sees only the type the proxy read, never a list it could read differently.
        expect(response.headers.get("content-type") ?? "").not.toContain(",");
        expect(body).not.toContain(RUNTIME);
      });
    }
  }
  test("a file the page loads still works: an SVG image keeps its type and body", async () => {
    const { proxy } = setup();
    const response = await ask(proxy, "/svg", { dest: "image" });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/svg+xml");
    expect(await response.text()).toBe(SVG);
  });
  test("a charset and a multipart boundary are kept, other parameters are not", async () => {
    const { proxy } = setup();
    const response = await ask(proxy, "/mixed", { dest: "empty" });
    // An MJPEG stream in an <img> can't be read without its boundary; a navigation to it is still a download.
    expect(response.headers.get("content-type")).toBe('multipart/x-mixed-replace; boundary="x"');
    expect(response.headers.get("content-disposition")).toBe("attachment");

    // An unsafe quoted charset containing a comma is stripped instead of being re-emitted unquoted.
    const smuggled = await ask(proxy, "/smuggled-charset", { dest: "image" });
    expect(smuggled.headers.get("content-type")).toBe("image/png");
    await smuggled.arrayBuffer();
  });
});

describe("every response says nosniff", () => {
  const cases: [string, Ask & { path: string }][] = [
    ["a page", { path: "/" }],
    ["a stylesheet", { path: "/style.css", dest: "style" }],
    ["a file", { path: "/img/1.png", dest: "image" }],
    ["the runtime", { path: `/__critiqs/${RUNTIME}`, dest: "script" }],
    ["a top-level open", { path: "/", dest: "document" }],
    ["an unknown frame host", { path: "/", host: `${label(9)}.${DOMAIN}` }],
    ["another domain", { path: "/", host: "evil.example" }],
    ["a write", { path: "/", method: "POST", body: "x" }],
    ["an upgrade", { path: "/", headers: { upgrade: "websocket" } }],
    ["an address too long", { path: `/${"a".repeat(5_000)}` }],
  ];
  for (const [name, { path, ...init }] of cases) {
    test(name, async () => {
      const { proxy } = setup();
      const response = await ask(proxy, path, init);
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      await response.arrayBuffer();
    });
  }
});

describe("the per-client lookup limit", () => {
  test("holds under a burst: 150 random hosts at once reach the directory at most 30 times", async () => {
    const { proxy, lookups } = setup({ lookupMs: 40 });
    const statuses = await Promise.all(Array.from({ length: 150 }, () => ask(proxy, "/", { host: `${randomLabel()}.${DOMAIN}` }).then((response) => response.status)));
    expect(statuses.every((status) => status === 404)).toBe(true);
    expect(lookups()).toBeLessThanOrEqual(DEFAULT_LIMITS.lookupMissesPerClient);
  });
  test("never refuses a frame host the proxy has seen live, for the client that used up its misses", async () => {
    const { proxy } = setup();
    expect((await ask(proxy, "/")).status).toBe(200);
    for (let index = 0; index < 40; index++) await ask(proxy, "/", { host: `${randomLabel()}.${DOMAIN}` });
    expect((await ask(proxy, "/")).status).toBe(200);
  });
  test("nor for another viewer on the same IPv6 /64", async () => {
    const { proxy } = setup({ leases: [lease(), lease({ label: label(1), leaseId: "lease-2" })] });
    expect((await ask(proxy, "/", { client: "2001:db8:1:2::10" })).status).toBe(200);
    expect((await ask(proxy, "/", { host: `${label(1)}.${DOMAIN}`, client: "2001:db8:1:2::11" })).status).toBe(200);
    await Promise.all(Array.from({ length: 150 }, () => ask(proxy, "/", { host: `${randomLabel()}.${DOMAIN}`, client: "2001:db8:1:2::99" })));
    expect((await ask(proxy, "/", { client: "2001:db8:1:2::10" })).status).toBe(200);
    expect((await ask(proxy, "/", { host: `${label(1)}.${DOMAIN}`, client: "2001:db8:1:2::11" })).status).toBe(200);
  });
  test("a host seen live is still asked about, so a link turned off stops serving at once", async () => {
    const { proxy, directory } = setup();
    expect((await ask(proxy, "/")).status).toBe(200);
    for (let index = 0; index < 40; index++) await ask(proxy, "/", { host: `${randomLabel()}.${DOMAIN}` });
    directory.paused.add("link-1");
    expect((await ask(proxy, "/")).status).toBe(404);
  });
  test("aborting the first of two concurrent lookups for an unknown host still records the miss when the second settles", async () => {
    const { proxy, lookups } = setup({ lookupMs: 25 });
    const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
    const uniqueLabel = (index: number) =>
      `v-z${alphabet[index % 32]!.repeat(23)}${alphabet[Math.floor(index / 32) % 32]!}${alphabet[index % 32]!}`;
    for (let index = 0; index < DEFAULT_LIMITS.lookupMissesPerClient + 10; index++) {
      const host = `${uniqueLabel(index)}.${DOMAIN}`;
      const abort = new AbortController();
      const first = proxy.fetch(new Request(`http://${host}/`, { headers: { host, "sec-fetch-dest": "iframe" }, signal: abort.signal }), { client: "198.51.100.77" });
      const second = proxy.fetch(new Request(`http://${host}/`, { headers: { host, "sec-fetch-dest": "iframe" } }), { client: "198.51.100.77" });
      abort.abort();
      const [firstRes, secondRes] = await Promise.all([first, second]);
      expect(firstRes.status).toBe(index < DEFAULT_LIMITS.lookupMissesPerClient ? 503 : 404);
      expect(secondRes.status).toBe(404);
    }
    // Exactly 1 shared directory call per allowed miss (reused by both concurrent callers), then blocked at the limit.
    expect(lookups()).toBe(DEFAULT_LIMITS.lookupMissesPerClient);
    const beforeExtra = lookups();
    expect((await ask(proxy, "/", { host: `${uniqueLabel(999)}.${DOMAIN}`, client: "198.51.100.77" })).status).toBe(404);
    expect(lookups()).toBe(beforeExtra);
  });
  test("many concurrent requests for one unknown host count as one miss, not many", async () => {
    const { proxy, lookups } = setup({ lookupMs: 25 });
    const host = `${randomLabel()}.${DOMAIN}`;
    const responses = await Promise.all(Array.from({ length: 10 }, () => ask(proxy, "/", { host, client: "198.51.100.88" })));
    expect(responses.every((res) => res.status === 404)).toBe(true);
    // Only 1 miss was consumed, so 29 more distinct unknown hosts still reach the directory before the 30-miss limit kicks in.
    const afterBurst = lookups();
    for (let index = 0; index < DEFAULT_LIMITS.lookupMissesPerClient - 1; index++) {
      await ask(proxy, "/", { host: `${randomLabel()}.${DOMAIN}`, client: "198.51.100.88" });
    }
    expect(lookups() - afterBurst).toBe(DEFAULT_LIMITS.lookupMissesPerClient - 1);
    const atLimit = lookups();
    expect((await ask(proxy, "/", { host: `${randomLabel()}.${DOMAIN}`, client: "198.51.100.88" })).status).toBe(404);
    expect(lookups()).toBe(atLimit);
  });

  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((res) => {
      resolve = res;
    });
    return { promise, resolve };
  };
  const raceAbort = <T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> => {
    if (signal === undefined) return promise;
    if (signal.aborted) return Promise.reject(signal.reason ?? new Error("aborted"));
    return new Promise<T>((resolve, reject) => {
      const stop = () => reject(signal.reason ?? new Error("aborted"));
      signal.addEventListener("abort", stop, { once: true });
      void promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
    });
  };
  const flushMicrotasks = async () => {
    for (let index = 0; index < 5; index++) await Promise.resolve();
  };
  const distinctLabel = (prefix: string, index: number) => {
    const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
    return `v-${prefix}${alphabet[index % 32]!.repeat(23)}${alphabet[Math.floor(index / 32) % 32]!}${alphabet[index % 32]!}`;
  };

  test("single caller aborting before an unknown-host lookup settles still records the miss and hits the cap", async () => {
    const gates: { started: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> }[] = [];
    const { proxy, lookups } = setup({
      resolve: (_name, next, signal) => {
        const gate = gates.shift();
        if (gate === undefined) return raceAbort(next(), signal);
        gate.started.resolve();
        const settled = gate.release.promise.then(() => next());
        return raceAbort(settled, signal);
      },
    });
    const client = "198.51.100.91";
    for (let index = 0; index < DEFAULT_LIMITS.lookupMissesPerClient + 5; index++) {
      const gate = { started: deferred(), release: deferred() };
      if (index < DEFAULT_LIMITS.lookupMissesPerClient) gates.push(gate);
      const host = `${distinctLabel("s", index)}.${DOMAIN}`;
      const abort = new AbortController();
      const pendingRequest = ask(proxy, "/", { host, client, signal: abort.signal });
      if (index < DEFAULT_LIMITS.lookupMissesPerClient) {
        await gate.started.promise;
        abort.abort();
        expect((await pendingRequest).status).toBe(503);
        gate.release.resolve();
        await flushMicrotasks();
      } else {
        abort.abort();
        expect((await pendingRequest).status).toBe(404);
      }
    }
    expect(lookups()).toBe(DEFAULT_LIMITS.lookupMissesPerClient);
    const beforeExtra = lookups();
    expect((await ask(proxy, "/", { host: `${distinctLabel("s", 999)}.${DOMAIN}`, client })).status).toBe(404);
    expect(lookups()).toBe(beforeExtra);
  });

  test("a burst of aborted unknown-host lookups stays bounded while in flight and records misses once settled", async () => {
    const release = deferred();
    let started = 0;
    const { proxy, lookups } = setup({
      resolve: (_name, next, signal) => {
        started++;
        const settled = release.promise.then(() => next());
        return raceAbort(settled, signal);
      },
    });
    const client = "198.51.100.95";
    const controllers = Array.from({ length: DEFAULT_LIMITS.lookupMissesPerClient + 15 }, () => new AbortController());
    const requests = controllers.map((controller, index) => ask(proxy, "/", { host: `${distinctLabel("b", index)}.${DOMAIN}`, client, signal: controller.signal }));
    for (const controller of controllers) controller.abort();
    const responses = await Promise.all(requests);
    expect(responses.filter((response) => response.status === 503).length).toBe(DEFAULT_LIMITS.lookupMissesPerClient);
    expect(responses.filter((response) => response.status === 404).length).toBe(15);
    expect(started).toBe(DEFAULT_LIMITS.lookupMissesPerClient);
    // While those 30 background lookups are still unsettled, another unknown host is still refused immediately.
    expect((await ask(proxy, "/", { host: `${distinctLabel("b", 998)}.${DOMAIN}`, client })).status).toBe(404);
    expect(lookups()).toBe(DEFAULT_LIMITS.lookupMissesPerClient);
    release.resolve();
    await flushMicrotasks();
    // After settling, all 30 misses are recorded and pending is cleaned up; new unknown hosts stay blocked.
    expect((await ask(proxy, "/", { host: `${distinctLabel("b", 999)}.${DOMAIN}`, client })).status).toBe(404);
    expect(lookups()).toBe(DEFAULT_LIMITS.lookupMissesPerClient);
  });

  test("multiple concurrent callers all aborting before an unknown-host lookup settles record the miss exactly once", async () => {
    const started = deferred();
    const release = deferred();
    const inFlight = new Map<string, Promise<ReviewResolution | null>>();
    const { proxy, lookups } = setup({
      resolve: (name, next, signal) => {
        let shared = inFlight.get(name);
        if (shared === undefined && name === distinctLabel("m", 0)) {
          started.resolve();
          shared = release.promise.then(() => next()).finally(() => inFlight.delete(name));
          inFlight.set(name, shared);
        }
        return raceAbort(shared ?? next(), signal);
      },
    });
    const client = "198.51.100.92";
    const host = `${distinctLabel("m", 0)}.${DOMAIN}`;
    const controllers = Array.from({ length: 5 }, () => new AbortController());
    const requests = controllers.map((controller) => ask(proxy, "/", { host, client, signal: controller.signal }));
    await started.promise;
    for (const controller of controllers) controller.abort();
    const responses = await Promise.all(requests);
    expect(responses.every((response) => response.status === 503)).toBe(true);
    release.resolve();
    await flushMicrotasks();

    const afterGroup = lookups();
    for (let index = 1; index <= DEFAULT_LIMITS.lookupMissesPerClient - 1; index++) {
      expect((await ask(proxy, "/", { host: `${distinctLabel("m", index)}.${DOMAIN}`, client })).status).toBe(404);
    }
    // Exactly 29 more distinct hosts reach the directory, proving the 5 aborted callers recorded 1 miss (not 0 or 5).
    expect(lookups() - afterGroup).toBe(DEFAULT_LIMITS.lookupMissesPerClient - 1);
    const atLimit = lookups();
    expect((await ask(proxy, "/", { host: `${distinctLabel("m", 999)}.${DOMAIN}`, client })).status).toBe(404);
    expect(lookups()).toBe(atLimit);
  });

  test("aborting before a known-host lookup or transient directory error settles records no miss and leaks no rejection", async () => {
    let time = Date.now();
    const knownStarted = deferred();
    const knownRelease = deferred();
    const errorStarted = deferred();
    const errorRelease = deferred();
    const errorHostLabel = distinctLabel("e", 0);
    const { proxy, lookups } = setup({
      now: () => time,
      leases: [lease({ expiresAt: time + 600_000 })],
      resolve: (name, next, signal) => {
        if (name === LABEL) {
          knownStarted.resolve();
          const settled = knownRelease.promise.then(() => next());
          return raceAbort(settled, signal);
        }
        if (name === errorHostLabel) {
          errorStarted.resolve();
          const settled = errorRelease.promise.then(() => Promise.reject(new Error("directory unavailable")));
          return raceAbort(settled, signal);
        }
        return raceAbort(next(), signal);
      },
    });

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      // 1. Caller aborts while a valid (not-yet-cached) host is resolving: no miss recorded.
      const knownClient = "198.51.100.93";
      const abortKnown = new AbortController();
      const knownReq = ask(proxy, "/", { host: `${LABEL}.${DOMAIN}`, client: knownClient, signal: abortKnown.signal });
      await knownStarted.promise;
      abortKnown.abort();
      expect((await knownReq).status).toBe(503);
      knownRelease.resolve();
      await flushMicrotasks();

      const beforeKnownMisses = lookups();
      for (let index = 0; index < DEFAULT_LIMITS.lookupMissesPerClient; index++) {
        expect((await ask(proxy, "/", { host: `${distinctLabel("k", index)}.${DOMAIN}`, client: knownClient })).status).toBe(404);
      }
      expect(lookups() - beforeKnownMisses).toBe(DEFAULT_LIMITS.lookupMissesPerClient);
      const afterKnownMisses = lookups();
      expect((await ask(proxy, "/", { host: `${distinctLabel("k", 999)}.${DOMAIN}`, client: knownClient })).status).toBe(404);
      expect(lookups()).toBe(afterKnownMisses);
      // The host that resolved in the background was remembered live and still serves even after the miss cap is reached.
      expect((await ask(proxy, "/", { host: `${LABEL}.${DOMAIN}`, client: knownClient })).status).toBe(200);

      // 2. Caller aborts while a lookup fails with a transient directory error: no miss and no unhandled rejection.
      const errorClient = "198.51.100.94";
      const abortError = new AbortController();
      const errorReq = ask(proxy, "/", { host: `${errorHostLabel}.${DOMAIN}`, client: errorClient, signal: abortError.signal });
      await errorStarted.promise;
      abortError.abort();
      expect((await errorReq).status).toBe(503);
      errorRelease.resolve();
      await Bun.sleep(10);
      expect(unhandled).toEqual([]);

      // Advance past the 1s directory-unreachable cooldown; all 30 misses are still available.
      time += 1_001;
      const beforeErrorMisses = lookups();
      for (let index = 1; index <= DEFAULT_LIMITS.lookupMissesPerClient; index++) {
        expect((await ask(proxy, "/", { host: `${distinctLabel("e", index)}.${DOMAIN}`, client: errorClient })).status).toBe(404);
      }
      expect(lookups() - beforeErrorMisses).toBe(DEFAULT_LIMITS.lookupMissesPerClient);
      const afterErrorMisses = lookups();
      expect((await ask(proxy, "/", { host: `${distinctLabel("e", 999)}.${DOMAIN}`, client: errorClient })).status).toBe(404);
      expect(lookups()).toBe(afterErrorMisses);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});

describe("a public proxy knows its viewers' addresses", () => {
  const PUBLIC = {
    CRITIQS_PROXY_DOMAIN: "https://critiqs-review.net",
    CRITIQS_WEB_ORIGINS: "https://critiqs.app",
    CRITIQS_PROXY_BACKEND: "https://brazen-snail-591.convex.site",
    CRITIQS_PROXY_SECRET: "a-test-secret-that-is-long-enough-to-pass",
    CRITIQS_PROXY_SIGNING_KEY: "a-signing-key-that-is-long-enough-to-pass",
    CRITIQS_WEB_RISK_API_KEY: "test-key",
    CRITIQS_PROXY_COOKIE_ISOLATION: "public-suffix-list",
    CRITIQS_PROXY_CLIENT_IP_HEADER: "cf-connecting-ip",
  };
  test("refuses to start without CRITIQS_PROXY_CLIENT_IP_HEADER", () => {
    const { CRITIQS_PROXY_CLIENT_IP_HEADER: _, ...without } = PUBLIC;
    expect(() => parseProxyConfig(without)).toThrow("CRITIQS_PROXY_CLIENT_IP_HEADER");
  });
  test("starts when the operator says viewers connect directly", () => {
    expect(parseProxyConfig({ ...PUBLIC, CRITIQS_PROXY_CLIENT_IP_HEADER: "connection" }).clientIpHeader).toBeNull();
  });
  test("refuses to start without its own signing key", () => {
    const { CRITIQS_PROXY_SIGNING_KEY: _, ...without } = PUBLIC;
    expect(() => parseProxyConfig(without)).toThrow("CRITIQS_PROXY_SIGNING_KEY");
  });
  test("starts with both", () => {
    expect(parseProxyConfig(PUBLIC).clientIpHeader).toBe("cf-connecting-ip");
  });
});

describe("reads over a lease's share wait their turn", () => {
  test("30 images at once on one lease all load", async () => {
    const { proxy } = setup();
    // As a browser does: each image is read as soon as it answers.
    const statuses = await Promise.all(Array.from({ length: 30 }, async (_, index) => {
      const response = await ask(proxy, `/img/${index}.png`, { dest: "image" });
      await response.arrayBuffer();
      return response.status;
    }));
    expect(statuses.filter((status) => status === 200).length).toBe(30);
  });
  test("four viewers of one link, eight images each, all load", async () => {
    const leases = Array.from({ length: 4 }, (_, index) => lease({ label: label(index), leaseId: `viewer-${index}` }));
    const { proxy } = setup({ leases });
    const statuses = await Promise.all(leases.flatMap((entry) => Array.from({ length: 8 }, async (_, index) => {
      const response = await ask(proxy, `/img/${index}.png`, { dest: "image", host: `${entry.label}.${DOMAIN}` });
      await response.arrayBuffer();
      return response.status;
    })));
    expect(statuses.filter((status) => status !== 200)).toEqual([]);
  });
  test("a wait is bounded: a read whose turn never comes is refused at its deadline", async () => {
    const short = { ...config, limits: { ...DEFAULT_LIMITS, concurrentPerLease: 1, concurrentPrefetchPerLease: 1, queueTimeoutMs: 300 } };
    const { proxy } = setup({ config: short });
    const held = new AbortController();
    const holding = await ask(proxy, "/hang.js", { dest: "script", signal: held.signal });
    const started = performance.now();
    const waiting = await ask(proxy, "/img/1.png", { dest: "image" });
    expect(waiting.status).toBe(503);
    expect(performance.now() - started).toBeGreaterThanOrEqual(250);
    expect(performance.now() - started).toBeLessThan(2_000);
    held.abort();
    await holding.body?.cancel().catch(() => undefined);
  });
  test("a browser that gives up on a waiting read takes it out of the line", async () => {
    const short = { ...config, limits: { ...DEFAULT_LIMITS, concurrentPerLease: 1, concurrentPrefetchPerLease: 1 } };
    const { proxy } = setup({ config: short });
    const held = new AbortController();
    const holding = await ask(proxy, "/hang.js", { dest: "script", signal: held.signal });
    const gone = new AbortController();
    const waiting = ask(proxy, "/img/1.png", { dest: "image", signal: gone.signal });
    await Bun.sleep(50);
    gone.abort();
    expect((await waiting).status).toBe(503);
    held.abort();
    await holding.body?.cancel().catch(() => undefined);
    // The line is empty again: the next read gets the slot at once.
    const next = await ask(proxy, "/img/2.png", { dest: "image" });
    expect(next.status).toBe(200);
    await next.arrayBuffer();
  });
});

describe("a browser that stops reading gives its read back", () => {
  test("24 never-read 15 MiB files release the host's share within seconds", async () => {
    const leases = Array.from({ length: 3 }, (_, index) => lease({ label: label(index), leaseId: `reader-${index}`, linkId: `link-${index}` }));
    const { proxy } = setup({ leases });
    const responses = await Promise.all(leases.flatMap((entry) => Array.from({ length: 8 }, () => ask(proxy, "/big.bin", { dest: "image", host: `${entry.label}.${DOMAIN}` }))));
    expect(responses.every((response) => response.status === 200)).toBe(true);
    expect(proxy.inFlight).toBe(24);
    const started = performance.now();
    while (proxy.inFlight > 0 && performance.now() - started < 9_000) await Bun.sleep(100);
    expect(proxy.inFlight).toBe(0);
    expect(performance.now() - started).toBeLessThan(DEFAULT_LIMITS.clientStallMs + 1_500);
    for (const response of responses) await response.body?.cancel().catch(() => undefined);
  }, 15_000);
});

describe("a file the proxy refuses says so", () => {
  test("another site's file of the wrong type", async () => {
    const { proxy } = setup();
    const { assetPath } = await import("../src/urls.ts");
    const path = assetPath({ primary: "http://proto.example.com", slots: [], leaseId: "lease-1", secret: config.signingKey }, "image", new URL("http://cdn.example.net/x.png"))!;
    const response = await ask(proxy, path, { dest: "image" });
    expect(response.status).toBe(502);
    expect(response.headers.get("server-timing")).toContain("critiqs-refused");
  });
  test("a read refused at its deadline", async () => {
    const short = { ...config, limits: { ...DEFAULT_LIMITS, concurrentPerLease: 1, concurrentPrefetchPerLease: 1, queueTimeoutMs: 100 } };
    const { proxy } = setup({ config: short });
    const held = new AbortController();
    const holding = await ask(proxy, "/hang.js", { dest: "script", signal: held.signal });
    const refused = await ask(proxy, "/img/1.png", { dest: "image" });
    expect(refused.headers.get("server-timing")).toContain("critiqs-refused");
    held.abort();
    await holding.body?.cancel().catch(() => undefined);
  });
  test("a file the prototype itself answers doesn't", async () => {
    const { proxy } = setup();
    const response = await ask(proxy, "/img/1.png", { dest: "image" });
    expect(response.headers.get("server-timing") ?? "").not.toContain("critiqs-refused");
    await response.arrayBuffer();
  });
});

describe("the frame's runtime", () => {
  test("marks the window as a review frame for good", () => {
    const scope: Record<symbol, unknown> = {};
    markReviewFrame(scope);
    const mark = Symbol.for("critiqs.review-frame");
    expect(scope[mark]).toBe(true);
    expect(() => {
      "use strict";
      scope[mark] = false;
    }).toThrow();
    expect(() => delete scope[mark]).toThrow();
    expect(scope[mark]).toBe(true);
  });
  test("knows a file the proxy refused by its Server-Timing entry", async () => {
    const { proxy } = setup();
    const { assetPath } = await import("../src/urls.ts");
    const path = assetPath({ primary: "http://proto.example.com", slots: [], leaseId: "lease-1", secret: config.signingKey }, "image", new URL("http://cdn.example.net/x.png"))!;
    const header = (await ask(proxy, path, { dest: "image" })).headers.get("server-timing")!;
    expect(refusedByProxy({ serverTiming: header.split(",").map((entry) => ({ name: entry.split(";")[0]!.trim() })) })).toBe(true);
    expect(refusedByProxy({ serverTiming: [{ name: "app" }] })).toBe(false);
    expect(refusedByProxy({})).toBe(false);
  });
});

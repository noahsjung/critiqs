import { afterEach, expect, test } from "bun:test";
import { SESSION_REFUSAL } from "@critiqs/core";
import type { MessageSender, Tab } from "../src/chrome.ts";
import { SESSION_CHANGED } from "../src/overlay-protocol.ts";
import { sessionKey } from "../src/session.ts";
import { startWorker } from "../src/worker.ts";
import { accessToken, BACKEND, type FakeBackend, fakeBackend, SIGN_IN } from "./fake-backend.ts";
import { type FakeChrome, fakeChrome, settle } from "./fake-chrome.ts";

// T9.13 (tier-2 addendum): only the service can end a sign-in. At the edge,
// where the worker first reads an answer from the service, only the service's
// own answers mean what they say: on the sign-in routes the worker calls (the
// renewal and the rename) and on the settings request, every answer that isn't
// one of that route's own gives "can't tell", keeps the stored sign-in and
// tells no tab the person signed out. Only the service's own refusal, a 401
// whose body is exactly SESSION_REFUSAL, ends it.

const ORIGIN = "https://acme-proto.vercel.app";
const tab: Tab = { id: 7, windowId: 1, active: true, lastAccessed: 1, url: `${ORIGIN}/users/42` };
const page = (chrome: FakeChrome): MessageSender => ({ id: chrome.runtime.id, frameId: 0, tab, url: tab.url });

let backend: FakeBackend | null = null;
afterEach(() => {
  backend?.restore();
  backend = null;
});

const html = (title: string) => `<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1></body></html>`;
/** Every answer that isn't the route's own: from something in the way, or the service failing. */
const ANSWERS: { name: string; answer: () => Response }[] = [
  { name: "400", answer: () => new Response("Bad request", { status: 400 }) },
  { name: "401 with an HTML page", answer: () => new Response(html("Authorization Required: Company proxy"), { status: 401, headers: { "Content-Type": "text/html" } }) },
  { name: "401 with an empty body", answer: () => new Response("", { status: 401 }) },
  { name: "401 with JSON that isn't the service's", answer: () => Response.json({ message: "Unauthorized", statusCode: 401 }, { status: 401 }) },
  { name: "403", answer: () => new Response(html("Forbidden"), { status: 403, headers: { "Content-Type": "text/html" } }) },
  { name: "404", answer: () => new Response(html("Not Found"), { status: 404, headers: { "Content-Type": "text/html" } }) },
  { name: "407", answer: () => new Response(html("Proxy Authentication Required"), { status: 407, headers: { "Proxy-Authenticate": "Basic" } }) },
  { name: "408", answer: () => new Response("Request Timeout", { status: 408 }) },
  { name: "409", answer: () => new Response("Conflict", { status: 409 }) },
  { name: "418", answer: () => new Response("I'm a teapot", { status: 418 }) },
  { name: "429 with Retry-After", answer: () => new Response("Slow down", { status: 429, headers: { "Retry-After": "7" } }) },
  { name: "429 without Retry-After", answer: () => new Response("Slow down", { status: 429 }) },
  { name: "500", answer: () => new Response("Internal error", { status: 500 }) },
  { name: "502", answer: () => new Response("Bad gateway", { status: 502 }) },
  { name: "503", answer: () => new Response("Unavailable", { status: 503 }) },
  { name: "504", answer: () => new Response("Gateway timeout", { status: 504 }) },
  { name: "a redirect to another site", answer: () => new Response("", { status: 302, headers: { Location: "https://login.example.net/" } }) },
  { name: "a redirect followed to another site's page", answer: () => new Response(html("Sign in to the network"), { status: 200, headers: { "Content-Type": "text/html" } }) },
  { name: "a 200 whose body isn't the service's shape", answer: () => Response.json({ ok: true }) },
];

/** The routes: the request a tab sends that reaches each, and the address the fault strikes. */
const ROUTES: { name: string; where: (url: string) => boolean; send: (chrome: FakeChrome) => Promise<any>; started: ("just started" | "already running")[] }[] = [
  { name: "the renewal (/auth/refresh)", where: (url) => url.endsWith("/auth/refresh"), send: (chrome) => ask(chrome, { type: "critiqs:token", force: true }, page(chrome)), started: ["just started", "already running"] },
  { name: "the rename (/auth/profile)", where: (url) => url.endsWith("/auth/profile"), send: (chrome) => ask(chrome, { type: "critiqs:set-name", name: "Dana Lee" }, page(chrome)), started: ["just started", "already running"] },
  // The worker reads its settings once per start; a running worker has them already.
  { name: "the settings (/critiqs/config)", where: (url) => url.endsWith("/critiqs/config"), send: (chrome) => ask(chrome, { type: "critiqs:session" }, page(chrome)), started: ["just started"] },
];

async function setUp() {
  backend = fakeBackend();
  const chrome = fakeChrome();
  chrome.behavior.tab = () => tab;
  chrome.behavior.tabs = () => [tab];
  chrome.storage.local.items.set(sessionKey(SIGN_IN), {
    accessToken: accessToken("Dana", 0),
    refreshToken: `stored-refresh-${"s".repeat(40)}`,
    expiresAt: Date.now() + 10_000,
    sessionEndsAt: Date.now() + 86_400_000,
    reviewer: { id: "dana", name: "Dana", email: "dana@example.com" },
  });
  startWorker(chrome, BACKEND);
  chrome.action.onClicked.fire(tab);
  await settle(10);
  return chrome;
}

async function ask(chrome: FakeChrome, message: unknown, sender: MessageSender): Promise<any> {
  let answer: unknown;
  let answered = false;
  chrome.runtime.onMessage.fire(message, sender, (value) => {
    answer = value;
    answered = true;
  });
  for (let wait = 0; wait < 400 && !answered; wait++) await Bun.sleep(2);
  return answered ? answer : "no answer";
}

function strike(where: (url: string) => boolean, answer: () => Response) {
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    return where(url) ? answer() : await inner(input, init);
  }) as typeof fetch;
}

const kept = (chrome: FakeChrome) => chrome.storage.local.items.has(sessionKey(SIGN_IN));
const told = (chrome: FakeChrome) => chrome.tabMessages.some(([, message]) => JSON.stringify(message) === JSON.stringify(SESSION_CHANGED));

for (const route of ROUTES) {
  for (const started of route.started) {
    test(`T9.13 ${route.name}, worker ${started}: every answer that isn't the route's own gives can't tell, keeps the sign-in, tells no tab`, async () => {
      const rows: string[] = [];
      for (const each of ANSWERS) {
        const chrome = await setUp();
        if (started === "already running") expect((await ask(chrome, { type: "critiqs:session" }, page(chrome))).signIn?.state).toBe("good");
        strike(route.where, each.answer);
        const answer = await route.send(chrome);
        await settle(20);
        const state = answer?.signIn?.state ?? `no state (${JSON.stringify(answer).slice(0, 80)})`;
        rows.push(`${each.name}: ${state}`);
        expect({ answer: each.name, state, kept: kept(chrome), told: told(chrome) }).toEqual({ answer: each.name, state: "unknown", kept: true, told: false });
        backend!.restore();
      }
      expect(rows).toHaveLength(ANSWERS.length);
    });
  }
}

test("T9.13 only the service's own refusal ends a sign-in, on the renewal and on the rename: ended, cleared, and every tab told", async () => {
  for (const route of ROUTES.slice(0, 2)) {
    const chrome = await setUp();
    expect((await ask(chrome, { type: "critiqs:session" }, page(chrome))).signIn?.state).toBe("good");
    strike(route.where, () => new Response(SESSION_REFUSAL, { status: 401 }));
    const answer = await route.send(chrome);
    await settle(20);
    expect({ route: route.name, state: answer?.signIn?.state, kept: kept(chrome), told: told(chrome) }).toEqual({ route: route.name, state: "ended", kept: false, told: true });
    backend!.restore();
  }
});

test("T9.13 a rate limit's wait is kept: no request reaches the service again before it ends", async () => {
  const chrome = await setUp();
  expect((await ask(chrome, { type: "critiqs:session" }, page(chrome))).signIn?.state).toBe("good");
  let renewals = 0;
  strike((url) => url.endsWith("/auth/refresh"), () => (renewals++, new Response("Slow down", { status: 429, headers: { "Retry-After": "20" } })));
  expect((await ask(chrome, { type: "critiqs:token", force: true }, page(chrome))).signIn).toEqual({ state: "unknown", retryAfterMs: 20_000 });
  const again = await ask(chrome, { type: "critiqs:token", force: true }, page(chrome));
  expect(again.signIn.state).toBe("unknown");
  expect(again.signIn.retryAfterMs).toBeGreaterThan(15_000);
  expect(renewals).toBe(1);
});

test("T9.13 a project lookup whose own token renewal meets a fault is can't tell, never a project failure; the refusal there is ended", async () => {
  // The lookup renews its token itself when it falls due (a short token, as on the test backend): the first renewal
  // (the tab's) answers, the next (the lookup's) meets the answer.
  const cases: { name: string; answer: () => Response | Promise<Response>; state: string; retryAfterMs?: number }[] = [
    { name: "429 with Retry-After: 20", answer: () => new Response("Slow down", { status: 429, headers: { "Retry-After": "20" } }), state: "unknown", retryAfterMs: 20_000 },
    { name: "401 with an HTML page", answer: () => new Response(html("Authorization Required: Company proxy"), { status: 401, headers: { "Content-Type": "text/html" } }), state: "unknown" },
    { name: "503", answer: () => new Response("Unavailable", { status: 503 }), state: "unknown" },
    { name: "connection refused", answer: () => Promise.reject(new TypeError("Failed to fetch")), state: "unknown" },
    { name: "the service's own refusal", answer: () => new Response(SESSION_REFUSAL, { status: 401 }), state: "ended" },
  ];
  for (const each of cases) {
    const chrome = await setUp();
    const inner = globalThis.fetch;
    let renewals = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.endsWith("/auth/refresh")) return await inner(input, init);
      if (++renewals > 1) return await each.answer();
      const tokens = await (await inner(input, init)).json();
      return Response.json({ ...tokens, expiresAt: Date.now() + 30_000 });
    }) as typeof fetch;
    const answer = await ask(chrome, { type: "critiqs:project" }, page(chrome));
    await settle(20);
    // The lookup renewed for itself (at least once after the tab's renewal).
    expect({ name: each.name, lookupRenewed: renewals >= 2 }).toEqual({ name: each.name, lookupRenewed: true });
    const seen = { name: each.name, state: answer?.signIn?.state ?? `no state (${JSON.stringify(answer).slice(0, 100)})`, kept: kept(chrome), told: told(chrome) };
    expect(seen).toEqual({ name: each.name, state: each.state, kept: each.state !== "ended", told: each.state === "ended" });
    // The wait it asked for, or what is left of it when the lookup's next request met the kept wait.
    if (each.retryAfterMs !== undefined) expect(answer.signIn.retryAfterMs).toBeWithin(each.retryAfterMs - 5000, each.retryAfterMs + 1);
    backend!.restore();
  }
});

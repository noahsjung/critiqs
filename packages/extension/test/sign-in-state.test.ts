import { afterEach, expect, test } from "bun:test";
import type { MessageSender, Tab } from "../src/chrome.ts";
import { SESSION_CHANGED } from "../src/overlay-protocol.ts";
import { sessionKey } from "../src/session.ts";
import { startWorker } from "../src/worker.ts";
import { accessToken, BACKEND, type FakeBackend, fakeBackend, SIGN_IN } from "./fake-backend.ts";
import { type FakeChrome, fakeChrome, fakeEvent, settle, signInFrame } from "./fake-chrome.ts";

// T9.11 (tier-2 addendum): the worker knows three things about a sign-in, and
// every answer it gives a tab or the window is one of them. A temporary fault
// (the service unreachable, a timeout, a server error, a rate limit, a body
// that isn't JSON, or the settings request failing), with the worker just
// started or already running, is "can't tell": the session stays, and no tab
// hears that the person signed out. Only a definite end, the session's own end
// or the service saying the session is no longer valid, is "ended", and only
// that clears the session.

const ORIGIN = "https://acme-proto.vercel.app";
const EXTENSION = "chrome-extension://pfdpnmmiemejphfghkalofichdcoandg";
const tab: Tab = { id: 7, windowId: 1, active: true, lastAccessed: 1, url: `${ORIGIN}/users/42` };
const page = (chrome: FakeChrome): MessageSender => ({ id: chrome.runtime.id, frameId: 0, tab, url: tab.url });
const inWindow = (chrome: FakeChrome): MessageSender => ({ id: chrome.runtime.id, frameId: 0, tab: { id: 900, windowId: 101, active: true, url: `${EXTENSION}/secrets.html` }, url: `${EXTENSION}/secrets.html` });

let backend: FakeBackend | null = null;
afterEach(() => {
  backend?.restore();
  backend = null;
});

/** The faults a request to the service can meet. */
const FAULTS: { name: string; answer: () => Promise<Response> }[] = [
  { name: "connection refused", answer: () => Promise.reject(new TypeError("Failed to fetch")) },
  { name: "a timeout", answer: () => Promise.reject(new DOMException("The operation timed out.", "TimeoutError")) },
  { name: "500", answer: async () => new Response("Internal error", { status: 500 }) },
  { name: "502", answer: async () => new Response("Bad gateway", { status: 502 }) },
  { name: "503", answer: async () => new Response("Unavailable", { status: 503 }) },
  { name: "429", answer: async () => new Response("Slow down", { status: 429, headers: { "Retry-After": "7" } }) },
  { name: "a body that isn't JSON", answer: async () => new Response("<html>oops</html>", { status: 200, headers: { "Content-Type": "text/html" } }) },
];

/** Where a fault strikes: the settings (a worker that just started reads them first), or the service itself. */
const SETTINGS = (url: string) => url.endsWith("/critiqs/config");
const SERVICE = (url: string) => url.includes("/auth/refresh") || url.includes("/api/");

/** A worker with Dana signed in (her token due for renewal), Critiqs open in the tab, the Critiqs window open, and a sign-in frame. */
async function setUp({ ahead = 0 } = {}) {
  backend = fakeBackend();
  const chrome = fakeChrome();
  (chrome as unknown as { windows: unknown }).windows = {
    create: async () => ({ id: 101 }),
    get: async () => ({ id: 1, left: 0, top: 0, width: 1280, height: 800 }),
    update: async () => ({}),
    remove: async () => undefined,
    onRemoved: fakeEvent(),
  };
  chrome.behavior.tab = () => tab;
  chrome.behavior.tabs = () => [tab];
  chrome.storage.local.items.set(sessionKey(SIGN_IN), {
    accessToken: accessToken("Dana", 0),
    refreshToken: `stored-refresh-${"s".repeat(40)}`,
    expiresAt: Date.now() + 10_000,
    sessionEndsAt: Date.now() + 86_400_000,
    reviewer: { id: "dana", name: "Dana", email: "dana@example.com" },
  });
  startWorker(chrome, BACKEND, { now: () => Date.now() + ahead });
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

/** From now, requests matching `where` meet `fault`; everything else reaches the fake service. */
function strike(where: (url: string) => boolean, fault: () => Promise<Response>) {
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    return where(url) ? await fault() : await inner(input, init);
  }) as typeof fetch;
}

/** The requests a tab, its sign-in frame, or the Critiqs window can send that need the sign-in. */
const REQUESTS: { name: string; send: (chrome: FakeChrome) => Promise<any>; reachesService: boolean; prepare?: (chrome: FakeChrome) => Promise<unknown> }[] = [
  { name: "critiqs:session", send: (chrome) => ask(chrome, { type: "critiqs:session" }, page(chrome)), reachesService: false },
  { name: "critiqs:token", send: (chrome) => ask(chrome, { type: "critiqs:token", force: false }, page(chrome)), reachesService: true },
  { name: "critiqs:token (forced)", send: (chrome) => ask(chrome, { type: "critiqs:token", force: true }, page(chrome)), reachesService: true },
  { name: "critiqs:project", send: (chrome) => ask(chrome, { type: "critiqs:project" }, page(chrome)), reachesService: true },
  {
    // The window opens while the service answers (it needs the sign-in); the fault comes after, on any request.
    name: "the window's token",
    prepare: (chrome) => ask(chrome, { type: "critiqs:window/open", screen: { kind: "your-ai-key" } }, page(chrome)),
    send: (chrome) => ask(chrome, { type: "critiqs:token", force: true }, inWindow(chrome)),
    reachesService: true,
  },
];

const kept = (chrome: FakeChrome) => chrome.storage.local.items.has(sessionKey(SIGN_IN));
const toldSignedOut = (chrome: FakeChrome) => chrome.tabMessages.some(([, message]) => JSON.stringify(message) === JSON.stringify(SESSION_CHANGED));

for (const started of ["just started", "already running"] as const) {
  for (const fault of FAULTS) {
    test(`T9.11 ${fault.name}, worker ${started}: every request answers "can't tell", the session stays, and no tab is told the person signed out`, async () => {
      const outcomes: string[] = [];
      for (const request of REQUESTS) {
        const chrome = await setUp();
        if (request.prepare !== undefined) {
          await request.prepare(chrome);
          strike((url) => SETTINGS(url) || SERVICE(url), fault.answer);
        } else if (started === "already running") {
          // Its settings read and the session good, then the fault reaches the service.
          expect((await ask(chrome, { type: "critiqs:session" }, page(chrome))).signIn?.state).toBe("good");
          strike(SERVICE, fault.answer);
        } else strike(SETTINGS, fault.answer);
        const answer = await request.send(chrome);
        await settle(20);
        const state = answer?.signIn?.state ?? `no state (${JSON.stringify(answer).slice(0, 80)})`;
        // A running worker answers who is signed in from the session it holds, without the service.
        const wanted = started === "already running" && !request.reachesService ? "good" : "unknown";
        outcomes.push(`${request.name}: ${state}${kept(chrome) ? "" : ", session cleared"}${toldSignedOut(chrome) ? ", tabs told" : ""}`);
        expect({ request: request.name, state, kept: kept(chrome), told: toldSignedOut(chrome) }).toEqual({ request: request.name, state: wanted, kept: true, told: false });
        backend!.restore();
      }
      expect(outcomes.length).toBe(REQUESTS.length);
    });
  }
}

test("T9.11 a 429 with Retry-After: can't tell, with the wait the service asked for", async () => {
  const chrome = await setUp();
  expect((await ask(chrome, { type: "critiqs:session" }, page(chrome))).signIn?.state).toBe("good");
  strike(SERVICE, async () => new Response("Slow down", { status: 429, headers: { "Retry-After": "7" } }));
  const answer = await ask(chrome, { type: "critiqs:token", force: true }, page(chrome));
  expect(answer.signIn).toEqual({ state: "unknown", retryAfterMs: 7000 });
});

test("T9.11 the sign-in frame's requests: a fault is can't tell, and nothing is cleared", async () => {
  const chrome = await setUp();
  const frame = await signInFrame(chrome, tab);
  // Resuming reads the tab's own attempt, without the service: it answers the step and touches no session.
  expect((await ask(chrome, { type: "critiqs:sign-in/resume" }, frame)).step).toBe("email");
  strike((url) => SETTINGS(url) || url.includes("/auth/panel/"), async () => new Response("Unavailable", { status: 503 }));
  const sent = await ask(chrome, { type: "critiqs:sign-in/email", email: "erin@example.com" }, frame);
  expect(sent.signIn?.state ?? sent.failed).toBe("unknown");
  expect(kept(chrome)).toBe(true);
  expect(toldSignedOut(chrome)).toBe(false);
});

test("T9.11 definite ends: the session's own end passed, or the service says the session is no longer valid: ended, and the session is cleared", async () => {
  const past = await setUp({ ahead: 2 * 86_400_000 });
  expect((await ask(past, { type: "critiqs:session" }, page(past))).signIn).toEqual({ state: "ended" });
  await settle(20);
  expect(kept(past)).toBe(false);
  backend!.restore();

  const refused = await setUp();
  strike((url) => url.includes("/auth/refresh"), async () => new Response("Signed out", { status: 401 }));
  expect((await ask(refused, { type: "critiqs:token", force: true }, page(refused))).signIn).toEqual({ state: "ended" });
  await settle(20);
  expect(kept(refused)).toBe(false);
  expect(toldSignedOut(refused)).toBe(true);
});

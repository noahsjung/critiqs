import { afterEach, expect, test } from "bun:test";
import { panelSignIn } from "@critiqs/core";
import type { MessageSender, Tab } from "../src/chrome.ts";
import { SESSION_CHANGED } from "../src/overlay-protocol.ts";
import { ExtensionSession, sessionKey } from "../src/session.ts";
import { showAutomatically } from "../src/site-access.ts";
import { startWorker } from "../src/worker.ts";
import { accessToken, BACKEND, DEVELOPMENT_CODE, type FakeBackend, fakeBackend, project, SIGN_IN } from "./fake-backend.ts";
import { type FakeChrome, fakeChrome, settle, signInFrame } from "./fake-chrome.ts";

// The worker as the only holder of the sign-in: what it answers Critiqs drawn
// on a page (a content script), and to whom. Each test names the acceptance
// case it proves.

const ORIGIN = "https://acme-proto.vercel.app";
const tabOf = (id: number, url = `${ORIGIN}/users/42`, extra: Partial<Tab> = {}): Tab => ({ id, windowId: 1, active: true, lastAccessed: 1, url, ...extra });

let backend: FakeBackend | null = null;
afterEach(() => {
  backend?.restore();
  backend = null;
});

/** Chrome with these tabs open, and a worker started in it. */
function setUp(tabs: Tab[] = [tabOf(7)], options: { now?: () => number } = {}) {
  backend = fakeBackend();
  const chrome = fakeChrome();
  const byId = new Map(tabs.map((tab) => [tab.id!, tab]));
  chrome.behavior.tab = (tabId) => byId.get(tabId) ?? tabOf(tabId);
  chrome.behavior.tabs = () => [...byId.values()];
  startWorker(chrome, BACKEND, options);
  return { chrome, backend, tabs: byId };
}

/** The content script in a tab's top page, as Chrome describes the sender. */
const fromTab = (chrome: FakeChrome, tab: Tab, extra: Partial<MessageSender> = {}): MessageSender => ({ id: chrome.runtime.id, frameId: 0, tab, ...extra });

/** Sends one message to the worker as Chrome would, and waits for its answer. */
async function ask(chrome: FakeChrome, message: unknown, sender: MessageSender): Promise<any> {
  let answer: unknown;
  let answered = false;
  chrome.runtime.onMessage.fire(message, sender, (value) => {
    answer = value;
    answered = true;
  });
  for (let wait = 0; wait < 200 && !answered; wait++) await Bun.sleep(2);
  return answered ? answer : "no answer";
}

/** The person clicks the icon on a tab: the worker adds Critiqs to it. */
async function clickIcon(chrome: FakeChrome, tab: Tab) {
  chrome.action.onClicked.fire(tab);
  await settle(10);
}

const storedSession = (extra: Record<string, unknown> = {}) => ({
  accessToken: accessToken("Dana", 0),
  refreshToken: `stored-refresh-${"s".repeat(40)}`,
  expiresAt: Date.now() + 15 * 60_000,
  sessionEndsAt: Date.now() + 86_400_000,
  reviewer: { id: "dana", name: "Dana", email: "dana@example.com" },
  ...extra,
});
const signIn = (chrome: FakeChrome, extra: Record<string, unknown> = {}) => chrome.storage.local.items.set(sessionKey(SIGN_IN), storedSession(extra));

// ---------------------------------------------------------------------------
// 1. The storage lock

test("case 1: the worker's first use of storage locks it to trusted contexts, and a restart locks it again", async () => {
  const { chrome } = setUp();
  expect(chrome.storageCalls[0]).toBe("local.setAccessLevel TRUSTED_CONTEXTS");
  signIn(chrome);
  await clickIcon(chrome, tabOf(7));
  await ask(chrome, { type: "critiqs:session" }, fromTab(chrome, tabOf(7)));
  expect(chrome.storageCalls.filter((call) => call.startsWith("local.setAccessLevel"))).toEqual(["local.setAccessLevel TRUSTED_CONTEXTS"]);
  // Chrome stops the worker and starts it again: the same storage, a new start.
  startWorker(chrome, BACKEND);
  expect(chrome.storageCalls.filter((call) => call.startsWith("local.setAccessLevel"))).toHaveLength(2);
});

test("case 1: no request is answered, and nothing is read, before the lock has taken", async () => {
  backend = fakeBackend();
  const chrome = fakeChrome();
  let release!: () => void;
  const locking = new Promise<void>((resolve) => (release = resolve));
  chrome.storage.local.setAccessLevel = async ({ accessLevel }) => {
    chrome.storageCalls.push(`local.setAccessLevel ${accessLevel}`);
    await locking;
  };
  signIn(chrome);
  startWorker(chrome, BACKEND);
  chrome.action.onClicked.fire(tabOf(7));
  let answered = false;
  chrome.runtime.onMessage.fire({ type: "critiqs:token", force: false }, fromTab(chrome, tabOf(7)), () => (answered = true));
  await settle(10);
  expect(answered).toBe(false);
  expect(chrome.storageCalls).toEqual(["local.setAccessLevel TRUSTED_CONTEXTS"]);
  release();
  for (let wait = 0; wait < 100 && !answered; wait++) await Bun.sleep(2);
  expect(answered).toBe(true);
});

// ---------------------------------------------------------------------------
// 2. The session view

test("case 2: critiqs:session answers the reviewer and no token; signed out it answers null", async () => {
  const { chrome } = setUp();
  const pending = "p".repeat(43);
  signIn(chrome, { nextRefreshToken: pending });
  await clickIcon(chrome, tabOf(7));
  const answer = await ask(chrome, { type: "critiqs:session" }, fromTab(chrome, tabOf(7)));
  expect(answer).toEqual({ signIn: { state: "good", reviewer: { id: "dana", name: "Dana", email: "dana@example.com" }, endsAt: expect.any(Number) } });
  const json = JSON.stringify(answer);
  const stored = storedSession();
  for (const secret of [stored.accessToken, stored.refreshToken, pending]) expect(json).not.toContain(secret);
  // Signed out elsewhere: Chrome tells the worker the session left storage.
  await chrome.storage.local.remove(sessionKey(SIGN_IN));
  await settle(10);
  expect(await ask(chrome, { type: "critiqs:session" }, fromTab(chrome, tabOf(7)))).toEqual({ signIn: { state: "ended" } });
});

// ---------------------------------------------------------------------------
// 3. Access tokens, and to whom

test("case 3: an access token goes to the top frame of a tab Critiqs was opened in, and force renews it", async () => {
  const { chrome, backend } = setUp();
  signIn(chrome);
  await clickIcon(chrome, tabOf(7));
  expect(await ask(chrome, { type: "critiqs:token", force: false }, fromTab(chrome, tabOf(7)))).toMatchObject({ signIn: { state: "good" }, token: storedSession().accessToken });
  const renewed = await ask(chrome, { type: "critiqs:token", force: true }, fromTab(chrome, tabOf(7)));
  expect(renewed.token).not.toBe(storedSession().accessToken);
  expect(renewed.token).toBe(accessToken("Dana", 1));
  expect(backend.requests.filter((request) => request.url === `${SIGN_IN}/auth/refresh`)).toHaveLength(1);
});

test("case 3: a frame, another extension, a tab Critiqs isn't open in, a message with no tab: each is refused, with no token", async () => {
  const { chrome } = setUp([tabOf(7), tabOf(8)]);
  signIn(chrome);
  await clickIcon(chrome, tabOf(7));
  const token = { type: "critiqs:token", force: false };
  const senders: [string, MessageSender][] = [
    ["a frame inside the page", fromTab(chrome, tabOf(7), { frameId: 3 })],
    ["another extension", fromTab(chrome, tabOf(7), { id: "abcdefghijklmnopabcdefghijklmnop" })],
    ["a tab Critiqs isn't open in", fromTab(chrome, tabOf(8))],
    ["no tab", { id: chrome.runtime.id, frameId: 0 }],
    ["no extension ID", { frameId: 0, tab: tabOf(7) }],
  ];
  for (const [, sender] of senders) {
    const answer = await ask(chrome, token, sender);
    expect(typeof answer.refused).toBe("string");
    expect(JSON.stringify(answer)).not.toContain("eyJ");
  }
});

test("case 3: the tab's grant is for the site Critiqs was opened on: the same tab on another site gets no token", async () => {
  const { chrome } = setUp();
  signIn(chrome);
  await clickIcon(chrome, tabOf(7));
  const elsewhere = tabOf(7, "https://evil.example/");
  const answer = await ask(chrome, { type: "critiqs:token", force: false }, fromTab(chrome, elsewhere));
  expect(answer.token).toBeUndefined();
  expect(typeof answer.refused).toBe("string");
});

test("case 3: a page on another site in the tab ends the grant, a reload on the same site keeps it; a refused click grants nothing", async () => {
  const { chrome, tabs } = setUp([tabOf(7), tabOf(8)]);
  signIn(chrome);
  await clickIcon(chrome, tabOf(7));
  // A reload: Chrome keeps the click's grant for the same site, and so does the worker.
  chrome.tabs.onUpdated.fire(7, { status: "loading" }, tabOf(7));
  await settle(10);
  expect(await ask(chrome, { type: "critiqs:token", force: false }, fromTab(chrome, tabOf(7)))).toMatchObject({ signIn: { state: "good" }, token: storedSession().accessToken });
  // Another site in the tab: Chrome's grant ends there, and coming back needs a click again.
  tabs.set(7, tabOf(7, "https://elsewhere.example/"));
  chrome.tabs.onUpdated.fire(7, { status: "loading" }, tabOf(7, "https://elsewhere.example/"));
  await settle(10);
  tabs.set(7, tabOf(7));
  chrome.tabs.onUpdated.fire(7, { status: "loading" }, tabOf(7));
  await settle(10);
  expect(typeof (await ask(chrome, { type: "critiqs:token", force: false }, fromTab(chrome, tabOf(7)))).refused).toBe("string");
  chrome.behavior.executeScript = async () => {
    throw new Error("Cannot access a chrome:// URL");
  };
  await clickIcon(chrome, tabOf(8));
  expect(typeof (await ask(chrome, { type: "critiqs:token", force: false }, fromTab(chrome, tabOf(8)))).refused).toBe("string");
});

test("case 3: the script's first request, sent as Chrome starts it, already finds the tab open", async () => {
  const { chrome } = setUp();
  signIn(chrome);
  let first: Promise<any> | null = null;
  chrome.behavior.executeScript = async () => {
    first = ask(chrome, { type: "critiqs:token", force: false }, fromTab(chrome, tabOf(7)));
  };
  await clickIcon(chrome, tabOf(7));
  expect(await first!).toMatchObject({ signIn: { state: "good" }, token: storedSession().accessToken });
});

test("case 3: a tab on a site the person allowed gets a token with no click", async () => {
  const { chrome } = setUp();
  signIn(chrome);
  expect(await showAutomatically(chrome, ORIGIN)).toBe(true);
  expect(await ask(chrome, { type: "critiqs:token", force: false }, fromTab(chrome, tabOf(7)))).toMatchObject({ signIn: { state: "good" }, token: storedSession().accessToken });
});

// ---------------------------------------------------------------------------
// 4. Signing in through a handle, from the sign-in frame

test("case 4: email answers a handle and the development code, never the attempt key; the code signs in through the handle", async () => {
  const { chrome, backend } = setUp();
  await clickIcon(chrome, tabOf(7));
  const frame = await signInFrame(chrome, tabOf(7));
  const sent = await ask(chrome, { type: "critiqs:sign-in/email", email: "Dana@example.com" }, frame);
  expect(sent.email).toBe("dana@example.com");
  expect(sent.developmentCode).toBe(DEVELOPMENT_CODE);
  expect(typeof sent.handle).toBe("string");
  expect(JSON.stringify(sent)).not.toContain("attempt-key");
  const signedIn = await ask(chrome, { type: "critiqs:sign-in/code", handle: sent.handle, code: DEVELOPMENT_CODE }, frame);
  expect(signedIn).toEqual({ status: "signed-in" });
  expect(backend.requests.find((request) => request.url.endsWith("/auth/panel/code"))?.body.attempt).toBe("attempt-key-1-secret");
  expect(await ask(chrome, { type: "critiqs:session" }, fromTab(chrome, tabOf(7)))).toEqual({ signIn: { state: "good", reviewer: { id: "dana", name: "Dana", email: "dana@example.com" }, endsAt: expect.any(Number) } });
  expect((chrome.storage.local.items.get(sessionKey(SIGN_IN)) as { reviewer: { id: string } }).reviewer.id).toBe("dana");
  // Used: the same handle again is refused.
  expect(typeof (await ask(chrome, { type: "critiqs:sign-in/code", handle: sent.handle, code: DEVELOPMENT_CODE }, frame)).refused).toBe("string");
});

test("case 4: a wrong code answers the backend's failure with the tries left; a new person chooses a name through the handle", async () => {
  const { chrome, backend } = setUp();
  backend.newPeople.add("new@example.com");
  await clickIcon(chrome, tabOf(7));
  const frame = await signInFrame(chrome, tabOf(7));
  const sent = await ask(chrome, { type: "critiqs:sign-in/email", email: "new@example.com" }, frame);
  expect(await ask(chrome, { type: "critiqs:sign-in/code", handle: sent.handle, code: "000000" }, frame)).toEqual({ status: "failed", code: "wrong-code", message: "That code isn't right.", guessesLeft: 2 });
  expect(await ask(chrome, { type: "critiqs:sign-in/code", handle: sent.handle, code: DEVELOPMENT_CODE }, frame)).toEqual({ status: "needs-name" });
  expect(await ask(chrome, { type: "critiqs:sign-in/name", handle: sent.handle, name: "Nell" }, frame)).toEqual({ status: "signed-in" });
  expect((await ask(chrome, { type: "critiqs:session" }, fromTab(chrome, tabOf(7)))).signIn.reviewer.name).toBe("Nell");
  expect(typeof (await ask(chrome, { type: "critiqs:sign-in/name", handle: sent.handle, name: "Nell" }, frame)).refused).toBe("string");
});

test("case 4: Send a new code keeps the same attempt behind the same handle", async () => {
  const { chrome, backend } = setUp();
  await clickIcon(chrome, tabOf(7));
  const frame = await signInFrame(chrome, tabOf(7));
  const first = await ask(chrome, { type: "critiqs:sign-in/email", email: "dana@example.com" }, frame);
  const again = await ask(chrome, { type: "critiqs:sign-in/email", email: "dana@example.com", again: first.handle }, frame);
  expect(again.handle).toBe(first.handle);
  expect(backend.requests.filter((request) => request.url.endsWith("/auth/panel/email")).map((request) => request.body.attempt)).toEqual([undefined, "attempt-key-1-secret"]);
});

test("case 4: an unknown, expired, or other tab's handle is refused", async () => {
  let now = Date.now();
  const { chrome } = setUp([tabOf(7), tabOf(8)], { now: () => now });
  await clickIcon(chrome, tabOf(7));
  await clickIcon(chrome, tabOf(8));
  // Each tab's own sign-in frame.
  const frames = new Map([[7, await signInFrame(chrome, tabOf(7))], [8, await signInFrame(chrome, tabOf(8))]]);
  const code = (handle: string, tab: Tab) => ask(chrome, { type: "critiqs:sign-in/code", handle, code: DEVELOPMENT_CODE }, frames.get(tab.id!)!);
  expect(typeof (await code("made-up-handle", tabOf(7))).refused).toBe("string");
  const sent = await ask(chrome, { type: "critiqs:sign-in/email", email: "dana@example.com" }, frames.get(7)!);
  // Another tab, even one Critiqs is open in, can't use it.
  expect(typeof (await code(sent.handle, tabOf(8))).refused).toBe("string");
  // Nor a new email step there that names it.
  expect(typeof (await ask(chrome, { type: "critiqs:sign-in/email", email: "dana@example.com", again: sent.handle }, frames.get(8)!)).refused).toBe("string");
  // Past the backend's 30 minutes for an attempt.
  now += 31 * 60_000;
  expect(typeof (await code(sent.handle, tabOf(7))).refused).toBe("string");
});

test("case 4: a handle outlives the worker stopping between the email and the code", async () => {
  const { chrome } = setUp();
  await clickIcon(chrome, tabOf(7));
  const frame = await signInFrame(chrome, tabOf(7));
  const sent = await ask(chrome, { type: "critiqs:sign-in/email", email: "dana@example.com" }, frame);
  // Chrome stops the idle worker while the person reads their email; the code, from the same frame, wakes a new one.
  chrome.runtime.onMessage = (await import("./fake-chrome.ts")).fakeEvent();
  startWorker(chrome, BACKEND);
  expect(await ask(chrome, { type: "critiqs:sign-in/code", handle: sent.handle, code: DEVELOPMENT_CODE }, frame)).toEqual({ status: "signed-in" });
});

// ---------------------------------------------------------------------------
// 5. The project, from Chrome's own address for the tab

test("case 5: the project lookup uses the tab's address from Chrome, whatever the message names", async () => {
  const { chrome, backend } = setUp();
  signIn(chrome);
  backend.lookups.set(ORIGIN, { status: "found", project: project("p1", "Acme") });
  backend.lookups.set("https://evil.example", { status: "found", project: project("evil", "Someone else's") });
  await clickIcon(chrome, tabOf(7));
  const named = { type: "critiqs:project", origin: "https://evil.example", url: "https://evil.example/", tab: { url: "https://evil.example/" }, sender: { tab: { url: "https://evil.example/" } } };
  const answer = await ask(chrome, named, fromTab(chrome, tabOf(7)));
  expect(answer).toEqual({ kind: "show", project: project("p1", "Acme"), choices: null, origin: ORIGIN });
  expect(backend.calls.filter(([path]) => path === "projects:findForOrigin").map(([, args]) => args.origin)).toEqual([ORIGIN]);
});

test("case 5: choose remembers one of the projects offered; another project is refused and nothing is remembered", async () => {
  const { chrome, backend } = setUp();
  signIn(chrome);
  const offered = [project("p1"), project("p2")];
  backend.lookups.set(ORIGIN, { status: "choose", projects: offered });
  await clickIcon(chrome, tabOf(7));
  const page = fromTab(chrome, tabOf(7));
  expect(await ask(chrome, { type: "critiqs:project" }, page)).toEqual({ kind: "choose", projects: offered, origin: ORIGIN });
  const refused = await ask(chrome, { type: "critiqs:project/choose", projectId: "evil", origin: "https://evil.example" }, page);
  expect(refused.kind).toBeUndefined();
  expect(await ask(chrome, { type: "critiqs:project" }, page)).toEqual({ kind: "choose", projects: offered, origin: ORIGIN });
  expect(await ask(chrome, { type: "critiqs:project/choose", projectId: "p2" }, page)).toEqual({ kind: "show", project: project("p2"), choices: offered, origin: ORIGIN });
  expect(await ask(chrome, { type: "critiqs:project" }, page)).toEqual({ kind: "show", project: project("p2"), choices: offered, origin: ORIGIN });
});

test("case 5: start, manageable and add answer for the tab's own site", async () => {
  const { chrome, backend } = setUp();
  signIn(chrome);
  await clickIcon(chrome, tabOf(7));
  const page = fromTab(chrome, tabOf(7));
  expect(await ask(chrome, { type: "critiqs:project" }, page)).toEqual({ kind: "none", origin: ORIGIN });
  const started = await ask(chrome, { type: "critiqs:project/start", origin: "https://evil.example" }, page);
  expect(started).toEqual({ kind: "show", project: project("p-new", "acme-proto.vercel.app"), choices: null, origin: ORIGIN });
  expect(backend.calls.filter(([path]) => path === "projects:addAddress").map(([, args]) => args)).toEqual([{ projectId: "p-new", address: ORIGIN }]);
  backend.manageable = [project("m1", "Mine"), project("m2", "Team")];
  expect(await ask(chrome, { type: "critiqs:project/manageable" }, page)).toEqual({ projects: backend.manageable, complete: true });
  const added = await ask(chrome, { type: "critiqs:project/add", projectId: "m2", origin: "https://evil.example" }, page);
  expect(added).toEqual({ kind: "show", project: project("m2", "Team"), choices: null, origin: ORIGIN });
  expect(backend.calls.filter(([path]) => path === "projects:addAddress").at(-1)?.[1]).toEqual({ projectId: "m2", address: ORIGIN });
});

test("case 5: signed out, or on an address no project lists, the lookup says so without asking the backend", async () => {
  const { chrome, backend } = setUp([tabOf(7), tabOf(8, "file:///home/report.html")]);
  await clickIcon(chrome, tabOf(7));
  await clickIcon(chrome, tabOf(8, "file:///home/report.html"));
  expect(await ask(chrome, { type: "critiqs:project" }, fromTab(chrome, tabOf(7)))).toEqual({ signIn: { state: "ended" } });
  signIn(chrome);
  expect(await ask(chrome, { type: "critiqs:project" }, fromTab(chrome, tabOf(8, "file:///home/report.html")))).toEqual({ kind: "unsupported" });
  expect(backend.calls).toEqual([]);
});

// ---------------------------------------------------------------------------
// 6. Screenshots

test("case 6: critiqs:capture answers a PNG of the sender's own tab, and nothing when another tab is in front", async () => {
  const { chrome, tabs } = setUp([tabOf(7, undefined, { windowId: 4 })]);
  await clickIcon(chrome, tabOf(7, undefined, { windowId: 4 }));
  const page = fromTab(chrome, tabOf(7, undefined, { windowId: 4 }));
  expect(await ask(chrome, { type: "critiqs:capture" }, page)).toEqual({ image: `data:image/png;base64,${btoa("png")}` });
  expect(chrome.calls).toContain("tabs.captureVisibleTab 4 png");
  chrome.calls.length = 0;
  tabs.set(7, tabOf(7, undefined, { windowId: 4, active: false }));
  expect(await ask(chrome, { type: "critiqs:capture" }, page)).toEqual({ image: null });
  expect(chrome.calls.filter((call) => call.startsWith("tabs.captureVisibleTab"))).toEqual([]);
  // The person switched tabs while Chrome took the picture: it may be of another tab.
  tabs.set(7, tabOf(7, undefined, { windowId: 4 }));
  chrome.behavior.capture = async () => (tabs.set(7, tabOf(7, undefined, { windowId: 4, lastAccessed: 2 })), `data:image/png;base64,${btoa("png")}`);
  expect(await ask(chrome, { type: "critiqs:capture" }, page)).toEqual({ image: null });
});

// ---------------------------------------------------------------------------
// 7. Session changes reach every tab

test("case 7: signing out and changing the name reach every tab with Critiqs open", async () => {
  const { chrome } = setUp([tabOf(7), tabOf(9, "https://other.example/")]);
  signIn(chrome);
  await clickIcon(chrome, tabOf(7));
  await clickIcon(chrome, tabOf(9, "https://other.example/"));
  chrome.tabMessages.length = 0;
  expect(await ask(chrome, { type: "critiqs:set-name", name: "Dana Lee" }, fromTab(chrome, tabOf(7)))).toEqual({ applied: true });
  await settle(10);
  expect(chrome.tabMessages).toContainEqual([7, SESSION_CHANGED]);
  expect(chrome.tabMessages).toContainEqual([9, SESSION_CHANGED]);
  expect((await ask(chrome, { type: "critiqs:session" }, fromTab(chrome, tabOf(9, "https://other.example/")))).signIn.reviewer.name).toBe("Dana Lee");
  chrome.tabMessages.length = 0;
  expect(await ask(chrome, { type: "critiqs:sign-out" }, fromTab(chrome, tabOf(7)))).toEqual({ signedOut: true });
  await settle(10);
  expect(chrome.tabMessages).toContainEqual([7, SESSION_CHANGED]);
  expect(chrome.tabMessages).toContainEqual([9, SESSION_CHANGED]);
  expect(await ask(chrome, { type: "critiqs:session" }, fromTab(chrome, tabOf(9, "https://other.example/")))).toEqual({ signIn: { state: "ended" } });
});

test("case 7: signing in, renaming or out elsewhere in the extension reaches every tab too; a renewal alone doesn't", async () => {
  const { chrome } = setUp([tabOf(7), tabOf(9, "https://other.example/")]);
  signIn(chrome);
  await clickIcon(chrome, tabOf(7));
  chrome.tabMessages.length = 0;
  // A renewal: new tokens, the same reviewer.
  await ask(chrome, { type: "critiqs:token", force: true }, fromTab(chrome, tabOf(7)));
  await settle(10);
  expect(chrome.tabMessages).toEqual([]);
  // Another extension page keeps its own session over the same storage.
  const panel = new ExtensionSession(SIGN_IN, panelSignIn(SIGN_IN), chrome.storage.local, chrome.storage.onChanged);
  await panel.ready;
  await chrome.storage.local.set({ [sessionKey(SIGN_IN)]: storedSession({ reviewer: { id: "dana", name: "Dana Lee", email: "dana@example.com" } }) });
  await settle(10);
  expect(chrome.tabMessages.map(([tabId]) => tabId).sort()).toEqual([7, 9]);
  chrome.tabMessages.length = 0;
  await panel.signOut();
  await settle(10);
  // Told at the sign-out mark, and again as the session leaves storage: each tab at least once.
  expect([...new Set(chrome.tabMessages.map(([tabId]) => tabId))].sort()).toEqual([7, 9]);
  // Signing in again there.
  chrome.tabMessages.length = 0;
  await panel.signedIn(storedSession());
  await settle(10);
  expect(chrome.tabMessages.map(([tabId]) => tabId).sort()).toEqual([7, 9]);
});

// ---------------------------------------------------------------------------
// The sender gate for the rest

test("every request from a frame, another extension, or a tab Critiqs isn't open in is refused", async () => {
  const { chrome } = setUp([tabOf(7), tabOf(8)]);
  signIn(chrome);
  await clickIcon(chrome, tabOf(7));
  const requests = [
    { type: "critiqs:session" },
    { type: "critiqs:sign-in/email", email: "dana@example.com" },
    { type: "critiqs:sign-out" },
    { type: "critiqs:set-name", name: "Mallory" },
    { type: "critiqs:project" },
    { type: "critiqs:project/start" },
    { type: "critiqs:project/manageable" },
    { type: "critiqs:capture" },
    { type: "critiqs:auto" },
    { type: "critiqs:hidden", hidden: true },
    { type: "critiqs:open" },
  ];
  for (const request of requests) {
    for (const sender of [fromTab(chrome, tabOf(7), { frameId: 2 }), fromTab(chrome, tabOf(8)), fromTab(chrome, tabOf(7), { id: "another-extension" })]) {
      // A refusal, and nothing else, besides whether it means Critiqs isn't open in the tab.
      expect(Object.keys(await ask(chrome, request, sender)).filter((key) => key !== "notOpen")).toEqual(["refused"]);
    }
  }
  // Sign-in is the sign-in frame's alone: even the tab's own page is refused.
  expect(Object.keys(await ask(chrome, { type: "critiqs:sign-in/email", email: "dana@example.com" }, fromTab(chrome, tabOf(7))))).toEqual(["refused"]);
  // Nothing changed: still signed in, no screenshot taken.
  expect(await ask(chrome, { type: "critiqs:session" }, fromTab(chrome, tabOf(7)))).toEqual({ signIn: { state: "good", reviewer: { id: "dana", name: "Dana", email: "dana@example.com" }, endsAt: expect.any(Number) } });
  expect(chrome.calls.filter((call) => call.startsWith("tabs.captureVisibleTab"))).toEqual([]);
});

test("critiqs:open answers only for a tab Critiqs is open in; any other tab is told it isn't open", async () => {
  const { chrome } = setUp([tabOf(7), tabOf(8)]);
  await clickIcon(chrome, tabOf(7));
  expect(await ask(chrome, { type: "critiqs:open" }, fromTab(chrome, tabOf(7)))).toEqual({ open: true });
  expect(await ask(chrome, { type: "critiqs:open" }, fromTab(chrome, tabOf(8)))).toMatchObject({ notOpen: true });
});

test("critiqs:auto says whether the tab's site shows comments automatically; critiqs:hidden keeps the tab's toggle", async () => {
  const { chrome } = setUp();
  await clickIcon(chrome, tabOf(7));
  const page = fromTab(chrome, tabOf(7));
  expect(await ask(chrome, { type: "critiqs:auto" }, page)).toEqual({ on: false });
  await showAutomatically(chrome, ORIGIN);
  expect(await ask(chrome, { type: "critiqs:auto" }, page)).toEqual({ on: true });
  expect(await ask(chrome, { type: "critiqs:hidden", hidden: true }, page)).toEqual({ hidden: true });
});

test("a sign-in handle works only on the site its tab was on when the sign-in started, and ends when the tab closes", async () => {
  const { chrome, tabs } = setUp([tabOf(7), tabOf(8)]);
  await clickIcon(chrome, tabOf(7));
  const frame = await signInFrame(chrome, tabOf(7));
  const sent = await ask(chrome, { type: "critiqs:sign-in/email", email: "dana@example.com" }, frame);
  // The same tab, opened again on another site (a click there marks it open for that site), its frame unchanged.
  const elsewhere = tabOf(7, "https://elsewhere.example/");
  tabs.set(7, elsewhere);
  await clickIcon(chrome, elsewhere);
  expect(typeof (await ask(chrome, { type: "critiqs:sign-in/code", handle: sent.handle, code: DEVELOPMENT_CODE }, { ...frame, tab: elsewhere })).refused).toBe("string");
  // Leaving the site ends the tab's sign-ins too.
  chrome.tabs.onUpdated.fire(7, { url: "https://third.example/" }, tabOf(7, "https://third.example/"));
  await settle(10);
  // Closing a tab ends the sign-ins it started.
  await clickIcon(chrome, tabOf(8));
  await ask(chrome, { type: "critiqs:sign-in/email", email: "erin@example.com" }, await signInFrame(chrome, tabOf(8)));
  expect([...chrome.storage.session.items.keys()].filter((key) => key.startsWith("sign-in:"))).toHaveLength(1);
  chrome.tabs.onRemoved.fire(8);
  await settle(10);
  expect([...chrome.storage.session.items.keys()].filter((key) => key.startsWith("sign-in:"))).toHaveLength(0);
});

test("pages with no origin of their own, such as file:// pages, are told apart by their address: another one in the tab gets no token", async () => {
  const { chrome, tabs } = setUp([tabOf(7, "file:///home/dana/a.html")]);
  signIn(chrome);
  await clickIcon(chrome, tabOf(7, "file:///home/dana/a.html"));
  expect((await ask(chrome, { type: "critiqs:token", force: false }, fromTab(chrome, tabOf(7, "file:///home/dana/a.html")))).token).toBe(storedSession().accessToken);
  tabs.set(7, tabOf(7, "file:///home/dana/b.html"));
  expect(typeof (await ask(chrome, { type: "critiqs:token", force: false }, fromTab(chrome, tabOf(7, "file:///home/dana/b.html")))).refused).toBe("string");
});

test("the sign-in frame is told whether its card offers Not now: only the card asked for after the sign-in ended", async () => {
  const { chrome } = setUp();
  await clickIcon(chrome, tabOf(7));
  const { fakePort } = await import("./fake-chrome.ts");
  for (const closable of [false, true]) {
    const card = await ask(chrome, { type: "critiqs:card", closable }, fromTab(chrome, tabOf(7)));
    const extension = `chrome-extension://${chrome.runtime.id}`;
    const port = fakePort(`critiqs:frame:${card.nonce}`, { id: chrome.runtime.id, frameId: 1, tab: tabOf(7), url: `${extension}/signin.html#${card.nonce}`, origin: extension, documentId: `doc-${closable}` });
    chrome.runtime.onConnect.fire(port);
    await settle(20);
    expect(port.posted).toEqual([{ type: "accepted", closable }]);
  }
});

// ---------------------------------------------------------------------------
// A sign-in that ends while a page stays open (tier-2 addendum, T9)

test("T9: the session answer gives the session's end on this computer's clock; a renewal the service fails is can't tell, while past the end the sign-in has ended", async () => {
  let ahead = 0;
  const { chrome } = setUp([tabOf(7)], { now: () => Date.now() + ahead });
  const endsAt = Date.now() + 86_400_000;
  signIn(chrome, { expiresAt: Date.now() + 10_000, sessionEndsAt: endsAt });
  await clickIcon(chrome, tabOf(7));
  const tab = fromTab(chrome, tabOf(7));
  // The worker's clock runs a second ahead: the end it gives is still on the computer's clock.
  ahead = 1000;
  const view = await ask(chrome, { type: "critiqs:session" }, tab);
  expect(view.signIn.reviewer.id).toBe("dana");
  expect(Math.abs(view.signIn.endsAt - (endsAt - 1000))).toBeLessThan(50);
  // The service fails the renewal: no token, and the worker can't tell; the sign-in stands.
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input instanceof Request ? input.url : input).endsWith("/auth/refresh") ? new Response("Unavailable", { status: 503 }) : inner(input, init)) as typeof fetch;
  expect(await ask(chrome, { type: "critiqs:token", force: false }, tab)).toEqual({ signIn: { state: "unknown", retryAfterMs: null }, token: null });
  expect((await ask(chrome, { type: "critiqs:session" }, tab)).signIn.state).toBe("good");
  // Past the session's end: ended, from either request.
  ahead = 2 * 86_400_000;
  expect(await ask(chrome, { type: "critiqs:token", force: false }, tab)).toEqual({ signIn: { state: "ended" }, token: null });
  expect(await ask(chrome, { type: "critiqs:session" }, tab)).toEqual({ signIn: { state: "ended" } });
});

test("a new sign-in by the same reviewer is told to every tab, even before the ended session was cleared; a renewal isn't", async () => {
  const { tellsTabs } = await import("../src/worker.ts");
  const key = sessionKey(SIGN_IN);
  const ended = storedSession({ sessionEndsAt: Date.now() - 1 });
  const again = storedSession({ refreshToken: `new-refresh-${"n".repeat(40)}`, sessionEndsAt: Date.now() + 90 * 86_400_000 });
  // The same reviewer signs in again over the session that ended, before it was deleted: tabs that saw "signed out" hear it.
  expect(tellsTabs(key, { oldValue: ended, newValue: again })).toBe(true);
  // A renewal: a new token, the same session.
  expect(tellsTabs(key, { oldValue: again, newValue: { ...again, accessToken: accessToken("Dana", 9), refreshToken: `renewed-${"r".repeat(40)}` } })).toBe(false);
  // A new name is told, as before; so is a sign-out.
  expect(tellsTabs(key, { oldValue: again, newValue: { ...again, reviewer: { ...again.reviewer, name: "Dana Lee" } } })).toBe(true);
  expect(tellsTabs(key, { oldValue: again, newValue: undefined })).toBe(true);
});

test("a token answer never carries a token beside anything but good, even if the session ended while it was fetched", async () => {
  const { overlayRouter, openKey } = await import("../src/overlay-router.ts");
  const chrome = fakeChrome();
  chrome.behavior.tab = () => tabOf(7);
  await chrome.storage.session.set({ [openKey(7)]: { origin: ORIGIN } });
  // A session whose token came back just as its end passed: the reviewer is gone by the time the answer is made.
  let ended = false;
  const session = {
    tokenFor: async () => {
      ended = true;
      return { token: "a-token-from-just-before-the-end" };
    },
    get reviewer() {
      return ended ? null : { id: "dana", name: "Dana", email: "dana@example.com", pictureUrl: null };
    },
    endsAt: null,
  };
  const router = overlayRouter(chrome, async () => ({ url: BACKEND, signInUrl: SIGN_IN, client: panelSignIn(SIGN_IN), session: session as never }));
  const answer = await router.handle({ type: "critiqs:token", force: false }, fromTab(chrome, tabOf(7)));
  expect(answer).toEqual({ signIn: { state: "ended" }, token: null });
});

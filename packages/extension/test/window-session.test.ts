import { afterEach, expect, test } from "bun:test";
import type { MessageSender, Tab } from "../src/chrome.ts";
import { sessionKey } from "../src/session.ts";
import { WINDOW_SIGNED_OUT } from "../src/window-protocol.ts";
import { startWorker } from "../src/worker.ts";
import { accessToken, BACKEND, type FakeBackend, fakeBackend, SIGN_IN } from "./fake-backend.ts";
import { type FakeChrome, fakeChrome, fakeEvent, settle } from "./fake-chrome.ts";

// The Critiqs window works for the reviewer it opened with: after a sign-out,
// or another reviewer's sign-in, it gets no token and says why.

const ORIGIN = "https://acme-proto.vercel.app";
const EXTENSION = "chrome-extension://pfdpnmmiemejphfghkalofichdcoandg";
const tab: Tab = { id: 7, windowId: 1, active: true, lastAccessed: 1, url: `${ORIGIN}/users/42` };
let backend: FakeBackend | null = null;
afterEach(() => {
  backend?.restore();
  backend = null;
});

const stored = (id: string, email: string) => ({
  accessToken: accessToken(id, 0),
  refreshToken: `stored-refresh-${id}-${"s".repeat(40)}`,
  expiresAt: Date.now() + 15 * 60_000,
  sessionEndsAt: Date.now() + 86_400_000,
  reviewer: { id, name: id, email },
});

async function ask(chrome: FakeChrome, message: unknown, sender: MessageSender): Promise<any> {
  let answer: unknown = "no answer";
  chrome.runtime.onMessage.fire(message, sender, (value) => void (answer = value));
  for (let wait = 0; wait < 200 && answer === "no answer"; wait++) await Bun.sleep(2);
  return answer;
}

test("a sign-out or another reviewer's sign-in after the window opened: the window gets no token and is told why", async () => {
  backend = fakeBackend();
  const chrome = fakeChrome();
  const opened: { id: number }[] = [];
  (chrome as unknown as { windows: unknown }).windows = {
    create: async () => (opened.push({ id: 101 }), { id: 101 }),
    get: async () => ({ id: 1, left: 0, top: 0, width: 1280, height: 800 }),
    update: async () => ({}),
    remove: async () => undefined,
    onRemoved: fakeEvent(),
  };
  chrome.behavior.tab = () => tab;
  chrome.behavior.tabs = () => [tab];
  chrome.storage.local.items.set(sessionKey(SIGN_IN), stored("user-dana", "dana@example.com"));
  startWorker(chrome, BACKEND);
  chrome.action.onClicked.fire(tab);
  await settle(10);
  const page = { id: chrome.runtime.id, frameId: 0, tab, url: tab.url } as MessageSender;
  const inWindow = { id: chrome.runtime.id, frameId: 0, tab: { id: 900, windowId: 101, active: true, url: `${EXTENSION}/secrets.html` }, url: `${EXTENSION}/secrets.html` } as MessageSender;
  expect((await ask(chrome, { type: "critiqs:window/open", screen: { kind: "your-ai-key" } }, page)).opened).toBe(true);
  expect(typeof (await ask(chrome, { type: "critiqs:token", force: false }, inWindow)).token).toBe("string");
  // Another reviewer signs in (in another tab): the window refuses, and the worker tells extension pages.
  await chrome.storage.local.set({ [sessionKey(SIGN_IN)]: stored("user-erin", "erin@example.com") });
  await settle(20);
  expect(chrome.calls.some((call) => call.includes("critiqs:window/session-changed"))).toBe(true);
  expect(await ask(chrome, { type: "critiqs:token", force: false }, inWindow)).toEqual({ refused: WINDOW_SIGNED_OUT });
  expect(await ask(chrome, { type: "critiqs:window/screen" }, inWindow)).toEqual({ refused: WINDOW_SIGNED_OUT });
  // Leaving it still tells the tab.
  expect(await ask(chrome, { type: "critiqs:window/done", outcome: "closed" }, inWindow)).toEqual({ done: true });
});

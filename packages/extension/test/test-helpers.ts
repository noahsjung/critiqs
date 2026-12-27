import type { MessageSender, Tab } from "../src/chrome.ts";
import { sessionKey, type StoredSession } from "../src/session.ts";
import { startWorker } from "../src/worker.ts";
import { accessToken, BACKEND, fakeBackend, SIGN_IN } from "./fake-backend.ts";
import { type FakeChrome, fakeChrome, settle } from "./fake-chrome.ts";

export const TEST_ORIGIN = "https://acme-proto.vercel.app";

export const tabOf = (id: number, url = `${TEST_ORIGIN}/users/42`, extra: Partial<Tab> = {}): Tab => ({
  id,
  windowId: 1,
  active: true,
  lastAccessed: 1,
  url,
  ...extra,
});

/** Chrome with these tabs open, and a fresh worker and fake backend started in it. */
export function startWorkerHarness(tabs: Tab[] = [tabOf(7)], options: { now?: () => number } = {}) {
  const backend = fakeBackend();
  const chrome = fakeChrome();
  const byId = new Map(tabs.map((tab) => [tab.id!, tab]));
  chrome.behavior.tab = (tabId) => byId.get(tabId) ?? tabOf(tabId);
  chrome.behavior.tabs = () => [...byId.values()];
  startWorker(chrome, BACKEND, options);
  return { chrome, backend, tabs: byId };
}

/** The content script in a tab's top page, as Chrome describes the sender. */
export const fromTab = (chrome: FakeChrome, tab: Tab, extra: Partial<MessageSender> = {}): MessageSender => ({
  id: chrome.runtime.id,
  frameId: 0,
  tab,
  ...extra,
});

/** The person clicks the icon on a tab: the worker adds Critiqs to it. */
export async function clickIcon(chrome: FakeChrome, tab: Tab): Promise<void> {
  chrome.action.onClicked.fire(tab);
  await settle(10);
}

export const storedWorkerSession = (extra: Record<string, unknown> = {}) => ({
  accessToken: accessToken("Dana", 0),
  refreshToken: `stored-refresh-${"s".repeat(40)}`,
  expiresAt: Date.now() + 15 * 60_000,
  sessionEndsAt: Date.now() + 86_400_000,
  reviewer: { id: "dana", name: "Dana", email: "dana@example.com" },
  ...extra,
});

export const signInWorker = (chrome: FakeChrome, extra: Record<string, unknown> = {}) =>
  chrome.storage.local.items.set(sessionKey(SIGN_IN), storedWorkerSession(extra));

export const SESSION_SIGN_IN = "https://signin.example";
export const SESSION_KEY = sessionKey(SESSION_SIGN_IN);
export const SESSION_NOW = 1_800_000_000_000;

export const sessionToken = (name: string, serial: string) =>
  `h.${btoa(JSON.stringify({ sub: "dana", name, email: "dana@example.com" })).replace(/=+$/, "")}.${serial}`;

export const storedExtensionSession = (changes: Partial<StoredSession> = {}): StoredSession => ({
  accessToken: sessionToken("Dana", "a1"),
  refreshToken: "r1",
  expiresAt: SESSION_NOW + 15 * 60_000,
  sessionEndsAt: SESSION_NOW + 30 * 86_400_000,
  reviewer: { id: "dana", name: "Dana", email: "dana@example.com" },
  ...changes,
});

// Acceptance T7.4 and T4.3's unit part: the worker's keeper of the Critiqs
// window, as tier2-design §5 names it. The content script asks
// `critiqs:window/open { screen }`; the worker opens one popup window at
// `secrets.html` (or focuses the one open), answers the window's
// `critiqs:window/screen`, `critiqs:token` and `critiqs:window/done` only
// from that window, and tells the opener tab `critiqs:window/ended` when the
// person saves or closes it. A project screen must name the project the
// worker last showed in that tab.
//
// Named so the default `bun test` doesn't pick it up until the window is
// built (tier 2's second pull request): `bun test ./test/tier2-window.acceptance.ts`
// runs it, and `bun run check:tier2` reports it as T4.3 and T7.4. The builder
// renames it to `tier2-window.test.ts` once it passes.
import { afterEach, expect, test } from "bun:test";
import type { MessageSender, Tab } from "../src/chrome.ts";
import { sessionKey } from "../src/session.ts";
import { startWorker } from "../src/worker.ts";
import { accessToken, BACKEND, type FakeBackend, fakeBackend, SIGN_IN } from "./fake-backend.ts";
import { type FakeChrome, fakeChrome, fakeEvent, settle } from "./fake-chrome.ts";

const ORIGIN = "https://acme-proto.vercel.app";
const ID = "pfdpnmmiemejphfghkalofichdcoandg";
const EXTENSION = `chrome-extension://${ID}`;
const tabOf = (id: number, url = `${ORIGIN}/users/42`, windowId = 1): Tab => ({ id, windowId, active: true, lastAccessed: 1, url });

let backend: FakeBackend | null = null;
afterEach(() => {
  backend?.restore();
  backend = null;
});

interface FakeWindow {
  id: number;
  type?: string;
  url?: string;
  width?: number;
  height?: number;
  left?: number;
  top?: number;
  focused?: boolean;
}

type WithWindows = FakeChrome & {
  windows: {
    created: FakeWindow[];
    updates: [number, Record<string, unknown>][];
    removed: number[];
    failCreate: boolean;
    create(options: Omit<FakeWindow, "id">): Promise<FakeWindow>;
    get(windowId: number): Promise<FakeWindow>;
    getAll(): Promise<FakeWindow[]>;
    update(windowId: number, change: Record<string, unknown>): Promise<FakeWindow>;
    remove(windowId: number): Promise<void>;
    onRemoved: ReturnType<typeof fakeEvent<(windowId: number) => void>>;
  };
};

/** A worker with Dana signed in and Critiqs open in tabs 7 and 8, and a fake of Chrome's windows. */
async function setUp() {
  backend = fakeBackend();
  const chrome = fakeChrome() as WithWindows;
  let next = 100;
  const open = new Map<number, FakeWindow>([[1, { id: 1, left: 0, top: 0, width: 1280, height: 800, focused: true }]]);
  chrome.windows = {
    created: [],
    updates: [],
    removed: [],
    failCreate: false,
    async create(options) {
      if (chrome.windows.failCreate) throw new Error("Refused by policy.");
      const made = { id: ++next, ...options };
      chrome.windows.created.push(made);
      open.set(made.id, made);
      return made;
    },
    get: async (windowId) => open.get(windowId) ?? Promise.reject(new Error(`No window with id: ${windowId}.`)),
    getAll: async () => [...open.values()],
    async update(windowId, change) {
      chrome.windows.updates.push([windowId, change]);
      const found = open.get(windowId);
      if (found === undefined) throw new Error(`No window with id: ${windowId}.`);
      return Object.assign(found, change);
    },
    async remove(windowId) {
      chrome.windows.removed.push(windowId);
      open.delete(windowId);
      chrome.windows.onRemoved.fire(windowId);
    },
    onRemoved: fakeEvent(),
  };
  const tabs = new Map([7, 8].map((id) => [id, tabOf(id)]));
  chrome.behavior.tab = (tabId) => tabs.get(tabId) ?? tabOf(tabId);
  chrome.behavior.tabs = () => [...tabs.values()];
  chrome.storage.local.items.set(sessionKey(SIGN_IN), {
    accessToken: accessToken("Dana", 0),
    refreshToken: `stored-refresh-${"s".repeat(40)}`,
    expiresAt: Date.now() + 15 * 60_000,
    sessionEndsAt: Date.now() + 86_400_000,
    reviewer: { id: "user-dana", name: "Dana", email: "dana@example.com" },
  });
  startWorker(chrome, BACKEND);
  for (const tab of tabs.values()) {
    chrome.action.onClicked.fire(tab);
    await settle(10);
  }
  return chrome;
}

const page = (chrome: FakeChrome, tab: Tab): MessageSender => ({ id: chrome.runtime.id, frameId: 0, tab, url: tab.url, origin: ORIGIN } as MessageSender);
/** secrets.html in a window: the one the worker opened, or any other (an ordinary tab the person opened it in). */
const inWindow = (chrome: FakeChrome, windowId: number, tabId = 900): MessageSender =>
  ({ id: chrome.runtime.id, frameId: 0, tab: { id: tabId, windowId, active: true, lastAccessed: 1, url: `${EXTENSION}/secrets.html` }, url: `${EXTENSION}/secrets.html`, origin: EXTENSION }) as MessageSender;

async function ask(chrome: FakeChrome, message: unknown, sender: MessageSender): Promise<any> {
  let answer: unknown = "no answer";
  let answered = false;
  chrome.runtime.onMessage.fire(message, sender, (value) => {
    answer = value;
    answered = true;
  });
  for (let wait = 0; wait < 200 && !answered; wait++) await Bun.sleep(2);
  return answer;
}

const refused = (answer: unknown) => typeof answer === "object" && answer !== null && "refused" in answer;
const opened = (answer: unknown) => typeof answer === "object" && answer !== null && (answer as { opened?: unknown }).opened === true;
const ended = (chrome: FakeChrome, tabId: number) => chrome.tabMessages.filter(([id, message]) => id === tabId && (message as { type?: string }).type === "critiqs:window/ended").map(([, message]) => (message as { outcome?: string }).outcome);

/** Opens the window for `screen` from tab 7 and answers the window the worker made. */
async function openWindow(chrome: WithWindows, screen: unknown = { kind: "your-ai-key" }, tab = tabOf(7)) {
  const answer = await ask(chrome, { type: "critiqs:window/open", screen }, page(chrome, tab));
  expect(opened(answer) ? "opened" : `critiqs:window/open answered ${JSON.stringify(answer)}`).toBe("opened");
  const made = chrome.windows.created.at(-1)!;
  return { answer, made };
}

test("T7.4 critiqs:window/open opens one popup window at secrets.html over the tab's window", async () => {
  const chrome = await setUp();
  const { made } = await openWindow(chrome);
  expect({ type: made.type, url: made.url }).toEqual({ type: "popup", url: `${EXTENSION}/secrets.html` });
  expect(chrome.windows.created.length).toBe(1);
});

test("T7.4 the window the worker opened is answered its screen and a token; secrets.html elsewhere is refused and gets nothing", async () => {
  const chrome = await setUp();
  const { made } = await openWindow(chrome);
  const screen = await ask(chrome, { type: "critiqs:window/screen" }, inWindow(chrome, made.id));
  expect(screen?.screen).toEqual({ kind: "your-ai-key" });
  const token = await ask(chrome, { type: "critiqs:token", force: false }, inWindow(chrome, made.id));
  expect(typeof token?.token).toBe("string");
  for (const message of [{ type: "critiqs:window/screen" }, { type: "critiqs:token", force: false }, { type: "critiqs:window/done", outcome: "saved" }]) {
    const answer = await ask(chrome, message, inWindow(chrome, 55, 901));
    expect(refused(answer) ? "refused" : `${message.type} from an ordinary tab answered ${JSON.stringify(answer)}`).toBe("refused");
  }
  expect(ended(chrome, 7)).toEqual([]);
});

test("T7.4 the content script and its frames can't ask the window's questions", async () => {
  const chrome = await setUp();
  await openWindow(chrome);
  for (const message of [{ type: "critiqs:window/screen" }, { type: "critiqs:window/done", outcome: "saved" }]) {
    expect(refused(await ask(chrome, message, page(chrome, tabOf(7))))).toBe(true);
    expect(refused(await ask(chrome, message, { ...page(chrome, tabOf(7)), frameId: 3, url: `${EXTENSION}/signin.html#x`, origin: EXTENSION } as MessageSender))).toBe(true);
  }
});

test("T7.4 one window: the same screen again focuses it; another screen replaces it and the first opener hears closed", async () => {
  const chrome = await setUp();
  const { made } = await openWindow(chrome);
  await openWindow(chrome);
  expect(chrome.windows.created.length).toBe(1);
  expect(chrome.windows.updates.some(([id, change]) => id === made.id && change.focused === true)).toBe(true);
  const answer = await ask(chrome, { type: "critiqs:window/open", screen: { kind: "tracker-token", tracker: "linear" } }, page(chrome, tabOf(8)));
  expect(opened(answer)).toBe(true);
  expect(chrome.windows.created.length).toBe(1);
  expect((await ask(chrome, { type: "critiqs:window/screen" }, inWindow(chrome, made.id)))?.screen).toEqual({ kind: "tracker-token", tracker: "linear" });
  expect(ended(chrome, 7)).toEqual(["closed"]);
});

test("T7.4 saving tells the opener saved; closing the window tells it closed", async () => {
  const chrome = await setUp();
  const { made } = await openWindow(chrome);
  expect(refused(await ask(chrome, { type: "critiqs:window/done", outcome: "saved" }, inWindow(chrome, made.id)))).toBe(false);
  await settle(10);
  expect(ended(chrome, 7)).toEqual(["saved"]);
  const again = await openWindow(chrome);
  chrome.windows.onRemoved.fire(again.made.id);
  await settle(10);
  expect(ended(chrome, 7)).toEqual(["saved", "closed"]);
});

test("T7.4 the opener's tab closed: the window's save still counts, and nobody is told", async () => {
  const chrome = await setUp();
  const { made } = await openWindow(chrome);
  chrome.tabs.onRemoved.fire(7);
  await settle(10);
  const token = await ask(chrome, { type: "critiqs:token", force: false }, inWindow(chrome, made.id));
  expect(typeof token?.token).toBe("string");
});

test("T7.4 Chrome refusing to open the window answers unavailable, and nothing is kept", async () => {
  const chrome = await setUp();
  chrome.windows.failCreate = true;
  const answer = await ask(chrome, { type: "critiqs:window/open", screen: { kind: "your-ai-key" } }, page(chrome, tabOf(7)));
  expect(typeof answer === "object" && answer !== null && "failed" in answer ? "failed" : `answered ${JSON.stringify(answer)}`).toBe("failed");
  expect(refused(await ask(chrome, { type: "critiqs:window/screen" }, inWindow(chrome, 101)))).toBe(true);
});

test("T4.3 the worker refuses critiqs:window/open naming a project it didn't show in that tab", async () => {
  const chrome = await setUp();
  const answer = await ask(chrome, { type: "critiqs:window/open", screen: { kind: "project-ai-key", projectId: "project-not-shown" } }, page(chrome, tabOf(7)));
  expect(refused(answer) ? "refused" : `answered ${JSON.stringify(answer)}`).toBe("refused");
  expect(chrome.windows.created.length).toBe(0);
});

test("T4.3 a screen the worker doesn't know is refused", async () => {
  const chrome = await setUp();
  for (const screen of [{ kind: "sign-in-as", email: "x@example.com" }, { kind: "your-ai-key", url: "https://evil.example/" }, null, "your-ai-key"]) {
    const answer = await ask(chrome, { type: "critiqs:window/open", screen }, page(chrome, tabOf(7)));
    // The worker answers it (it is a request it knows); unknown fields are dropped or the request refused; never a window at another address.
    expect(answer === "no answer" ? `critiqs:window/open with ${JSON.stringify(screen)} wasn't answered` : "answered").toBe("answered");
    expect(chrome.windows.created.every((made) => made.url === `${EXTENSION}/secrets.html`)).toBe(true);
    if (screen === null || typeof screen === "string" || screen.kind === "sign-in-as") expect(opened(answer)).toBe(false);
  }
});

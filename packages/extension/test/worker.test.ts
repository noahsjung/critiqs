import { afterEach, expect, test } from "bun:test";
import type { MessageSender, Tab } from "../src/chrome.ts";
import { PRESENT, SESSION_CHANGED, TOGGLE } from "../src/overlay-protocol.ts";
import { sessionKey } from "../src/session.ts";
import { AUTO_SITES, siteScriptId, sitePattern } from "../src/site-access.ts";
import { startWorker } from "../src/worker.ts";
import { accessToken, BACKEND, type FakeBackend, fakeBackend, SIGN_IN } from "./fake-backend.ts";
import { type FakeChrome, fakeChrome, settle } from "./fake-chrome.ts";

// The worker: the icon's click adds Critiqs to the page or hides and shows it,
// Critiqs comes back after a reload, a page Chrome protects gets the icon's
// popup, and the worker answers only Critiqs's own content script in a tab's
// top page.

const ORIGIN = "https://acme-proto.vercel.app";
const tabOf = (id: number, url = `${ORIGIN}/users/42`): Tab => ({ id, windowId: 1, active: true, lastAccessed: 1, url });

let backend: FakeBackend | null = null;
afterEach(() => {
  backend?.restore();
  backend = null;
});

function setUp(tabs: Tab[] = [tabOf(7)]) {
  backend = fakeBackend();
  const chrome = fakeChrome();
  const byId = new Map(tabs.map((tab) => [tab.id!, tab]));
  chrome.behavior.tab = (tabId) => byId.get(tabId) ?? tabOf(tabId);
  chrome.behavior.tabs = () => [...byId.values()];
  startWorker(chrome, BACKEND);
  return { chrome, tabs: byId };
}

const fromTab = (chrome: FakeChrome, tab: Tab, extra: Partial<MessageSender> = {}): MessageSender => ({ id: chrome.runtime.id, frameId: 0, tab, ...extra });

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

async function clickIcon(chrome: FakeChrome, tab: Tab) {
  chrome.action.onClicked.fire(tab);
  await settle(10);
}

function signIn(chrome: FakeChrome) {
  chrome.storage.local.items.set(sessionKey(SIGN_IN), {
    accessToken: accessToken("Dana", 0),
    refreshToken: `stored-refresh-${"s".repeat(40)}`,
    expiresAt: Date.now() + 15 * 60_000,
    sessionEndsAt: Date.now() + 86_400_000,
    reviewer: { id: "user-dana", name: "Dana", email: "dana@example.com" },
  });
}

const injections = (chrome: FakeChrome) => chrome.calls.filter((call) => call.startsWith("scripting.executeScript"));

test("a click on a page without Critiqs adds the overlay script to that tab", async () => {
  const { chrome } = setUp();
  await clickIcon(chrome, tabOf(7));
  expect(chrome.tabMessages).toEqual([[7, TOGGLE]]);
  expect(injections(chrome)).toEqual(["scripting.executeScript 7 overlay.js"]);
  expect(chrome.storage.session.items.get("overlay:7")).toEqual({ origin: ORIGIN });
});

test("a click on a page where Critiqs runs hides or shows it, and adds nothing", async () => {
  const { chrome } = setUp();
  chrome.behavior.tabReply = async (_tabId, message) => ((message as { type: string }).type === TOGGLE.type ? { toggled: true } : undefined);
  await clickIcon(chrome, tabOf(7));
  expect(chrome.tabMessages).toEqual([[7, TOGGLE]]);
  expect(injections(chrome)).toEqual([]);
});

test("on a page Chrome protects, the icon says why: badge, title, then its own popup, cleared for the next click", async () => {
  const { chrome } = setUp();
  chrome.behavior.executeScript = async () => {
    throw new Error("Cannot access a chrome:// URL");
  };
  await clickIcon(chrome, { ...tabOf(7), url: undefined });
  expect(chrome.calls.filter((call) => call.startsWith("action."))).toEqual([
    "action.setBadgeText 7 !",
    "action.setTitle 7 Critiqs can't open here. Chrome doesn't let extensions use pages like this one.",
    "action.setPopup 7 notice.html",
    "action.openPopup 1",
    "action.setPopup 7 ",
  ]);
  // A refused page grants nothing.
  expect(chrome.storage.session.items.get("overlay:7")).toBeUndefined();
});

test("when Chrome refuses the popup (its window isn't focused) the badge and title still say why, and the next click runs again", async () => {
  const { chrome } = setUp();
  chrome.behavior.executeScript = async () => {
    throw new Error("Cannot access a chrome:// URL");
  };
  chrome.behavior.popupOpens = false;
  await clickIcon(chrome, tabOf(7));
  expect(chrome.calls).toContain("action.setBadgeText 7 !");
  expect(chrome.calls.at(-1)).toBe("action.setPopup 7 ");
});

test("after a reload on the same site, Critiqs comes back by itself once the page has loaded", async () => {
  const { chrome } = setUp();
  await clickIcon(chrome, tabOf(7));
  chrome.tabs.onUpdated.fire(7, { status: "loading" }, tabOf(7));
  chrome.tabs.onUpdated.fire(7, { status: "complete" }, tabOf(7));
  await settle(10);
  expect(chrome.tabMessages.at(-1)).toEqual([7, PRESENT]);
  expect(injections(chrome)).toEqual(["scripting.executeScript 7 overlay.js", "scripting.executeScript 7 overlay.js"]);
});

test("a page that already runs Critiqs isn't given a second one, such as after a change of address within the page", async () => {
  const { chrome } = setUp();
  await clickIcon(chrome, tabOf(7));
  chrome.behavior.tabReply = async () => ({ present: true });
  chrome.tabs.onUpdated.fire(7, { status: "complete" }, tabOf(7));
  await settle(10);
  expect(injections(chrome)).toHaveLength(1);
});

test("a Critiqs the person hid stays hidden after a reload", async () => {
  const { chrome } = setUp();
  await clickIcon(chrome, tabOf(7));
  expect(await ask(chrome, { type: "critiqs:hidden", hidden: true }, fromTab(chrome, tabOf(7)))).toEqual({ hidden: true });
  chrome.tabs.onUpdated.fire(7, { status: "loading" }, tabOf(7));
  chrome.tabs.onUpdated.fire(7, { status: "complete" }, tabOf(7));
  await settle(10);
  expect(injections(chrome)).toHaveLength(1);
  // The next click adds it again, shown.
  await clickIcon(chrome, tabOf(7));
  expect(injections(chrome)).toHaveLength(2);
  expect(chrome.storage.session.items.get("hidden:7")).toBeUndefined();
});

test("another site in the tab ends Critiqs there; coming back needs a click", async () => {
  const { chrome, tabs } = setUp();
  await clickIcon(chrome, tabOf(7));
  tabs.set(7, tabOf(7, "https://elsewhere.example/"));
  chrome.tabs.onUpdated.fire(7, { status: "loading" }, tabOf(7, "https://elsewhere.example/"));
  chrome.tabs.onUpdated.fire(7, { status: "complete" }, tabOf(7, "https://elsewhere.example/"));
  await settle(10);
  tabs.set(7, tabOf(7));
  chrome.tabs.onUpdated.fire(7, { status: "loading" }, tabOf(7));
  chrome.tabs.onUpdated.fire(7, { status: "complete" }, tabOf(7));
  await settle(10);
  expect(injections(chrome)).toHaveLength(1);
  expect(chrome.storage.session.items.get("overlay:7")).toBeUndefined();
});

test("a page with Critiqs installed marks the tab Built in; the same message from a frame inside the page is ignored", async () => {
  const { chrome } = setUp();
  chrome.runtime.onMessage.fire({ type: "critiqs:built-in" }, fromTab(chrome, tabOf(7), { frameId: 3 }), () => {});
  await settle();
  expect(chrome.calls.filter((call) => call.startsWith("action."))).toEqual([]);
  chrome.runtime.onMessage.fire({ type: "critiqs:built-in" }, fromTab(chrome, tabOf(7)), () => {});
  await settle();
  expect(chrome.calls).toContain("action.setTitle 7 Critiqs: Built in. This site has Critiqs installed.");
  expect(chrome.calls).toContain("action.setBadgeText 7 ✓");
});

test("a message from another extension, or from no tab, marks nothing", async () => {
  const { chrome } = setUp();
  chrome.runtime.onMessage.fire({ type: "critiqs:built-in" }, fromTab(chrome, tabOf(7), { id: "another-extension-id" }), () => {});
  chrome.runtime.onMessage.fire({ type: "critiqs:built-in" }, { id: chrome.runtime.id }, () => {});
  await settle();
  expect(chrome.calls.filter((call) => call.startsWith("action."))).toEqual([]);
});

test("a new page in the tab clears the icon's badge from the last one", async () => {
  const { chrome } = setUp();
  chrome.tabs.onUpdated.fire(7, { status: "loading" }, tabOf(7));
  await settle();
  expect(chrome.calls).toContain("action.setBadgeText 7 ");
});

test("a token request from a frame inside the page gets no token", async () => {
  const { chrome } = setUp();
  signIn(chrome);
  await clickIcon(chrome, tabOf(7));
  const answer = await ask(chrome, { type: "critiqs:token", force: false }, fromTab(chrome, tabOf(7), { frameId: 2 }));
  expect(answer.token).toBeUndefined();
  expect(typeof answer.refused).toBe("string");
});

test("a token request from another extension gets no token", async () => {
  const { chrome } = setUp();
  signIn(chrome);
  await clickIcon(chrome, tabOf(7));
  const answer = await ask(chrome, { type: "critiqs:token", force: false }, fromTab(chrome, tabOf(7), { id: "another-extension-id" }));
  expect(answer.token).toBeUndefined();
  expect(typeof answer.refused).toBe("string");
});

test("a token request from a tab Critiqs isn't open in gets no token", async () => {
  const { chrome } = setUp([tabOf(7), tabOf(8)]);
  signIn(chrome);
  await clickIcon(chrome, tabOf(7));
  const answer = await ask(chrome, { type: "critiqs:token", force: false }, fromTab(chrome, tabOf(8)));
  expect(answer.token).toBeUndefined();
  expect(typeof answer.refused).toBe("string");
  // The tab it was opened in does get one.
  expect((await ask(chrome, { type: "critiqs:token", force: false }, fromTab(chrome, tabOf(7)))).token).toBe(accessToken("Dana", 0));
});

test("turning automatic comments off from the page needs no prompt: the worker removes the site's script and access", async () => {
  const { chrome } = setUp();
  signIn(chrome);
  chrome.granted.add(sitePattern(ORIGIN));
  chrome.registered.set(siteScriptId(ORIGIN), { id: siteScriptId(ORIGIN), matches: [sitePattern(ORIGIN)], js: ["overlay.js"] });
  chrome.storage.local.items.set(AUTO_SITES, [ORIGIN]);
  expect(await ask(chrome, { type: "critiqs:auto" }, fromTab(chrome, tabOf(7)))).toEqual({ on: true });
  expect(await ask(chrome, { type: "critiqs:auto/off" }, fromTab(chrome, tabOf(7)))).toEqual({ on: false });
  expect(chrome.registered.size).toBe(0);
  expect(chrome.granted.size).toBe(0);
  expect(chrome.calls.filter((call) => call.startsWith("permissions.request"))).toEqual([]);
  // Pages open on the site hear of it.
  await settle(10);
  expect(chrome.tabMessages).toContainEqual([7, SESSION_CHANGED]);
});

test("each start registers Critiqs again for the sites turned on, only after closing storage to content scripts", async () => {
  backend = fakeBackend();
  const chrome = fakeChrome();
  chrome.granted.add(sitePattern(ORIGIN));
  chrome.storage.local.items.set(AUTO_SITES, [ORIGIN]);
  startWorker(chrome, BACKEND);
  await settle(10);
  expect(chrome.registered.get(siteScriptId(ORIGIN))?.js).toEqual(["overlay.js"]);
  const lock = chrome.storageCalls.indexOf("local.setAccessLevel TRUSTED_CONTEXTS");
  const firstRead = chrome.storageCalls.findIndex((call) => call === "local.get");
  expect(lock).toBe(0);
  expect(firstRead).toBeGreaterThan(lock);
  // Chrome starts the worker with the browser, so those sites get their script from the first page.
  expect(chrome.runtime.onStartup.count()).toBe(1);
});

test("when Chrome refuses to close storage to content scripts, the worker answers every request with a refusal and hands out nothing", async () => {
  backend = fakeBackend();
  const chrome = fakeChrome();
  chrome.storage.local.setAccessLevel = async () => {
    throw new Error("Chrome refused");
  };
  startWorker(chrome, BACKEND);
  signIn(chrome);
  await clickIcon(chrome, tabOf(7));
  for (const message of [{ type: "critiqs:token", force: false }, { type: "critiqs:session" }, { type: "critiqs:project" }, { type: "critiqs:capture" }]) {
    const answer = await ask(chrome, message, fromTab(chrome, tabOf(7)));
    expect(Object.keys(answer)).toEqual(["refused"]);
  }
  expect(chrome.calls.filter((call) => call.startsWith("tabs.captureVisibleTab"))).toEqual([]);
});

test("when Chrome refuses to close storage to content scripts, a click adds Critiqs to no page, and says why", async () => {
  backend = fakeBackend();
  const chrome = fakeChrome();
  chrome.storage.local.setAccessLevel = async () => {
    throw new Error("Chrome refused");
  };
  startWorker(chrome, BACKEND);
  await clickIcon(chrome, tabOf(7));
  expect(injections(chrome)).toEqual([]);
  expect(chrome.calls).toContain("action.setBadgeText 7 !");
});

test("a new address on another site ends Critiqs in the tab even when Chrome reports it without a new page loading", async () => {
  const { chrome } = setUp();
  await clickIcon(chrome, tabOf(7));
  chrome.tabs.onUpdated.fire(7, { url: "https://elsewhere.example/" }, tabOf(7, "https://elsewhere.example/"));
  await settle(10);
  expect(chrome.storage.session.items.get("overlay:7")).toBeUndefined();
});

test("a page that finished loading on another site than the mark's ends the mark", async () => {
  const { chrome } = setUp();
  await clickIcon(chrome, tabOf(7));
  chrome.tabs.onUpdated.fire(7, { status: "complete" }, tabOf(7, "https://elsewhere.example/"));
  await settle(10);
  expect(chrome.storage.session.items.get("overlay:7")).toBeUndefined();
  expect(injections(chrome)).toHaveLength(1);
});

/** What the worker answers a website's message with, or undefined when it doesn't answer. */
function askFromWebsite(message: unknown, sender: { origin?: string; url?: string; tab?: Tab }) {
  const chrome = fakeChrome();
  startWorker(chrome, "https://backend.convex.cloud");
  const answers: unknown[] = [];
  chrome.runtime.onMessageExternal.fire(message, sender, (answer) => answers.push(answer));
  expect(answers.length).toBeLessThanOrEqual(1);
  return answers[0];
}
const critiqsApp = { origin: "https://critiqs.app", url: "https://critiqs.app/projects", tab: tabOf(7, "https://critiqs.app/projects") };

test("Critiqs's website learns that the extension is here and its version, and nothing else", () => {
  expect(askFromWebsite({ type: "critiqs:presence" }, critiqsApp)).toEqual({ present: true, version: "0.9.0" });
  // A local website the build lists, at its exact port.
  expect(askFromWebsite({ type: "critiqs:presence" }, { origin: "http://127.0.0.1:5173", url: "http://127.0.0.1:5173/projects" })).toEqual({ present: true, version: "0.9.0" });
});

test("a site the build doesn't list gets no answer, even one that looks like Critiqs's website", () => {
  for (const origin of ["https://evil.example", "https://www.critiqs.app", "https://app.critiqs.app", "http://critiqs.app", "https://critiqs.app:8443", "http://127.0.0.1:5174", "http://localhost:5173", "chrome-extension://abcdefghijklmnopabcdefghijklmnop", "null"]) {
    expect(askFromWebsite({ type: "critiqs:presence" }, { origin, url: `${origin}/` })).toBeUndefined();
  }
  // A sender Chrome gives no origin for.
  expect(askFromWebsite({ type: "critiqs:presence" }, { url: "https://critiqs.app/" })).toBeUndefined();
});

test("Critiqs's website gets no answer to any other message, including the page layer's own", () => {
  for (const message of [
    { type: "critiqs:presence", session: true },
    { type: "critiqs:session" },
    { type: "critiqs:open-panel", threadId: "t1" },
    { type: "critiqs:auto-pins" },
    { type: "critiqs:built-in" },
    // The page's own requests to the worker, which only Critiqs's content script may make.
    { type: "critiqs:token" },
    { type: "critiqs:capture" },
    { type: "critiqs:card" },
    { type: "critiqs:sign-out" },
    { type: "critiqs:window/open", screen: { kind: "your-ai-key" } },
    ["critiqs:presence"],
    "critiqs:presence",
    null,
    undefined,
  ]) {
    expect(askFromWebsite(message, critiqsApp)).toBeUndefined();
  }
});

test("a website's message does nothing to the tab, and the page layer's messages don't come from websites", async () => {
  const chrome = fakeChrome();
  startWorker(chrome, "https://backend.convex.cloud");
  chrome.calls.length = 0;
  chrome.runtime.onMessageExternal.fire({ type: "critiqs:built-in" }, { ...critiqsApp, frameId: 0 }, () => {});
  chrome.runtime.onMessageExternal.fire({ type: "critiqs:open-panel", threadId: "t1" }, { ...critiqsApp, frameId: 0 }, () => {});
  await settle();
  expect(chrome.calls).toEqual([]);
  expect(chrome.storage.session.items.size).toBe(0);
});

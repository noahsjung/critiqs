// Acceptance T2.7 (unit): the worker's gate for the sign-in frame, as
// tier2-design §4 names it. The content script asks `critiqs:card` for the
// frame's one-time address; the card's port is `critiqs:card:<nonce>`, the
// frame's `critiqs:frame:<nonce>`; the worker accepts the frame's port only
// from an extension frame (frameId > 0) of this extension, at /signin.html, in
// the nonce's tab, and pins its documentId at first contact; card requests
// (`critiqs:sign-in/*`) are answered only for that pinned document, never for
// the content script.
//
// Named so the default `bun test` doesn't pick it up until the frame is built
// (tier 2's first pull request): `bun test ./test/tier2-card.acceptance.ts`
// runs it, and `bun run check:tier2` reports it as T2.7. The builder renames
// it to `tier2-card.test.ts` once it passes.
import { afterEach, expect, test } from "bun:test";
import type { MessageSender, Tab } from "../src/chrome.ts";
import { startWorker } from "../src/worker.ts";
import { BACKEND, type FakeBackend, fakeBackend } from "./fake-backend.ts";
import { type FakeChrome, fakeChrome, fakeEvent, settle } from "./fake-chrome.ts";

const ORIGIN = "https://acme-proto.vercel.app";
const ID = "pfdpnmmiemejphfghkalofichdcoandg";
const EXTENSION = `chrome-extension://${ID}`;
const tabOf = (id: number, url = `${ORIGIN}/users/42`): Tab => ({ id, windowId: 1, active: true, lastAccessed: 1, url });

let backend: FakeBackend | null = null;
afterEach(() => {
  backend?.restore();
  backend = null;
});

/** A port as Chrome hands it to the worker's onConnect: the worker's side of it, recording what it does. */
interface FakePort {
  name: string;
  sender: MessageSender;
  posted: unknown[];
  disconnected: boolean;
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: ReturnType<typeof fakeEvent<(message: unknown) => void>>;
  onDisconnect: ReturnType<typeof fakeEvent<(port: FakePort) => void>>;
}

function fakePort(name: string, sender: MessageSender): FakePort {
  const port: FakePort = {
    name,
    sender,
    posted: [],
    disconnected: false,
    postMessage: (message) => void port.posted.push(JSON.parse(JSON.stringify(message))),
    disconnect: () => void (port.disconnected = true),
    onMessage: fakeEvent(),
    onDisconnect: fakeEvent(),
  };
  return port;
}

type WithPorts = FakeChrome & { runtime: FakeChrome["runtime"] & { onConnect: ReturnType<typeof fakeEvent<(port: FakePort) => void>> } };

/** A worker with the tabs Critiqs is open in (the icon clicked in each). `from` copies another fake's storage, as a restarted worker finds it. */
async function setUp(tabs: Tab[] = [tabOf(7), tabOf(8)], from?: FakeChrome) {
  backend ??= fakeBackend();
  const chrome = fakeChrome() as WithPorts;
  chrome.runtime.onConnect = fakeEvent();
  const byId = new Map(tabs.map((tab) => [tab.id!, tab]));
  chrome.behavior.tab = (tabId) => byId.get(tabId) ?? tabOf(tabId);
  chrome.behavior.tabs = () => [...byId.values()];
  if (from !== undefined) {
    for (const [key, value] of from.storage.session.items) chrome.storage.session.items.set(key, value);
    for (const [key, value] of from.storage.local.items) chrome.storage.local.items.set(key, value);
  }
  startWorker(chrome, BACKEND);
  if (from === undefined) {
    for (const tab of tabs) {
      chrome.action.onClicked.fire(tab);
      await settle(10);
    }
  }
  return chrome;
}

const page = (chrome: FakeChrome, tab: Tab): MessageSender => ({ id: chrome.runtime.id, frameId: 0, tab, url: tab.url, origin: ORIGIN, documentId: `page-${tab.id}` } as MessageSender);
const frame = (chrome: FakeChrome, tab: Tab, nonce: string, extra: Record<string, unknown> = {}): MessageSender =>
  ({ id: chrome.runtime.id, frameId: 4, tab, url: `${EXTENSION}/signin.html#${nonce}`, origin: EXTENSION, documentId: "frame-document-1", documentLifecycle: "active", ...extra }) as MessageSender;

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

/** The content script's `critiqs:card`: the frame's one-time address in this tab. */
async function card(chrome: WithPorts, tab: Tab): Promise<{ url: string; nonce: string }> {
  const answer = await ask(chrome, { type: "critiqs:card" }, page(chrome, tab));
  expect(typeof answer?.url === "string" && typeof answer?.nonce === "string" ? "an address and a nonce" : `critiqs:card answered ${JSON.stringify(answer)}`).toBe("an address and a nonce");
  return answer;
}

async function connect(chrome: WithPorts, name: string, sender: MessageSender): Promise<FakePort> {
  const port = fakePort(name, sender);
  chrome.runtime.onConnect.fire(port);
  await settle(20);
  return port;
}

/** A card with its frame paired: the card's port from the page, the frame's from its document. */
async function paired(chrome: WithPorts, tab: Tab, extra: Record<string, unknown> = {}) {
  const { url, nonce } = await card(chrome, tab);
  const cardPort = await connect(chrome, `critiqs:card:${nonce}`, page(chrome, tab));
  const framePort = await connect(chrome, `critiqs:frame:${nonce}`, frame(chrome, tab, nonce, extra));
  return { url, nonce, cardPort, framePort };
}

const refusedAnswer = (answer: unknown) => typeof answer === "object" && answer !== null && "refused" in answer;
const authCalls = () => backend!.requests.filter((request) => new URL(request.url).pathname.startsWith("/auth/panel/"));

test("T2.7 critiqs:card gives the frame's one-time address in this tab: signin.html with a fresh nonce each time", async () => {
  const chrome = await setUp();
  const first = await card(chrome, tabOf(7));
  const second = await card(chrome, tabOf(7));
  expect(first.url).toBe(`${EXTENSION}/signin.html#${first.nonce}`);
  expect(first.nonce.length).toBeGreaterThanOrEqual(16);
  expect(second.nonce).not.toBe(first.nonce);
});

test("T2.7 the frame's port is accepted from the extension's signin.html in the nonce's tab, and its requests answered", async () => {
  const chrome = await setUp();
  const { framePort, cardPort } = await paired(chrome, tabOf(7));
  expect({ frame: framePort.disconnected, card: cardPort.disconnected }).toEqual({ frame: false, card: false });
  const { nonce } = { nonce: framePort.name.split(":")[2]! };
  const answer = await ask(chrome, { type: "critiqs:sign-in/email", email: "dana@example.com" }, frame(chrome, tabOf(7), nonce));
  expect(typeof answer?.handle).toBe("string");
  expect(answer.email).toBe("dana@example.com");
});

for (const [name, change] of [
  ["a wrong path", { url: `${EXTENSION}/allow.html#NONCE` }],
  ["a top frame", { frameId: 0 }],
  ["another tab", { tab: tabOf(8) }],
  ["another extension", { id: "abcdefghijklmnopabcdefghijklmnop", origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop", url: "chrome-extension://abcdefghijklmnopabcdefghijklmnop/signin.html#NONCE" }],
  ["a web page's frame", { origin: ORIGIN, url: `${ORIGIN}/signin.html#NONCE` }],
] as const) {
  test(`T2.7 the frame's port and its card requests are refused from ${name}`, async () => {
    const chrome = await setUp();
    const { nonce } = await card(chrome, tabOf(7));
    await connect(chrome, `critiqs:card:${nonce}`, page(chrome, tabOf(7)));
    const sender = frame(chrome, tabOf(7), nonce, JSON.parse(JSON.stringify(change).replace(/NONCE/g, nonce)));
    const port = await connect(chrome, `critiqs:frame:${nonce}`, sender);
    expect(port.disconnected).toBe(true);
    const calls = authCalls().length;
    expect(refusedAnswer(await ask(chrome, { type: "critiqs:sign-in/email", email: "dana@example.com" }, sender))).toBe(true);
    expect(authCalls().length).toBe(calls);
  });
}

test("T2.7 an unknown nonce is refused, for the port and for card requests", async () => {
  const chrome = await setUp();
  await card(chrome, tabOf(7));
  const made = crypto.randomUUID();
  const port = await connect(chrome, `critiqs:frame:${made}`, frame(chrome, tabOf(7), made));
  expect(port.disconnected).toBe(true);
  expect(refusedAnswer(await ask(chrome, { type: "critiqs:sign-in/email", email: "dana@example.com" }, frame(chrome, tabOf(7), made)))).toBe(true);
});

test("T2.7 a second document for a nonce is refused, and so is a used nonce after its frame went", async () => {
  const chrome = await setUp();
  const { nonce, framePort } = await paired(chrome, tabOf(7));
  const second = await connect(chrome, `critiqs:frame:${nonce}`, frame(chrome, tabOf(7), nonce, { documentId: "frame-document-2" }));
  expect(second.disconnected).toBe(true);
  expect(refusedAnswer(await ask(chrome, { type: "critiqs:sign-in/email", email: "dana@example.com" }, frame(chrome, tabOf(7), nonce, { documentId: "frame-document-2" })))).toBe(true);
  // The frame's document goes: the card hears it, and the nonce is spent.
  framePort.onDisconnect.fire(framePort);
  await settle(20);
  const third = await connect(chrome, `critiqs:frame:${nonce}`, frame(chrome, tabOf(7), nonce, { documentId: "frame-document-3" }));
  expect(third.disconnected).toBe(true);
});

test("T2.7 the card hears frame-gone the moment the frame's port drops", async () => {
  const chrome = await setUp();
  const { cardPort, framePort } = await paired(chrome, tabOf(7));
  framePort.onDisconnect.fire(framePort);
  await settle(20);
  expect(cardPort.posted.some((message) => (message as { type?: string }).type === "frame-gone")).toBe(true);
});

test("T2.7 every critiqs:sign-in/* from the content script is refused, with no request made", async () => {
  const chrome = await setUp();
  const calls = authCalls().length;
  for (const message of [
    { type: "critiqs:sign-in/email", email: "dana@example.com" },
    { type: "critiqs:sign-in/code", handle: "h".repeat(43), code: "123456" },
    { type: "critiqs:sign-in/name", handle: "h".repeat(43), name: "Dana" },
    { type: "critiqs:sign-in/resume" },
  ]) {
    const answer = await ask(chrome, message, page(chrome, tabOf(7)));
    expect(refusedAnswer(answer) ? "refused" : `${message.type} answered ${JSON.stringify(answer)}`).toBe("refused");
  }
  expect(authCalls().length).toBe(calls);
});

test("T2.7 after a worker restart the same frame document is accepted again with its nonce", async () => {
  const chrome = await setUp();
  const { nonce } = await paired(chrome, tabOf(7));
  // Chrome stops the worker and starts it again: its memory is gone, its session storage kept.
  const restarted = await setUp([tabOf(7), tabOf(8)], chrome);
  const port = await connect(restarted, `critiqs:frame:${nonce}`, frame(restarted, tabOf(7), nonce));
  expect(port.disconnected).toBe(false);
  const answer = await ask(restarted, { type: "critiqs:sign-in/email", email: "dana@example.com" }, frame(restarted, tabOf(7), nonce));
  expect(typeof answer?.handle).toBe("string");
});

test("T2.7 sign-in/resume answers only the tab's own attempt", async () => {
  const chrome = await setUp();
  const seven = await paired(chrome, tabOf(7));
  const sent = await ask(chrome, { type: "critiqs:sign-in/email", email: "dana@example.com" }, frame(chrome, tabOf(7), seven.nonce));
  expect(typeof sent?.handle).toBe("string");
  const own = await ask(chrome, { type: "critiqs:sign-in/resume" }, frame(chrome, tabOf(7), seven.nonce));
  expect({ step: own?.step, email: own?.email, handle: own?.handle }).toEqual({ step: "code", email: "dana@example.com", handle: sent.handle });
  const eight = await paired(chrome, tabOf(8), { documentId: "frame-document-8" });
  const other = await ask(chrome, { type: "critiqs:sign-in/resume" }, frame(chrome, tabOf(8), eight.nonce, { documentId: "frame-document-8" }));
  expect(other?.step).toBe("email");
  expect(JSON.stringify(other)).not.toContain(sent.handle);
});

test("T2.7 the frame page has no message listener and never changes its own address", async () => {
  const source = await Bun.file(new URL("../src/signin.tsx", import.meta.url)).text().catch(() => null);
  expect(source === null ? "src/signin.tsx doesn't exist" : "src/signin.tsx").toBe("src/signin.tsx");
  const code = source!.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  expect(/addEventListener\(\s*["']message["']|onmessage\s*=/.test(code)).toBe(false);
  expect(/history\.|location\.(assign|replace|reload)|location\.(href|hash|search|pathname)\s*=(?!=)|location\s*=(?!=)/.test(code)).toBe(false);
});

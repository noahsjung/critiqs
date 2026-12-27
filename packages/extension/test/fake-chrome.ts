import type { ChromeApi, ChromeEvent, MessageSender, Port, RegisteredContentScript, StorageArea, StorageChange, Tab } from "../src/chrome.ts";

// A small stand-in for Chrome's extension API: storage in memory, events the
// test can fire, and every call recorded in order.

export function fakeEvent<Listener extends (...args: never[]) => unknown>() {
  const listeners = new Set<Listener>();
  const event: ChromeEvent<Listener> & { fire(...args: Parameters<Listener>): ReturnType<Listener>[]; count(): number } = {
    addListener: (listener) => void listeners.add(listener),
    removeListener: (listener) => void listeners.delete(listener),
    fire: (...args) => [...listeners].map((listener) => listener(...args) as ReturnType<Listener>),
    count: () => listeners.size,
  };
  return event;
}

function fakeStorage(name: string, onChanged: ReturnType<typeof fakeEvent<(changes: Record<string, StorageChange>, area: string) => void>>, used: string[]) {
  const items = new Map<string, unknown>();
  const copy = (value: unknown) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  const area: StorageArea & { items: Map<string, unknown> } = {
    items,
    async get(keys) {
      used.push(`${name}.get`);
      const wanted = keys === null ? [...items.keys()] : typeof keys === "string" ? [keys] : keys;
      return Object.fromEntries(wanted.filter((key) => items.has(key)).map((key) => [key, copy(items.get(key))]));
    },
    async set(values) {
      used.push(`${name}.set`);
      const changes: Record<string, StorageChange> = {};
      for (const [key, value] of Object.entries(values)) {
        changes[key] = { oldValue: items.get(key), newValue: copy(value) };
        items.set(key, copy(value));
      }
      onChanged.fire(changes, name);
    },
    async remove(keys) {
      used.push(`${name}.remove`);
      const changes: Record<string, StorageChange> = {};
      for (const key of typeof keys === "string" ? [keys] : keys) {
        if (!items.has(key)) continue;
        changes[key] = { oldValue: items.get(key) };
        items.delete(key);
      }
      if (Object.keys(changes).length > 0) onChanged.fire(changes, name);
    },
  };
  return area;
}

export interface FakeChrome extends ChromeApi {
  calls: string[];
  /** Every use of extension storage, in order: `local.get`, `session.set`, `local.setAccessLevel TRUSTED_CONTEXTS`, … */
  storageCalls: string[];
  /** Messages the worker sent to tabs: [tabId, message]. */
  tabMessages: [number, unknown][];
  tabs: ChromeApi["tabs"] & { onRemoved: ReturnType<typeof fakeEvent<(tabId: number) => void>>; onUpdated: ReturnType<typeof fakeEvent<(tabId: number, change: { status?: string; url?: string }, tab: Tab) => void>> };
  action: ChromeApi["action"] & { onClicked: ReturnType<typeof fakeEvent<(tab: Tab) => void>> };
  runtime: ChromeApi["runtime"] & {
    onMessage: ReturnType<typeof fakeEvent<(message: unknown, sender: MessageSender, respond: (answer: unknown) => void) => boolean | void>>;
    onStartup: ReturnType<typeof fakeEvent<() => void>>;
    onMessageExternal: ReturnType<typeof fakeEvent<(message: unknown, sender: MessageSender, respond: (answer: unknown) => void) => boolean | void>>;
    onConnect: ReturnType<typeof fakeEvent<(port: Port) => void>>;
  };
  storage: ChromeApi["storage"] & { local: ChromeApi["storage"]["local"] & { items: Map<string, unknown> }; session: StorageArea & { items: Map<string, unknown> } };
  /** What the fake does when asked; tests change these. */
  behavior: {
    executeScript: (tabId: number) => Promise<void>;
    permissionRequest: (origins: string[]) => boolean;
    capture: (windowId: number) => Promise<string>;
    tab: (tabId: number) => Tab;
    /** What a tab's content script answers a message with; it throws as Chrome does when no script listens. */
    tabReply: (tabId: number, message: unknown) => Promise<unknown>;
    /** Whether the icon's popup opens; Chrome refuses while the window isn't focused. */
    popupOpens: boolean;
    registerFails: boolean;
    /** The tabs `tabs.query` lists. */
    tabs: () => Tab[];
  };
  granted: Set<string>;
  registered: Map<string, RegisteredContentScript>;
}

export function fakeChrome(): FakeChrome {
  const calls: string[] = [];
  const storageCalls: string[] = [];
  const tabMessages: [number, unknown][] = [];
  const onChanged = fakeEvent<(changes: Record<string, StorageChange>, area: string) => void>();
  const granted = new Set<string>();
  const registered = new Map<string, RegisteredContentScript>();
  const behavior: FakeChrome["behavior"] = {
    executeScript: async () => {},
    permissionRequest: () => true,
    capture: async () => `data:image/png;base64,${btoa("png")}`,
    tab: (tabId) => ({ id: tabId, windowId: 1, active: true, lastAccessed: 1, url: "https://acme-proto.vercel.app/users/42" }),
    tabReply: async () => {
      throw new Error("Could not establish connection. Receiving end does not exist.");
    },
    popupOpens: true,
    registerFails: false,
    tabs: () => [behavior.tab(7)],
  };
  const chrome: FakeChrome = {
    calls,
    storageCalls,
    tabMessages,
    behavior,
    granted,
    registered,
    runtime: {
      id: "pfdpnmmiemejphfghkalofichdcoandg",
      getURL: (path) => `chrome-extension://pfdpnmmiemejphfghkalofichdcoandg/${path}`,
      // The parts of the built manifest the worker reads.
      getManifest: () => ({ version: "0.9.0", externally_connectable: { matches: ["https://critiqs.app/*", "http://127.0.0.1:5173/*"] } }),
      sendMessage: async (message) => (calls.push(`runtime.sendMessage ${JSON.stringify(message)}`), undefined),
      onMessage: fakeEvent(),
      onStartup: fakeEvent(),
      onMessageExternal: fakeEvent(),
      onConnect: fakeEvent(),
    },
    tabs: {
      get: async (tabId) => behavior.tab(tabId),
      captureVisibleTab: async (windowId, options) => (calls.push(`tabs.captureVisibleTab ${windowId} ${options.format}`), await behavior.capture(windowId)),
      query: async () => behavior.tabs(),
      sendMessage: async (tabId, message) => {
        tabMessages.push([tabId, JSON.parse(JSON.stringify(message))]);
        return await behavior.tabReply(tabId, message);
      },
      onRemoved: fakeEvent(),
      onUpdated: fakeEvent(),
    },
    action: {
      onClicked: fakeEvent(),
      setTitle: async ({ tabId, title }) => void calls.push(`action.setTitle ${tabId} ${title}`),
      setBadgeText: async ({ tabId, text }) => void calls.push(`action.setBadgeText ${tabId} ${text}`),
      setPopup: async ({ tabId, popup }) => void calls.push(`action.setPopup ${tabId} ${popup}`),
      openPopup: async (options) => {
        calls.push(`action.openPopup ${options?.windowId}`);
        if (!behavior.popupOpens) throw new Error("Cannot show popup for an inactive window.");
      },
    },

    scripting: {
      executeScript: async ({ target, files }) => {
        calls.push(`scripting.executeScript ${target.tabId} ${files.join(",")}`);
        await behavior.executeScript(target.tabId);
        return [{}];
      },
      registerContentScripts: async (scripts) => {
        calls.push(`scripting.registerContentScripts ${JSON.stringify(scripts)}`);
        if (behavior.registerFails) throw new Error("Couldn't register");
        for (const script of scripts) {
          if (registered.has(script.id)) throw new Error(`Duplicate script ID '${script.id}'`);
          registered.set(script.id, script);
        }
      },
      unregisterContentScripts: async ({ ids }) => {
        calls.push(`scripting.unregisterContentScripts ${ids.join(",")}`);
        const missing = ids.filter((id) => !registered.has(id));
        for (const id of ids) registered.delete(id);
        if (missing.length > 0) throw new Error(`Nonexistent script ID '${missing[0]}'`);
      },
      getRegisteredContentScripts: async ({ ids }) => ids.flatMap((id) => (registered.has(id) ? [registered.get(id)!] : [])),
    },
    permissions: {
      request: async ({ origins }) => {
        calls.push(`permissions.request ${origins.join(",")}`);
        const answer = behavior.permissionRequest(origins);
        if (answer) for (const origin of origins) granted.add(origin);
        return answer;
      },
      remove: async ({ origins }) => {
        calls.push(`permissions.remove ${origins.join(",")}`);
        for (const origin of origins) granted.delete(origin);
        return true;
      },
      contains: async ({ origins }) => origins.every((origin) => granted.has(origin)),
    },
    storage: {
      local: Object.assign(fakeStorage("local", onChanged, storageCalls), {
        setAccessLevel: async ({ accessLevel }: { accessLevel: string }) => void storageCalls.push(`local.setAccessLevel ${accessLevel}`),
      }),
      session: fakeStorage("session", onChanged, storageCalls),
      onChanged,
    },
  };
  return chrome;
}

/** Lets queued deliveries and storage writes finish. */
export const settle = async (rounds = 5) => {
  for (let round = 0; round < rounds; round++) await new Promise((resolve) => setTimeout(resolve, 0));
};

/** Sends one message to the worker as Chrome would, and waits for its answer. */
export async function ask(chrome: FakeChrome, message: unknown, sender: MessageSender, maxWaits = 200): Promise<any> {
  let answer: unknown;
  let answered = false;
  chrome.runtime.onMessage.fire(message, sender, (value) => {
    answer = value;
    answered = true;
  });
  for (let wait = 0; wait < maxWaits && !answered; wait++) await Bun.sleep(2);
  return answered ? answer : "no answer";
}

/** A Web Lock stand-in shared by every part of the extension: one holder at a time per instance. */
export function sharedLocks() {
  let queue: Promise<unknown> = Promise.resolve();
  return {
    request<T>(_: string, work: () => Promise<T>): Promise<T> {
      const run = queue.then(work, work);
      queue = run.catch(() => undefined);
      return run;
    },
  };
}

/** A port as Chrome hands it to the worker's onConnect: the worker's side of it, recording what the worker does. */
export interface FakePort extends Port {
  sender: MessageSender;
  posted: unknown[];
  disconnected: boolean;
  onMessage: ReturnType<typeof fakeEvent<(message: unknown, port: Port) => void>>;
  onDisconnect: ReturnType<typeof fakeEvent<(port: Port) => void>>;
}

export function fakePort(name: string, sender: MessageSender): FakePort {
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

/**
 * Critiqs's sign-in frame in a tab, as the worker pins it: the tab's page asks for a card, and the frame's document
 * connects its port. Answers the frame's sender, for its sign-in requests (a sender the worker refuses when the tab
 * got no card).
 */
export async function signInFrame(chrome: FakeChrome, tab: Tab, documentId = `sign-in-frame-${tab.id}`): Promise<MessageSender> {
  let answer: { nonce?: string } | null = null;
  chrome.runtime.onMessage.fire({ type: "critiqs:card" }, { id: chrome.runtime.id, frameId: 0, tab, url: tab.url }, (value) => void (answer = value as { nonce?: string }));
  for (let wait = 0; wait < 200 && answer === null; wait++) await Bun.sleep(2);
  const nonce = (answer as { nonce?: string } | null)?.nonce ?? "no-card-for-this-tab";
  const extension = `chrome-extension://${chrome.runtime.id}`;
  const sender: MessageSender = { id: chrome.runtime.id, frameId: 1, tab, url: `${extension}/signin.html#${nonce}`, origin: extension, documentId, documentLifecycle: "active" };
  chrome.runtime.onConnect.fire(fakePort(`critiqs:frame:${nonce}`, sender));
  await settle(20);
  return sender;
}

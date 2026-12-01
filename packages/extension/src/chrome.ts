// The parts of Chrome's extension API that Critiqs uses, typed narrowly so
// tests can stand in for them with a small fake.

export interface ChromeEvent<Listener> {
  addListener(listener: Listener): void;
  removeListener(listener: Listener): void;
}

export interface Tab {
  id?: number;
  windowId: number;
  /** Its place in its window's tab strip. */
  index?: number;
  url?: string;
  active: boolean;
  /** When the tab was last made active, in milliseconds. */
  lastAccessed?: number;
}

export interface MessageSender {
  tab?: Tab;
  /** Set for messages from a tab's frames: 0 for its top page, more for a frame inside it, such as Critiqs's sign-in frame. */
  frameId?: number;
  id?: string;
  /** The sending document's address, as Chrome knows it. */
  url?: string;
  /** The sending document's origin, as Chrome knows it. */
  origin?: string;
  /** Chrome's ID for the sending document: a new one for every document a frame loads. */
  documentId?: string;
  documentLifecycle?: string;
}

/** A long-lived connection between two parts of the extension; Chrome drops it when either side's document goes. */
export interface Port {
  name: string;
  sender?: MessageSender;
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: ChromeEvent<(message: unknown, port: Port) => void>;
  onDisconnect: ChromeEvent<(port: Port) => void>;
}

export interface StorageArea {
  get(keys: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

/** Who may use a storage area: `TRUSTED_CONTEXTS` is the extension's own pages and worker, never content scripts. */
export type StorageAccessLevel = "TRUSTED_CONTEXTS" | "TRUSTED_AND_UNTRUSTED_CONTEXTS";

export interface StorageChange {
  oldValue?: unknown;
  newValue?: unknown;
}

export interface RegisteredContentScript {
  id: string;
  matches?: string[];
  js?: string[];
  runAt?: "document_start" | "document_end" | "document_idle";
  persistAcrossSessions?: boolean;
  allFrames?: boolean;
}

/** A browser window, as Chrome describes it. */
export interface BrowserWindow {
  id?: number;
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  focused?: boolean;
}

export interface ChromeApi {
  runtime: {
    id: string;
    getURL(path: string): string;
    getManifest(): { version: string; externally_connectable?: { matches?: string[] } };
    sendMessage(message: unknown): Promise<unknown>;
    /** Messages from web pages, which Chrome passes on only from the sites the manifest's `externally_connectable` lists. */
    onMessageExternal: ChromeEvent<(message: unknown, sender: MessageSender, respond: (answer: unknown) => void) => boolean | void>;
    /** Opens a port to the worker; Chrome starts the worker for it when it is stopped. */
    connect?(info: { name: string }): Port;
    onConnect?: ChromeEvent<(port: Port) => void>;
    onMessage: ChromeEvent<(message: unknown, sender: MessageSender, respond: (answer: unknown) => void) => boolean | void>;
    /** The browser started with this profile: listening makes Chrome start the worker then. */
    onStartup?: ChromeEvent<() => void>;
  };
  tabs: {
    get(tabId: number): Promise<Tab>;
    captureVisibleTab(windowId: number, options: { format: "png" | "jpeg" }): Promise<string>;
    query(filter: Record<string, never>): Promise<Tab[]>;
    /** A message to the content scripts in a tab's pages, or only in one frame's. */
    sendMessage(tabId: number, message: unknown, options?: { frameId?: number }): Promise<unknown>;
    onRemoved: ChromeEvent<(tabId: number) => void>;
    onUpdated: ChromeEvent<(tabId: number, change: { status?: string; url?: string }, tab: Tab) => void>;
  };
  action: {
    onClicked: ChromeEvent<(tab: Tab) => void>;
    setTitle(details: { tabId?: number; title: string }): Promise<void>;
    setBadgeText(details: { tabId?: number; text: string }): Promise<void>;
    /** The page the icon opens for a tab instead of running `onClicked`; "" for none. */
    setPopup(details: { tabId?: number; popup: string }): Promise<void>;
    /** Opens the icon's popup; refused while its window isn't focused. */
    openPopup(options?: { windowId?: number }): Promise<void>;
  };
  scripting: {
    executeScript(injection: { target: { tabId: number; frameIds?: number[] }; files: string[] }): Promise<{ result?: unknown }[]>;
    registerContentScripts(scripts: RegisteredContentScript[]): Promise<void>;
    unregisterContentScripts(filter: { ids: string[] }): Promise<void>;
    getRegisteredContentScripts(filter: { ids: string[] }): Promise<RegisteredContentScript[]>;
  };
  permissions: {
    request(permissions: { origins: string[] }): Promise<boolean>;
    remove(permissions: { origins: string[] }): Promise<boolean>;
    contains(permissions: { origins: string[] }): Promise<boolean>;
  };
  /** Windows: the Critiqs window, a popup of the extension's own. Needs no permission. */
  windows?: {
    create(options: { type: "popup"; url: string; width?: number; height?: number; left?: number; top?: number; focused?: boolean }): Promise<BrowserWindow>;
    get(windowId: number): Promise<BrowserWindow>;
    update(windowId: number, change: { focused?: boolean }): Promise<BrowserWindow>;
    remove(windowId: number): Promise<void>;
    onRemoved: ChromeEvent<(windowId: number) => void>;
  };
  storage: {
    local: StorageArea & { setAccessLevel(access: { accessLevel: StorageAccessLevel }): Promise<void> };
    session: StorageArea;
    onChanged: ChromeEvent<(changes: Record<string, StorageChange>, areaName: string) => void>;
  };
}

/** The browser's extension API, where this code runs as part of the extension. */
export function chromeApi(): ChromeApi {
  return (globalThis as unknown as { chrome: ChromeApi }).chrome;
}

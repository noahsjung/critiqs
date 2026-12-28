import { panelSignIn } from "@critiqs/core";
import { type Deployment, resolveDeployment } from "../../react/src/deployment.ts";
import { backendProblem } from "./backend.ts";
import type { ChromeApi, MessageSender, StorageChange, Tab } from "./chrome.ts";
import { parseCardRequest } from "./card-protocol.ts";
import { pageOrigin } from "./lookup.ts";
import { WINDOW_SESSION_CHANGED } from "./secrets-window.ts";
import { parseWindowRequest } from "./window-protocol.ts";
import { BACKEND_URL, isBuiltIn, isPresenceQuestion } from "./config.ts";
import { PRESENT, parseOverlayRequest, SESSION_CHANGED, TOGGLE } from "./overlay-protocol.ts";
import { type Connection, hiddenKey, openKey, overlayRouter, type Trace, tabOrigin } from "./overlay-router.ts";
import { noting, type ServiceUnreachable, serviceFetch, serviceGate } from "./sign-in-state.ts";
import { ExtensionSession } from "./session.ts";
import { enableSite, OVERLAY_SCRIPT, restoreSites, SITES_CHANGED } from "./site-access.ts";

/**
 * The extension's background worker. Clicking the Critiqs icon adds Critiqs
 * to the page, drawn by a content script (`overlay.js`); clicking it again
 * hides or shows it. Chrome grants the page to the extension for that click
 * (`activeTab`), and keeps the grant until the tab leaves the site, so after
 * a reload the worker adds Critiqs again by itself. On a page Chrome won't
 * let extensions use, the icon's popup says so.
 *
 * It is the only part of the extension that holds the sign-in: extension
 * storage, which holds the refresh token, is closed to content scripts at
 * every start, before anything else, and the worker answers their requests
 * (`overlay-protocol.ts`) without ever handing them a refresh token or a
 * sign-in attempt key. Signing in happens in Critiqs's sign-in page, framed
 * in Critiqs's card on the reviewed page (`card-protocol.ts`): the worker
 * pairs that frame with the card over two ports and answers its sign-in
 * requests only from the frame document it pinned. It also answers Critiqs's
 * website asking whether the extension is here.
 */
export function startWorker(chrome: ChromeApi, backendUrl: string = BACKEND_URL, options: { now?: () => number; trace?: Trace; ready?: Promise<unknown> } = {}) {
  // First of all: content scripts lose access to extension storage. Chrome keeps this setting on
  // disk, across restarts of the browser too; every start asks again all the same, so nothing
  // depends on a setting made by an earlier version or lost with the profile's files.
  let storageClosed = true;
  const locked: Promise<void> = chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" }).catch((error) => {
    storageClosed = false;
    console.warn("Critiqs: extension storage couldn't be closed to pages", error);
  });
  // Then the sites whose comments show automatically get Critiqs's script back for this browser session: their
  // registrations end with each session, so no Critiqs script runs in a new one before storage is closed.
  void locked.then(async () => {
    if (!storageClosed) return;
    const restored = await restoreSites(chrome);
    if (restored.size === 0) return;
    // A startup page can load before Chrome registers its script. Registration only covers future loads.
    for (const tab of await chrome.tabs.query({})) {
      const site = pageOrigin(tab.url);
      if (tab.id !== undefined && site !== null && restored.has(site)) await comeBack(tab.id, tab, site);
    }
  }).catch(() => undefined);
  // Listening for the browser's start makes Chrome start the worker with it, so those sites work from the first page.
  chrome.runtime.onStartup?.addListener(() => undefined);

  // One change at a time, in the order they happened. Nothing touches storage before it is closed to content scripts.
  let writes: Promise<void> = locked;
  const queue = <T,>(work: () => Promise<T>): Promise<T> => {
    const done = writes.then(work);
    writes = done.then(
      () => undefined,
      () => undefined,
    );
    return done;
  };

  /**
   * Adds Critiqs to the page. The tab is marked as one Critiqs is open in, for
   * the site of its page, before the script starts, so the script's first
   * request finds the mark; a refusal takes the mark back. Resolves to null,
   * or to Chrome's reason for refusing: a page Chrome protects, or the click's
   * access has ended.
   */
  const addOverlay = async (tabId: number): Promise<string | null> => {
    const mark = openKey(tabId);
    // Critiqs goes on no page while content scripts could still read extension storage.
    await locked;
    if (!storageClosed) return UNLOCKED;
    try {
      // Chrome hides the address of a page it won't give the extension; Chrome's own refusal below says why.
      const origin = tabOrigin((await chrome.tabs.get(tabId).catch(() => undefined))?.url);
      await queue(async () => {
        if (origin !== null) await chrome.storage.session.set({ [mark]: { origin } });
        await chrome.storage.session.remove(hiddenKey(tabId));
      });
      await chrome.scripting.executeScript({ target: { tabId }, files: [OVERLAY_SCRIPT] });
      return null;
    } catch (error) {
      await queue(() => chrome.storage.session.remove(mark)).catch(() => undefined);
      return error instanceof Error ? error.message : String(error);
    }
  };

  /** Says why Critiqs can't open on this page: the badge and title first, then the icon's own popup, which Chrome may refuse. */
  const explain = async (tab: Tab & { id: number }, reason: string) => {
    console.info(`Critiqs can't open on this page: ${reason}`);
    await chrome.action.setBadgeText({ tabId: tab.id, text: "!" }).catch(() => undefined);
    await chrome.action.setTitle({ tabId: tab.id, title: "Critiqs can't open here. Chrome doesn't let extensions use pages like this one." }).catch(() => undefined);
    try {
      await chrome.action.setPopup({ tabId: tab.id, popup: "notice.html" });
      await chrome.action.openPopup({ windowId: tab.windowId });
    } catch {
      // Chrome refuses while the window isn't focused; the badge and title say it instead.
    } finally {
      // So the next click runs this handler again.
      await chrome.action.setPopup({ tabId: tab.id, popup: "" }).catch(() => undefined);
    }
  };

  chrome.action.onClicked.addListener((tab: Tab) => {
    if (tab.id === undefined) return;
    const clicked = { ...tab, id: tab.id };
    void (async () => {
      // Critiqs already on the page hides or shows; otherwise it is added.
      const answer = await chrome.tabs.sendMessage(clicked.id, TOGGLE, { frameId: 0 }).catch(() => null);
      if ((answer as { toggled?: unknown } | null)?.toggled === true) return;
      // A page with Critiqs installed sets its own badge (✓) as the script starts, so a successful add leaves the badge alone.
      const refused = await addOverlay(clicked.id);
      if (refused === UNLOCKED) {
        await chrome.action.setBadgeText({ tabId: clicked.id, text: "!" }).catch(() => undefined);
        await chrome.action.setTitle({ tabId: clicked.id, title: `Critiqs can't open: ${UNLOCKED}` }).catch(() => undefined);
      } else if (refused !== null) await explain(clicked, refused);
    })();
  });

  // A rate limit's wait, which every request of this worker's to the service keeps.
  const gate = serviceGate(options.now ?? Date.now);
  // One session for this run of the worker, kept up to date with storage, so renewals asked for at
  // once share one request and every part of the extension sees the same reviewer.
  let connection: Promise<Connection> | null = null;
  const signedIn = (): Promise<Connection> =>
    (connection ??= (async () => {
      await locked;
      // A test build's moved clock, read back after a restart, before anything reads the session by it.
      await options.ready;
      // Its settings, and later the project lookups, through one fetch that turns every fault on the way into
      // "can't reach the service"; the sign-in service's own requests note a rate limit's wait.
      let fault: ServiceUnreachable | null = null;
      const reach = serviceFetch(undefined, (seen) => (fault = seen), gate);
      const notes = { retryAfterMs: null as number | null };
      // The settings reader words every failure its own way; the fault it met is what the worker knows.
      const resolved: Deployment = await resolveDeployment(backendUrl, reach).catch((error: unknown) => {
        throw fault ?? error;
      });
      // A backend the extension can't use gets no calls from here either.
      const problem = backendProblem(resolved);
      if (problem !== null) throw new Error(problem);
      const { backendUrl: url, signInUrl } = resolved;
      const client = panelSignIn(signInUrl, { fetch: noting(notes, gate) });
      const session = new ExtensionSession(signInUrl, client, chrome.storage.local, chrome.storage.onChanged, undefined, undefined, options.now);
      await session.ready;
      return { url, signInUrl, client, session, fetch: reach, notes };
    })().catch((error) => {
      connection = null;
      throw error;
    }));
  const router = overlayRouter(chrome, signedIn, options);

  // Tabs hear when the reviewer signs in or out or changes name, and when a site's automatic comments are turned
  // on or off, so what they show follows. A renewal alone changes nothing they show, so it isn't told.
  chrome.storage.onChanged.addListener((changes: Record<string, StorageChange>, area: string) => {
    if (area !== "local" || !Object.entries(changes).some(([key, change]) => tellsTabs(key, change))) return;
    // The Critiqs window too, which works only for the reviewer it opened with.
    void chrome.runtime.sendMessage(WINDOW_SESSION_CHANGED).catch(() => undefined);
    void chrome.tabs.query({}).then(
      (tabs) => {
        options.trace?.({ type: "session-changed", tabs: tabs.map((tab) => tab.id) });
        tabs.forEach((tab) => tab.id !== undefined && void chrome.tabs.sendMessage(tab.id, SESSION_CHANGED, { frameId: 0 }).catch(() => undefined));
      },
      () => undefined,
    );
  });

  // The Critiqs window closed: the tab that asked for it hears so.
  chrome.windows?.onRemoved.addListener((windowId) => void router.window.removed(windowId));

  // The sign-in card's and its frame's ports; the router's keeper checks each before accepting it.
  chrome.runtime.onConnect?.addListener((port) => {
    if (!router.cards.connect(port)) port.disconnect();
  });

  chrome.runtime.onMessage.addListener((message: unknown, sender: MessageSender, respond: (answer: unknown) => void) => {
    const request = parseOverlayRequest(message) ?? parseCardRequest(message) ?? parseWindowRequest(message);
    if (request !== null) {
      locked.then(() => (storageClosed ? router.handle(request, sender) : { refused: "Critiqs couldn't keep its sign-in from pages in this browser." })).then(respond, () => respond({ failed: "Critiqs couldn't answer. Try again." }));
      return true;
    }
    const tabId = sender.tab?.id;
    // Only the content script in a tab's own page, from this extension.
    if (!isBuiltIn(message) || tabId === undefined || sender.frameId !== 0 || sender.id !== chrome.runtime.id) return;
    void chrome.action.setTitle({ tabId, title: "Critiqs: Built in. This site has Critiqs installed." });
    void chrome.action.setBadgeText({ tabId, text: "✓" });
  });

  // Critiqs's website asks whether this browser has the extension, so it offers the extension only to people
  // without it. Chrome passes on messages only from the websites the manifest lists (`externally_connectable`);
  // the worker checks the sender's origin against that same list and answers one question with the extension's
  // version. Nothing else: not whether anyone is signed in, who, or which sites.
  const manifest = chrome.runtime.getManifest();
  const websites = new Set((manifest.externally_connectable?.matches ?? []).flatMap((pattern) => (pattern.endsWith("/*") ? [pattern.slice(0, -2)] : [])));
  chrome.runtime.onMessageExternal.addListener((message: unknown, sender: MessageSender, respond: (answer: unknown) => void) => {
    if (sender.origin === undefined || !websites.has(sender.origin) || !isPresenceQuestion(message)) return;
    respond({ present: true, version: manifest.version });
  });

  const forget = (tabId: number) => queue(async () => chrome.storage.session.remove([...router.forgetKeys(tabId), ...(await router.attemptKeys(tabId))]));
  chrome.tabs.onRemoved.addListener((tabId) => void forget(tabId));

  /**
   * A new page in a tab Critiqs was open in. On the same site, Chrome keeps the click's grant, so Critiqs comes back
   * by itself once the page has loaded, unless the person had hidden it. On another site the grant ends, and so
   * does the mark: coming back to the first site needs a click again.
   */
  /** Forgets that Critiqs was open in a tab whose page is no longer on the site it was opened on. */
  const forgetIfMoved = (tabId: number, url: string | undefined) =>
    queue(async () => {
      const key = openKey(tabId);
      const mark = (await chrome.storage.session.get(key))[key] as { origin?: unknown } | undefined;
      if (mark !== undefined && mark.origin !== tabOrigin(url)) await chrome.storage.session.remove([...router.forgetKeys(tabId), ...(await router.attemptKeys(tabId))]);
    });
  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (change.status === "loading") void chrome.action.setBadgeText({ tabId, text: "" }).catch(() => undefined);
    // Any new address, with or without a new page, so a mark never outlives its site.
    if (change.status === "loading" || change.url !== undefined) void forgetIfMoved(tabId, change.url ?? tab.url);
    if (change.status === "complete") void comeBack(tabId, tab);
  });

  const comeBack = async (tabId: number, tab: Tab, restoredSite?: string) => {
    const { mark, hidden } = await queue(async () => {
      const [open, hide] = [openKey(tabId), hiddenKey(tabId)];
      const items = await chrome.storage.session.get([open, hide]);
      return { mark: items[open] as { origin?: unknown } | undefined, hidden: items[hide] === true };
    });
    if (mark !== undefined && mark.origin !== tabOrigin(tab.url)) return void forgetIfMoved(tabId, tab.url);
    if ((mark === undefined && restoredSite === undefined) || hidden || !storageClosed) return;
    // Already there, such as after a change of address within the page, or on a site whose comments show automatically.
    const present = await chrome.tabs.sendMessage(tabId, PRESENT, { frameId: 0 }).catch(() => null);
    if ((present as { present?: unknown } | null)?.present === true) return;
    if (restoredSite !== undefined && pageOrigin((await chrome.tabs.get(tabId).catch(() => undefined))?.url) !== restoredSite) return;
    await chrome.scripting.executeScript({ target: { tabId }, files: [OVERLAY_SCRIPT] }).catch(() => queue(() => chrome.storage.session.remove(openKey(tabId))));
  };

  return { addOverlay };
}

/** Why Critiqs isn't added when Chrome refused to close extension storage to content scripts. */
const UNLOCKED = "Chrome didn't let Critiqs keep its sign-in from pages in this browser.";

/**
 * Whether a change to extension storage changes what tabs show: another session (a sign-in, even the same
 * reviewer's again, or a sign-out), a new name, a sign-out mark, or a site's automatic comments. A renewal keeps the
 * session (the same end) and the name, so it isn't told.
 */
export function tellsTabs(key: string, change: StorageChange): boolean {
  if (key === SITES_CHANGED || key.startsWith("signed-out:")) return true;
  if (!key.startsWith("session:")) return false;
  const session = (value: unknown) => {
    const held = value as { reviewer?: unknown; sessionEndsAt?: unknown } | undefined;
    return JSON.stringify([held?.reviewer ?? null, held?.sessionEndsAt ?? null]);
  };
  return session(change.oldValue) !== session(change.newValue);
}

/** Set by the build: true only in test builds (`CRITIQS_TEST=1`), so real builds leave the hook out entirely. */
declare const CRITIQS_TEST_HOOKS: boolean;

const chrome = (globalThis as unknown as { chrome?: ChromeApi }).chrome;
if (chrome?.runtime?.id !== undefined) {
  if (CRITIQS_TEST_HOOKS) {
    // Automated runs that can't answer Chrome's prompts, or wait for a sign-in to expire, use test builds: they can
    // turn a granted site on directly, and move the worker's clock past the session's end, as time passing does.
    const clock = { ahead: 0, restored: false };
    // Kept in session storage too, so a worker Chrome stopped and started again keeps the moved clock.
    const CLOCK_KEY = "test:clock-ahead";
    // What the worker told tabs about the sign-in, and each start of the worker, kept across restarts so a run can
    // explain a sign-in card that didn't come.
    const TRACE_KEY = "test:trace";
    const traceLog: Record<string, unknown>[] = [];
    let traceWrites = Promise.resolve();
    const trace: Trace = (event) => {
      const entry = { at: Date.now(), workerNow: Date.now() + clock.ahead, clockRestored: clock.restored, ...event };
      traceLog.push(entry);
      traceWrites = traceWrites.then(async () => {
        const kept = ((await chrome.storage.session.get(TRACE_KEY))[TRACE_KEY] as unknown[] | undefined) ?? [];
        await chrome.storage.session.set({ [TRACE_KEY]: [...kept, entry].slice(-300) });
      }).catch(() => undefined);
    };
    trace({ type: "worker-start" });
    const restored = chrome.storage.session.get(CLOCK_KEY).then((items) => {
      if (typeof items[CLOCK_KEY] === "number") clock.ahead = items[CLOCK_KEY];
      clock.restored = true;
      trace({ type: "clock-restored", ahead: clock.ahead });
    }, () => undefined);
    const worker = startWorker(chrome, BACKEND_URL, { now: () => Date.now() + clock.ahead, trace, ready: restored });
    const sessionKey = (key: string) => key.startsWith("session:");
    // A new sign-in brings the clock back to now.
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      for (const [key, change] of Object.entries(changes)) {
        const ends = (value: unknown) => (value as { sessionEndsAt?: unknown } | undefined)?.sessionEndsAt;
        if (sessionKey(key) && change.newValue !== undefined && ends(change.newValue) !== ends(change.oldValue)) {
          clock.ahead = 0;
          void chrome.storage.session.remove(CLOCK_KEY);
        }
      }
    });
    const session = {
      /**
       * The stored session reaches its end: the worker's clock moves just past it, or to `inMs` before it. Nothing in
       * local storage changes. Tabs are told the clock moved, which they can't see: they ask the worker for the
       * session's end again, as they learn it when Critiqs opens, and their own timers take it from there.
       */
      async expire({ inMs = 0 }: { inMs?: number } = {}) {
        const stored = Object.entries(await chrome.storage.local.get(null)).find(([key]) => sessionKey(key))?.[1] as { sessionEndsAt?: number } | undefined;
        if (typeof stored?.sessionEndsAt !== "number") throw new Error("Nobody is signed in.");
        clock.ahead = stored.sessionEndsAt - Date.now() + 1 - inMs;
        await chrome.storage.session.set({ [CLOCK_KEY]: clock.ahead });
        trace({ type: "expired", ahead: clock.ahead, sessionEndsAt: stored.sessionEndsAt, inMs });
        const tabs = await chrome.tabs.query({});
        for (const tab of tabs) if (tab.id !== undefined) void chrome.tabs.sendMessage(tab.id, SESSION_CHANGED, { frameId: 0 }).catch(() => undefined);
      },
      /** The worker's clock: how far it was moved, whether a restarted worker has read that back yet, and its time now. */
      clock: () => ({ ahead: clock.ahead, restored: clock.restored, workerNow: Date.now() + clock.ahead, now: Date.now() }),
    };
    /** Everything traced since the browser session began, across restarts of the worker. */
    const traced = async () => {
      await traceWrites;
      return ((await chrome.storage.session.get(TRACE_KEY))[TRACE_KEY] as unknown[] | undefined) ?? traceLog;
    };
    Object.assign(globalThis, { critiqsTest: { ...worker, enableSite: (origin: string) => enableSite(chrome, origin), session, trace: traced } });
  } else startWorker(chrome);
}

import { decodeBase64UrlText, encodeBase64Url, type PanelSignIn, PanelSignInError, type ProjectInfo } from "@critiqs/core";
import { backendMessage, convexProjects } from "./backend.ts";
import { captureTab } from "./capture.ts";
import type { CardAnswers, CardRequest, ResumedStep } from "./card-protocol.ts";
import type { ChromeApi, MessageSender, Tab } from "./chrome.ts";
import { Choices, findProject, pageOrigin, type ProjectChoice, StartKeys, addToProject, startReviewing } from "./lookup.ts";
import type { OverlayAnswers, OverlayFailure, OverlayRefusal, OverlayRequest, ProjectView, SignInFailure, SignInHandle } from "./overlay-protocol.ts";
import type { ExtensionSession, Locks } from "./session.ts";
import { type HeldWindow, type SecretsWindow, secretsWindow } from "./secrets-window.ts";
import { type SignInCards, signInCards } from "./sign-in-cards.ts";
import { showsAutomatically, stopShowingAutomatically } from "./site-access.ts";
import { decide, SignInKnown, type SignInState } from "./sign-in-state.ts";
import { WINDOW_SIGNED_OUT, type WindowAnswers, type WindowRequest } from "./window-protocol.ts";

/**
 * The worker's answers to Critiqs drawn on a page, to its sign-in frame, and
 * to the Critiqs window. Every request passes the same gate first: who is
 * asking (`callerOf`), and whether that caller may ask it (`ALLOWED`). The
 * content script in a tab's top page asks everything but sign-in and the
 * window's own questions; Critiqs's sign-in frame, the document the worker
 * pinned for that tab's card, asks only sign-in; the Critiqs window, in the
 * window the worker opened, asks for its screen, a token, and sign-in while
 * it shows the sign-in. A tab's requests need it to be one the worker opened
 * Critiqs in (for the site it was opened on) or on a site the person allowed,
 * and the page's address always comes from Chrome's `sender.tab`. Sign-in attempts stay here: the frame holds an
 * opaque handle, good for its own tab only, for as long as the service keeps
 * the attempt.
 */

/** What the router needs from the worker: the signed-in session, made once per worker start. */
export interface Connection {
  url: string;
  signInUrl: string;
  client: PanelSignIn;
  session: ExtensionSession;
  /** The worker's requests to the service, which turn a fault on the way into ServiceUnreachable. */
  fetch?: typeof fetch;
  /** How long the sign-in service last asked to wait, after a rate limit. */
  notes?: { retryAfterMs: number | null };
}

type Api = Pick<ChromeApi, "runtime" | "storage" | "tabs" | "permissions" | "scripting" | "windows">;

/** Any request the worker answers through this router. */
export type AnyRequest = OverlayRequest | CardRequest | WindowRequest;

/** Who sent a request, once Chrome's record of the sender passes the checks for one. */
export type Caller =
  /** The content script in a tab's top page. */
  | { kind: "page"; tab: Tab; tabId: number }
  /** Critiqs's sign-in page, framed in a tab's card, from the document pinned for that card. */
  | { kind: "card"; tab: Tab; tabId: number; documentId: string }
  /** The Critiqs window's page, in the window the worker opened. */
  | { kind: "window"; held: HeldWindow };

/** Which callers may ask each request. Sign-in is the frame's alone: the reviewed page can't see what is typed there. */
const ALLOWED: { readonly [T in AnyRequest["type"]]: readonly Caller["kind"][] } = {
  "critiqs:session": ["page"],
  "critiqs:token": ["page", "window"],
  "critiqs:window/open": ["page"],
  "critiqs:window/screen": ["window"],
  "critiqs:window/done": ["window"],
  "critiqs:card": ["page"],
  "critiqs:sign-out": ["page"],
  "critiqs:set-name": ["page"],
  "critiqs:project": ["page"],
  "critiqs:project/choose": ["page"],
  "critiqs:project/start": ["page"],
  "critiqs:project/manageable": ["page"],
  "critiqs:project/add": ["page"],
  "critiqs:capture": ["page"],
  "critiqs:auto": ["page"],
  "critiqs:auto/off": ["page"],
  "critiqs:hidden": ["page"],
  "critiqs:open": ["page"],
  // The window signs in too, while it shows the sign-in (when something covered the card).
  "critiqs:sign-in/email": ["card", "window"],
  "critiqs:sign-in/code": ["card", "window"],
  "critiqs:sign-in/name": ["card", "window"],
  "critiqs:sign-in/resume": ["card", "window"],
};

const isCardRequest = (request: AnyRequest): request is CardRequest => request.type.startsWith("critiqs:sign-in/");
const isWindowRequest = (request: AnyRequest): request is WindowRequest => request.type === "critiqs:window/screen" || request.type === "critiqs:window/done";

/** The service keeps a sign-in attempt this long (the backend's `ATTEMPT_MINUTES`). */
const ATTEMPT_MS = 30 * 60_000;

/** The worker's mark on a tab it opened Critiqs in: the origin of the page it was opened on. */
export const openKey = (tabId: number) => `overlay:${tabId}`;
/** Whether the person hid Critiqs in this tab (the icon clicked again, or Ctrl or Cmd + \\), so it stays hidden after a reload. */
export const hiddenKey = (tabId: number) => `hidden:${tabId}`;
/** The project the worker last showed in a tab: the only one whose key the tab may open the Critiqs window for. */
export const shownKey = (tabId: number) => `shown:${tabId}`;
const handleKey = (handle: string) => `sign-in:${handle}`;

/** A sign-in attempt kept in the worker's session storage, which content scripts can't read. */
interface HeldAttempt {
  attempt: string;
  tabId: number;
  /** The site of the tab's page when the sign-in started: another page in the tab can't finish it. */
  origin: string | null;
  email: string;
  createdAt: number;
  step: "code" | "name";
}

/** The origin Chrome reports for a tab's page, opaque ones included, for comparing the page with the one Critiqs was opened on. */
export function tabOrigin(url: string | undefined): string | null {
  if (url === undefined) return null;
  try {
    const parsed = new URL(url);
    if (parsed.origin !== "null") return parsed.origin;
    // Pages with no origin of their own, such as every file:// page, all say "null": told apart by their whole address.
    parsed.hash = "";
    return `opaque:${parsed.href}`;
  } catch {
    return null;
  }
}

type ProjectContext =
  | { ready: false; view: Extract<ProjectView, { kind: "unsupported" }> | { signIn: SignInState } }
  | { ready: true; origin: string; reviewerId: string; connection: Connection; projects: ReturnType<typeof convexProjects>; choices: Choices };

const refused = (reason: string): OverlayRefusal => ({ refused: reason });

/** Told what the worker answered a tab about the sign-in; test builds keep it to explain a failure. */
export type Trace = (event: Record<string, unknown>) => void;

/** What an answer about the sign-in said, without the token itself: the sign-in state, and whether a token came and when it expires. */
function traced(answer: unknown): Record<string, unknown> {
  const value = (answer ?? {}) as { signIn?: { state?: string; reviewer?: { id?: string } }; token?: unknown; refused?: unknown; failed?: unknown };
  if (typeof value.refused === "string" || typeof value.failed === "string") return { problem: value.refused ?? value.failed };
  const signIn = value.signIn === undefined ? null : { state: value.signIn.state, reviewer: value.signIn.reviewer?.id ?? null };
  if (!("token" in value)) return { signIn };
  if (typeof value.token !== "string") return { signIn, token: null };
  try {
    const json = decodeBase64UrlText(value.token.split(".")[1] ?? "");
    if (json === null) return { signIn, token: true };
    const claims = JSON.parse(json) as { exp?: number };
    return { signIn, token: true, expiresAt: (claims.exp ?? 0) * 1000 };
  } catch {
    return { signIn, token: true };
  }
}

export function overlayRouter(
  chrome: Api,
  connect: () => Promise<Connection>,
  options: { now?: () => number; locks?: Locks | null; cards?: SignInCards; window?: SecretsWindow; trace?: Trace } = {},
) {
  const now = options.now ?? Date.now;
  const trace = options.trace ?? null;
  const cards = options.cards ?? signInCards(chrome, { now });
  const keeper = options.window ?? secretsWindow(chrome);
  const locks = options.locks === undefined ? ((globalThis.navigator as { locks?: Locks } | undefined)?.locks ?? null) : options.locks;

  /** Whether Critiqs is open in this tab: the worker opened it there for this page's site, or the person allowed the site. */
  const critiqsOpen = async (tab: Tab, tabId: number): Promise<boolean> => {
    const key = openKey(tabId);
    const mark = (await chrome.storage.session.get(key))[key] as { origin?: unknown } | undefined;
    const origin = tabOrigin(tab.url);
    if (origin !== null && mark?.origin === origin) return true;
    const site = pageOrigin(tab.url);
    return site !== null && (await showsAutomatically(chrome, site));
  };

  const readAttempt = async (handle: SignInHandle, tab: Tab, tabId: number): Promise<HeldAttempt | null> => {
    const key = handleKey(handle);
    const held = (await chrome.storage.session.get(key))[key] as HeldAttempt | undefined;
    if (held === undefined) return null;
    if (now() - held.createdAt > ATTEMPT_MS) {
      await chrome.storage.session.remove(key);
      return null;
    }
    // A handle is its tab's own: another tab, even one Critiqs is open in, can't finish that sign-in.
    return held.tabId === tabId && held.origin === tabOrigin(tab.url) ? held : null;
  };

  const signInFailure = async (error: unknown, handle: SignInHandle | null): Promise<SignInFailure & { signIn?: SignInState }> => {
    if (!(error instanceof PanelSignInError)) throw error;
    // Unreachable or failing: the worker can't tell, and the frame says so; other refusals are the attempt's own.
    const known = error.code === "network" || error.code === "unexpected" ? decide({ error }) : null;
    // These need a new attempt from the email step.
    if (handle !== null && (error.code === "expired" || error.code === "locked" || error.code === "too-many-codes")) await chrome.storage.session.remove(handleKey(handle));
    return {
      status: "failed",
      code: error.code,
      message: error.message,
      ...(error.guessesLeft === undefined ? {} : { guessesLeft: error.guessesLeft }),
      ...(error.retryAfter === undefined ? {} : { retryAfter: error.retryAfter }),
      ...(known === null ? {} : { signIn: known }),
    };
  };

  /**
   * What the worker knows about the sign-in for a request, from `decide` alone: from the session it holds, after
   * the token when one is asked for (`token` plain or forced), or from whatever failed on the way, such as the
   * settings that couldn't be fetched or a renewal the service failed. Throws only an error that isn't about the
   * sign-in or the service, which stays a failure.
   */
  const signInFor = async (token: "none" | "plain" | "forced"): Promise<{ signIn: SignInState; token: string | null; connection: Connection | null }> => {
    let connection: Connection;
    try {
      connection = await connect();
    } catch (error) {
      const known = decide({ error });
      if (known === null) throw error;
      return { signIn: known, token: null, connection: null };
    }
    const { session } = connection;
    const looked = () => {
      const reviewer = session.reviewer;
      // The end on this computer's clock (the worker's own may be moved in a test build), for the page's own timer.
      const endsAt = reviewer === null || session.endsAt === null ? null : session.endsAt - (now() - Date.now());
      return decide({ reviewer: reviewer === null ? null : { id: reviewer.id, name: reviewer.name, email: reviewer.email }, endsAt })!;
    };
    if (token === "none") return { signIn: looked(), token: null, connection };
    const outcome = await session.tokenFor({ force: token === "forced" });
    if ("token" in outcome) {
      // Never a token beside anything but good: the session may have ended while the token was fetched.
      const signIn = looked();
      return { signIn, token: signIn.state === "good" ? outcome.token : null, connection };
    }
    if ("ended" in outcome) return { signIn: decide({ reviewer: null, endsAt: null })!, token: null, connection };
    // No token while the session stands: whatever the renewal met, the worker can't tell more now.
    return { signIn: decide({ error: outcome.fault }, connection.notes?.retryAfterMs ?? null) ?? { state: "unknown", retryAfterMs: null }, token: null, connection };
  };

  const projectView = (choice: ProjectChoice, origin: string): ProjectView =>
    choice.kind === "show" ? { kind: "show", project: choice.project, choices: choice.choices, origin } : choice.kind === "choose" ? { kind: "choose", projects: choice.projects, origin } : { kind: "none", origin };

  /** The tab's site and the reviewer, for the project requests; or the view that says why there's no project to show. */
  const projectContext = async (tab: Tab): Promise<ProjectContext> => {
    const origin = pageOrigin(tab.url);
    if (origin === null) return { ready: false, view: { kind: "unsupported" } };
    // A token first: the lookups need one, and the tab hears what the worker knows if there is none.
    const { signIn, connection } = await signInFor("plain");
    if (signIn.state !== "good" || connection === null) return { ready: false, view: { signIn } };
    const reviewer = signIn.reviewer;
    // The lookups' own token, read as `signInFor` reads one: when it falls due and its renewal meets a fault, the
    // request answers what the worker knows, never a project failure.
    const token = {
      fetchAccessToken: async ({ forceRefreshToken }: { forceRefreshToken: boolean }) => {
        const outcome = await connection.session.tokenFor({ force: forceRefreshToken });
        if ("token" in outcome) return outcome.token;
        if ("ended" in outcome) throw new SignInKnown({ state: "ended" });
        const known = decide({ error: outcome.fault }, connection.notes?.retryAfterMs ?? null);
        throw known === null ? outcome.fault : new SignInKnown(known);
      },
    };
    const projects = convexProjects(connection.url, token, connection.fetch);
    await synced(reviewer.id, projects);
    return { ready: true, origin, reviewerId: reviewer.id, connection, projects, choices: new Choices(chrome.storage.local, connection.signInUrl) };
  };

  /**
   * Once per reviewer for each start of the worker, before a lookup: the reviewer's record brought up to date, as
   * Critiqs does when it first loads, so an invitation to an organization counts before the reviewer ever opened
   * Critiqs elsewhere, and its projects are found. A failure here doesn't stop the lookup.
   */
  const syncs = new Map<string, Promise<void>>();
  const synced = (reviewerId: string, projects: { sync(): Promise<void> }) => {
    let done = syncs.get(reviewerId);
    if (done === undefined) {
      done = projects.sync().catch(() => {
        syncs.delete(reviewerId);
      });
      syncs.set(reviewerId, done);
    }
    return done;
  };

  /** The tab's own sign-in attempt, newest first, for a frame drawn again in the middle of it. */
  const resumed = async (tab: Tab, tabId: number): Promise<ResumedStep> => {
    const items = await chrome.storage.session.get(null);
    const held = Object.entries(items)
      .filter(([key]) => key.startsWith("sign-in:"))
      .map(([key, value]) => ({ handle: key.slice("sign-in:".length) as SignInHandle, attempt: value as HeldAttempt }))
      .filter(({ attempt }) => attempt?.tabId === tabId && attempt.origin === tabOrigin(tab.url) && now() - attempt.createdAt <= ATTEMPT_MS)
      .sort((a, b) => b.attempt.createdAt - a.attempt.createdAt)[0];
    if (held === undefined) return { step: "email" };
    return held.attempt.step === "code" ? { step: "code", handle: held.handle, email: held.attempt.email } : { step: "name", handle: held.handle };
  };

  async function answerCard(request: CardRequest, tab: Tab, tabId: number): Promise<CardAnswers[CardRequest["type"]] | OverlayRefusal | OverlayFailure> {
    switch (request.type) {
      case "critiqs:sign-in/resume":
        return await resumed(tab, tabId);
      case "critiqs:sign-in/email": {
        const { client } = await connect();
        const held = request.again === undefined ? null : await readAttempt(request.again, tab, tabId);
        if (request.again !== undefined && held === null) return refused("That sign-in has ended. Start again.");
        try {
          const sent = await client.sendCode(request.email, held?.attempt);
          const handle = request.again ?? newHandle();
          const kept: HeldAttempt = { attempt: sent.attempt, tabId, origin: tabOrigin(tab.url), email: sent.email, createdAt: held?.createdAt ?? now(), step: "code" };
          await chrome.storage.session.set({ [handleKey(handle)]: kept });
          return { handle, email: sent.email, ...(sent.developmentCode === undefined ? {} : { developmentCode: sent.developmentCode }) };
        } catch (error) {
          return await signInFailure(error, request.again ?? null);
        }
      }
      case "critiqs:sign-in/code": {
        const held = await readAttempt(request.handle, tab, tabId);
        if (held === null || held.step !== "code") return refused("That sign-in has ended. Start again.");
        const { client, session } = await connect();
        try {
          const result = await client.checkCode(held.attempt, request.code);
          if (result.status === "needs-name") {
            await chrome.storage.session.set({ [handleKey(request.handle)]: { ...held, step: "name" } satisfies HeldAttempt });
            return { status: "needs-name" };
          }
          await chrome.storage.session.remove(handleKey(request.handle));
          await session.signedIn(result);
          return { status: "signed-in" };
        } catch (error) {
          return await signInFailure(error, request.handle);
        }
      }
      case "critiqs:sign-in/name": {
        const held = await readAttempt(request.handle, tab, tabId);
        if (held === null || held.step !== "name") return refused("That sign-in has ended. Start again.");
        const { client, session } = await connect();
        try {
          const signedIn = await client.chooseName(held.attempt, request.name);
          await chrome.storage.session.remove(handleKey(request.handle));
          await session.signedIn(signedIn);
          return { status: "signed-in" };
        } catch (error) {
          return await signInFailure(error, request.handle);
        }
      }
    }
  }

  async function answer(request: OverlayRequest, tab: Tab, tabId: number): Promise<OverlayAnswers[OverlayRequest["type"]] | OverlayRefusal | OverlayFailure> {
    switch (request.type) {
      case "critiqs:session":
        return { signIn: (await signInFor("none")).signIn };
      case "critiqs:token": {
        const { signIn, token } = await signInFor(request.force ? "forced" : "plain");
        return { signIn, token };
      }
      case "critiqs:card":
        return await cards.issue(tabId, request.closable);
      case "critiqs:sign-out":
        await (await connect()).session.signOut();
        return { signedOut: true };
      case "critiqs:set-name":
        return { applied: await (await connect()).session.setDisplayName(request.name) };
      case "critiqs:project": {
        const context = await projectContext(tab);
        if (!context.ready) return context.view;
        return projectView(await findProject(context.projects, context.choices, context.reviewerId, context.origin), context.origin);
      }
      case "critiqs:project/choose": {
        const context = await projectContext(tab);
        if (!context.ready) return context.view;
        const lookup = await context.projects.findForOrigin(context.origin);
        const offered: ProjectInfo[] = lookup.status === "choose" ? lookup.projects : lookup.status === "found" ? [lookup.project] : [];
        const chosen = offered.find((project) => project._id === request.projectId);
        // Only a project this site's address list offers the reviewer now.
        if (chosen === undefined) return { failed: "That project doesn't list this site. Choose again." };
        await context.choices.remember(context.reviewerId, context.origin, chosen._id);
        return { kind: "show", project: chosen, choices: lookup.status === "choose" ? lookup.projects : null, origin: context.origin };
      }
      case "critiqs:project/start": {
        const context = await projectContext(tab);
        if (!context.ready) return context.view;
        const keys = new StartKeys(chrome.storage.local, context.connection.signInUrl, context.reviewerId, context.origin);
        const started = await startReviewing(context.projects, context.origin, keys, locks);
        // The person's answer for this origin, so an origin such as localhost doesn't ask again.
        if (started.kind === "show" && started.choices === null) await context.choices.remember(context.reviewerId, context.origin, started.project._id);
        return projectView(started, context.origin);
      }
      case "critiqs:project/manageable": {
        const context = await projectContext(tab);
        if (!context.ready) return "signIn" in context.view ? context.view : { failed: "No project can list this page's address." };
        return await context.projects.manageable();
      }
      case "critiqs:project/add": {
        const context = await projectContext(tab);
        if (!context.ready) return context.view;
        // The backend allows it only for a project the reviewer manages.
        await addToProject(context.projects, request.projectId, context.origin);
        await context.choices.remember(context.reviewerId, context.origin, request.projectId);
        return { kind: "show", project: await context.projects.get(request.projectId), choices: null, origin: context.origin };
      }
      case "critiqs:capture":
        return { image: await captureTab(chrome, tabId).catch(() => null) };
      case "critiqs:auto": {
        const site = pageOrigin(tab.url);
        return { on: site !== null && (await showsAutomatically(chrome, site)) };
      }
      case "critiqs:auto/off": {
        const site = pageOrigin(tab.url);
        if (site !== null) await stopShowingAutomatically(chrome, site);
        return { on: false };
      }
      case "critiqs:hidden":
        await chrome.storage.session.set({ [hiddenKey(tabId)]: request.hidden });
        return { hidden: request.hidden };
      case "critiqs:open":
        // Answered only once the tab counts as one Critiqs is open in (checked before every answer).
        return { open: true };
      case "critiqs:window/open": {
        const screen = request.screen;
        if (screen === null) return refused("Critiqs doesn't open that in its window.");
        // A project's key only for the project the worker showed in this tab, never one the page names.
        if (screen.kind === "project-ai-key") {
          const shown = (await chrome.storage.session.get(shownKey(tabId)))[shownKey(tabId)];
          if (shown !== screen.projectId) return refused("Critiqs shows another project here. Open Tags and AI again.");
        }
        // The window works for whoever is signed in now; a sign-out or another reviewer later ends that.
        let reviewer: string | null = null;
        if (screen.kind !== "sign-in") {
          const { signIn } = await signInFor("none");
          if (signIn.state === "unknown") return { signIn };
          reviewer = signIn.state === "good" ? signIn.reviewer.id : null;
        }
        return await keeper.open(screen, { ...tab, id: tabId }, reviewer);
      }
    }
  }

  /** The Critiqs window's own questions, from the window the worker opened. */
  async function answerWindow(request: WindowRequest, held: HeldWindow): Promise<WindowAnswers[WindowRequest["type"]] | OverlayRefusal> {
    switch (request.type) {
      case "critiqs:window/screen": {
        const { signIn } = await signInFor("none");
        if (signIn.state === "unknown") return { signIn };
        return { screen: held.screen, reviewer: signIn.state === "good" ? signIn.reviewer : null };
      }
      case "critiqs:window/done":
        await keeper.done(held, request.outcome);
        return { done: true };
    }
  }

  /** A request from the Critiqs window: its screen and ending, a token for its screen, and sign-in while it shows the sign-in. */
  async function fromWindow(request: AnyRequest, held: HeldWindow): Promise<unknown> {
    // A key or token screen saves for the reviewer it opened for, never for whoever signed in since.
    if (held.screen.kind !== "sign-in" && request.type !== "critiqs:window/done") {
      const { signIn } = await signInFor("none");
      if (signIn.state === "unknown") return { signIn };
      if ((signIn.state === "good" ? signIn.reviewer.id : null) !== held.reviewerId) return refused(WINDOW_SIGNED_OUT);
    }
    if (isWindowRequest(request)) return await answerWindow(request, held);
    if (request.type === "critiqs:token") {
      const { signIn, token } = await signInFor(request.force ? "forced" : "plain");
      return { signIn, token };
    }
    if (!isCardRequest(request)) return refused("The Critiqs window doesn't ask that.");
    if (held.screen.kind !== "sign-in") return refused("Sign in in Critiqs's own sign-in card.");
    // The sign-in belongs to the tab that asked for the window: its attempt is that tab's, on that tab's site.
    const opener = await chrome.tabs.get(held.openerTabId).catch(() => null);
    if (opener === null) return refused("Open Critiqs on a page again, then sign in.");
    return await answerCard(request, opener, held.openerTabId);
  }

  /** Who sent a message, from Chrome's record of the sender; null for anyone the worker doesn't answer. */
  const callerOf = async (sender: MessageSender): Promise<Caller | null> => {
    if (sender.id !== chrome.runtime.id) return null;
    const tab = sender.tab;
    const tabId = tab?.id;
    if (tab === undefined || tabId === undefined) return null;
    // The content script in a tab's top page (its address is the page's, never one of the extension's own pages).
    if (sender.frameId === 0 && !(sender.url ?? "").startsWith(`chrome-extension://${chrome.runtime.id}/`)) return { kind: "page", tab, tabId };
    const held = await keeper.windowOf(sender);
    if (held !== null) return { kind: "window", held };
    const frame = await cards.frameOf(sender, "pinned");
    return frame === null ? null : { kind: "card", tab: frame.tab, tabId: frame.tabId, documentId: sender.documentId! };
  };

  return {
    /** Answers one request, or refuses its sender. Never throws: a failure is answered as one. */
    async handle(request: AnyRequest, sender: MessageSender): Promise<unknown> {
      const caller = await callerOf(sender);
      if (caller === null) return refused("Critiqs answers only its own page in a tab.");
      if (!ALLOWED[request.type].includes(caller.kind)) return refused(isCardRequest(request) ? "Sign in in Critiqs's own sign-in card." : "Critiqs answers only its own page in a tab.");
      try {
        // The window is the extension's own: it answers to the worker that opened it, whatever happened to the tab.
        if (caller.kind === "window") return await fromWindow(request, caller.held);
        if (!(await critiqsOpen(caller.tab, caller.tabId))) return { ...refused("Critiqs isn't open in this tab. Click the Critiqs icon."), notOpen: true };
        if (isCardRequest(request)) return await answerCard(request, caller.tab, caller.tabId).catch((error: unknown) => cardFault(error));
        if (isWindowRequest(request)) return refused("Critiqs answers only its own page in a tab.");
        const answered = await answer(request, caller.tab, caller.tabId);
        if (trace !== null && (request.type === "critiqs:session" || request.type === "critiqs:token")) trace({ type: request.type, tabId: caller.tabId, answer: traced(answered) });
        // The project shown in the tab, for the Critiqs window's project screens.
        if ((answered as { kind?: unknown } | null)?.kind === "show") await chrome.storage.session.set({ [shownKey(caller.tabId)]: (answered as Extract<ProjectView, { kind: "show" }>).project._id });
        return answered;
      } catch (error) {
        // A fault about the sign-in or the service is what the worker knows (`decide`); anything else stays a failure.
        const known = decide({ error });
        const answered = known === null ? ({ failed: failureMessage(error) } satisfies OverlayFailure) : { signIn: known };
        if (trace !== null && caller.kind === "page" && (request.type === "critiqs:session" || request.type === "critiqs:token")) trace({ type: request.type, tabId: caller.tabId, answer: traced(answered) });
        return answered;
      }
    },
    /** The sign-in frames' keeper, whose ports the worker hands over. */
    cards,
    /** The Critiqs window's keeper, which hears when a window closes. */
    window: keeper,
    /** Forgets what the worker knew about a tab's page: a new page, or the tab closed. */
    forgetKeys: (tabId: number) => [openKey(tabId), hiddenKey(tabId), shownKey(tabId), ...cards.keys(tabId)],
    /** The sign-in attempts a tab started, which end when it closes or leaves the site. */
    async attemptKeys(tabId: number): Promise<string[]> {
      const items = await chrome.storage.session.get(null);
      return Object.entries(items).filter(([key, value]) => key.startsWith("sign-in:") && (value as HeldAttempt | undefined)?.tabId === tabId).map(([key]) => key);
    },
  };
}

/** A sign-in frame's request that met a fault on the way (its settings): "can't tell", in the frame's own words. */
function cardFault(error: unknown) {
  const known = decide({ error });
  if (known === null) throw error;
  return { status: "failed" as const, code: "network" as const, message: "Critiqs can't reach its service. Try again in a moment.", signIn: known };
}

/** A sentence for the page about a failure: Critiqs's own explanation, never the error's details. */
function failureMessage(error: unknown): string {
  if (error instanceof PanelSignInError) return error.message;
  if (error instanceof Error && /^(Sign in to change your name\.|You signed out, so your name wasn't changed\.|Your name couldn't be changed\.)/.test(error.message)) return error.message;
  return backendMessage(error);
}

/** 32 random bytes, base64url: an opaque handle for a sign-in attempt. */
function newHandle(): SignInHandle {
  return encodeBase64Url(crypto.getRandomValues(new Uint8Array(32))) as SignInHandle;
}

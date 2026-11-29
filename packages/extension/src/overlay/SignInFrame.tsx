import type { SecretOutcome } from "../../../react/src/secrets.ts";

/** Said when Chrome refused to open the Critiqs window for the sign-in: the card is covered, so it says how to sign in anyway. */
export const SIGN_IN_WINDOW_UNAVAILABLE = "Critiqs couldn't open its sign-in window. Move what covers this card to sign in here, or try again.";
import { type Ref, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { type CardNonce, cardPortName, parseCardNote } from "../card-protocol.ts";
import type { Port } from "../chrome.ts";
import type { Store } from "./Gate.tsx";
import { problemOf, type Send } from "./WorkerSession.ts";

/**
 * Critiqs's sign-in card on the page, drawn as a frame: the content script
 * draws only an `<iframe>` where the card sits, and Critiqs's sign-in page
 * (`signin.html`, an extension page) draws the card inside it. So the
 * reviewed page can't hear what is typed there, read it, or reach the frame.
 *
 * The frame's address carries a one-time nonce the worker issued for this
 * tab. The card's own port to the worker hears the frame's height, whether
 * Chrome says something covers it, Escape, and the moment the frame's
 * document goes (`frame-gone`). Then the frame comes down at once, and the
 * card says the sign-in was interrupted: whatever made the frame show
 * something else never shows in Critiqs's card. A second `load` of the frame
 * is a second tripwire for the same. When the page removed Critiqs's element
 * and the overlay put it back, a new frame picks up the same sign-in instead.
 */

export interface SignInFrameHandle {
  /** Puts the caret in the card's field, as the toolbar's Sign in does. */
  focus(): void;
}

export interface SignInFrameProps {
  send: Send;
  /** Opens a port to the worker (`chrome.runtime.connect`). */
  connect: (name: string) => Port;
  /** The sign-in page's address for a nonce, as this content script sees it (Chrome gives each session its own). */
  frameUrl: (nonce: CardNonce) => string;
  /** Ticks each time the overlay put its element back after the page removed it. */
  reattached: Store<number>;
  /** Critiqs's own root, whose focused element counts as much as the page's. */
  shadow: ShadowRoot;
  /** The card asked for after the sign-in ended: Not now, or Escape in the frame. */
  onClose?: () => void;
  onSignedIn: () => void;
  /** Something on the page covers the card: the person signs in in the Critiqs window instead. */
  onWindow: () => Promise<SecretOutcome>;
  handle?: Ref<SignInFrameHandle>;
}

/** The card's height before the frame says, at its first step. */
const FIRST_HEIGHT = 206;
/** Room the frame leaves above and below it, as the card's own `max-height` does. */
const ROOM = 104;
/** How long Chrome must say the frame is covered before the card says so: real pages overlap cards for a moment innocently. */
const COVERED_MS = 400;
/** How soon after the frame takes focus the card checks that the frame's document has it too. */
const FOCUS_CHECK_MS = 40;
/** How long the element behind the frame keeps the frame's earlier height after it changes. */
const BACK_MS = 500;
/** A port dropped this soon after joining counts as refused; this many in a row and the card says the sign-in was interrupted. */
const QUICK_DROP_MS = 2000;
const MAX_QUICK_DROPS = 3;
/** How soon the card joins the worker again after its port dropped (the worker stopped). */
const REJOIN_MS = 300;

type Shown = { name: "asking" } | { name: "frame"; nonce: CardNonce; src: string } | { name: "interrupted" } | { name: "problem"; message: string };

export function SignInFrame({ send, connect, frameUrl, reattached, shadow, onClose, onSignedIn, onWindow, handle }: SignInFrameProps) {
  const [attempt, setAttempt] = useState(0);
  const [shown, setShown] = useState<Shown>({ name: "asking" });
  const [height, setHeight] = useState(FIRST_HEIGHT);
  // The frame's height before its last change, kept a moment while the frame resizes.
  const [backHeight, setBackHeight] = useState(FIRST_HEIGHT);
  const lastHeight = useRef(FIRST_HEIGHT);
  useEffect(() => {
    const before = lastHeight.current;
    lastHeight.current = height;
    setBackHeight(Math.max(before, height));
    const timer = setTimeout(() => setBackHeight(height), BACK_MS);
    return () => clearTimeout(timer);
  }, [height]);
  const [coveredSince, setCoveredSince] = useState<number | null>(null);
  const [covered, setCovered] = useState(false);
  // Chrome refused the Critiqs window the person asked to sign in in: the same line the key rows show.
  const [windowProblem, setWindowProblem] = useState<string | null>(null);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const loads = useRef(0);
  // Whether the frame's own document says it has focus.
  const frameFocused = useRef(false);
  const first = useRef(true);
  // Where focus was when the card appeared: the frame takes the caret once it has loaded only if nothing else took
  // focus meanwhile (the frame loads a moment later, and the person may be typing somewhere else by then).
  const focused = () => [document.activeElement, shadow.activeElement];
  const focusAtStart = useRef(focused());
  // The latest callbacks, so the port's listener never holds an old one.
  const latest = useRef({ onClose, onSignedIn });
  latest.current = { onClose, onSignedIn };

  useImperativeHandle(handle, () => ({ focus: () => frame.current?.focus() }), []);

  // The overlay put Critiqs's element back: the frame's document went with it, so a new frame picks up the sign-in.
  const reattachedAt = useSyncExternalStore(reattached.subscribe, reattached.get);
  const seenReattach = useRef(reattachedAt);
  // Before the put-back frame's own second load could count as an interruption.
  useLayoutEffect(() => {
    if (reattachedAt === seenReattach.current) return;
    seenReattach.current = reattachedAt;
    setShown({ name: "asking" });
    setAttempt((value) => value + 1);
  }, [reattachedAt]);

  useEffect(() => {
    let live = true;
    let port: Port | null = null;
    const interrupt = () => {
      if (!live) return;
      live = false;
      try {
        port?.disconnect();
      } catch {
        // Already gone.
      }
      setCovered(false);
      setCoveredSince(null);
      setShown({ name: "interrupted" });
    };
    // Drops soon after joining, in a row: the worker refuses this card (it gave the tab a new one), so the card stops.
    let quickDrops = 0;
    const join = (nonce: CardNonce) => {
      if (!live) return;
      const joinedAt = Date.now();
      let joined: Port;
      try {
        joined = connect(cardPortName(nonce));
      } catch {
        // The extension reloaded under the page; the overlay leaves.
        return;
      }
      port = joined;
      joined.onMessage.addListener((message) => {
        if (!live || port !== joined) return;
        const note = parseCardNote(message);
        if (note === null) return;
        quickDrops = 0;
        switch (note.type) {
          case "height":
            return setHeight(note.px);
          case "covered":
            return setCoveredSince(note.covered ? Date.now() : null);
          case "close":
            return latest.current.onClose?.();
          case "signed-in":
            return latest.current.onSignedIn();
          case "focused":
            frameFocused.current = note.focused;
            return;
          case "frame-gone":
            return interrupt();
        }
      });
      // The worker stopped: join it again; it waits a moment for the frame to join too, or says the frame is gone.
      joined.onDisconnect.addListener(() => {
        if (!live || port !== joined) return;
        quickDrops = Date.now() - joinedAt < QUICK_DROP_MS ? quickDrops + 1 : 0;
        if (quickDrops >= MAX_QUICK_DROPS) return interrupt();
        setTimeout(() => join(nonce), REJOIN_MS);
      });
    };
    loads.current = 0;
    void send({ type: "critiqs:card", closable: latest.current.onClose !== undefined }).then((answer) => {
      if (!live) return;
      const problem = problemOf(answer);
      if (problem !== null || answer === null || !("nonce" in answer)) return setShown({ name: "problem", message: problem ?? "Critiqs couldn't show its sign-in. Try again." });
      // The address as this content script sees it: Chrome gives the page's frames a per-session address for the page.
      setShown({ name: "frame", nonce: answer.nonce, src: frameUrl(answer.nonce) });
      join(answer.nonce);
    });
    return () => {
      live = false;
      try {
        port?.disconnect();
      } catch {
        // Already gone.
      }
    };
  }, [attempt, send, connect, frameUrl]);

  // Covered for a moment longer than an innocent overlap: the line shows; uncovered, it goes at once.
  useEffect(() => {
    if (coveredSince === null) return setCovered(false);
    const timer = setTimeout(() => setCovered(true), Math.max(0, COVERED_MS - (Date.now() - coveredSince)));
    return () => clearTimeout(timer);
  }, [coveredSince]);

  const again = () => {
    setShown({ name: "asking" });
    setAttempt((value) => value + 1);
  };
  const close =
    onClose === undefined ? null : (
      <button type="button" className="btn ghost small" onClick={onClose}>
        Not now
      </button>
    );

  if (shown.name === "interrupted" || shown.name === "problem") {
    const title = shown.name === "interrupted" ? "Sign-in interrupted" : "Critiqs can't show its sign-in";
    return (
      <section className="xt-card" aria-label={title}>
        <h1>{title}</h1>
        <p className="xt-line">{shown.name === "interrupted" ? "Something on this page changed Critiqs's sign-in, so Critiqs closed it." : shown.message}</p>
        <div className="ds-actions">
          {close}
          <button type="button" className="btn primary" onClick={again}>
            Try again
          </button>
        </div>
      </section>
    );
  }
  if (shown.name === "asking") return null;

  const shownHeight = Math.min(height, Math.max(0, window.innerHeight - ROOM));
  return (
    <>
      {/*
        Behind the frame, at the larger of its last two heights while it resizes: a press that the browser doesn't hand
        to the frame in that moment (such as the second click of a double-click as the next step arrives) lands here,
        and gives the frame focus back instead of the page.
      */}
      <div
        className="xt-frame-back"
        aria-hidden="true"
        style={{ height: `${Math.max(shownHeight, backHeight)}px` }}
        onPointerDown={(event) => {
          event.preventDefault();
          frame.current?.focus();
        }}
        onMouseDown={(event) => event.preventDefault()}
      />
      {(covered || windowProblem !== null) && (
        // Above the frame, never over it: anything painted over the frame keeps Chrome saying it is covered.
        <p className="xt-covered" role={windowProblem === null ? "status" : "alert"} style={{ bottom: `${72 + shownHeight + 8}px` }}>
          {windowProblem ?? "Something on this page is covering Critiqs's sign-in."}{" "}
          {windowProblem === null && (
            <button
              type="button"
              className="btn small"
              onClick={() => void onWindow().then((outcome) => outcome === "unavailable" && setWindowProblem(SIGN_IN_WINDOW_UNAVAILABLE))}
            >
              Sign in in a window
            </button>
          )}
        </p>
      )}
      <iframe
        key={shown.nonce}
        ref={frame}
        className="xt-frame"
        title="Sign in to Critiqs"
        src={shown.src}
        style={{ height: `${shownHeight}px` }}
        onFocus={() => {
          // Focus given to the frame while it resizes can stay on the iframe element without reaching its document,
          // and the keys then go to the page: the frame's window is focused again if it doesn't say it has focus.
          const refocus = (tries: number) =>
            setTimeout(() => {
              const element = frame.current;
              if (element === null || frameFocused.current || shadow.activeElement !== element) return;
              element.contentWindow?.focus();
              if (tries > 1) refocus(tries - 1);
            }, FOCUS_CHECK_MS);
          refocus(3);
        }}
        onLoad={(event) => {
          if (event.currentTarget !== frame.current) return;
          loads.current += 1;
          // The frame showed a second document: whatever loaded it, the card comes down.
          if (loads.current > 1) {
            setShown({ name: "interrupted" });
            return;
          }
          if (first.current) {
            first.current = false;
            const now = focused();
            if (now[0] === focusAtStart.current[0] && now[1] === focusAtStart.current[1]) frame.current?.focus();
          }
        }}
      />
    </>
  );
}

import type { ManageableProjects, ProjectInfo } from "@critiqs/core";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { AccountItem, SupplyCapture } from "../../../react/src/App.tsx";
import { Connect } from "../../../react/src/connect.tsx";
import { type Deployment, resolveDeployment } from "../../../react/src/deployment.ts";
import { keptDrafts } from "../../../react/src/kept-drafts.ts";
import { CritiqsRootContext } from "../../../react/src/root.ts";
import { NavRow } from "../../../react/src/ui/ds.tsx";
import { BackIcon } from "../../../react/src/ui/icons.tsx";
import { Toolbar } from "../../../react/src/ui/Toolbar.tsx";
import { inSeveralOrganizations, siteName, waitingFor } from "../lookup.ts";
import type { SecretOutcome, SecretScreens } from "../../../react/src/secrets.ts";
import type { WindowScreen } from "../window-protocol.ts";
import type { CardNonce } from "../card-protocol.ts";
import type { Port } from "../chrome.ts";
import type { ProjectView } from "../overlay-protocol.ts";
import { SignInFrame, type SignInFrameHandle } from "./SignInFrame.tsx";
import { type ServiceUnreachable, serviceFetch } from "../sign-in-state.ts";
import { problemOf, type Send, type WorkerSession } from "./WorkerSession.ts";

/** Something that changes now and then, such as whether Critiqs is hidden. */
export interface Store<T> {
  get(): T;
  subscribe(listener: () => void): () => void;
}

/** Where the page's project stands. */
type Place =
  | { name: "looking" }
  | { name: "error"; message: string }
  | { name: "unsupported" }
  | { name: "none"; origin: string }
  /** `request` tells this list's answer from one the person already left. */
  | { name: "add"; origin: string; request: number; projects: ManageableProjects | null; failure: string | null }
  /** `back`: the project shown before, when the person asked to change it. */
  | { name: "choose"; origin: string; projects: ProjectInfo[]; back: Shown | null }
  | Shown;
type Shown = { name: "show"; origin: string; project: ProjectInfo; choices: ProjectInfo[] | null };

export interface GateProps {
  send: Send;
  session: WorkerSession;
  host: HTMLElement;
  shadow: ShadowRoot;
  backend: string;
  supplyCapture: SupplyCapture;
  /** Whether the person hid Critiqs (the icon clicked again, or the shortcut). */
  hidden: Store<boolean>;
  onHiddenChange: (hidden: boolean) => void;
  /** Ticks when the worker says something changed (the sign-in, or this site's automatic comments). */
  changes: Store<number>;
  /** Ticks each time Critiqs asks the reviewer to sign in, such as after the sign-in ended. */
  asks: Store<number>;
  /** The extension's page that asks Chrome for this site, framed in a card. */
  allowUrl: string;
  /** Opens a port to the worker, for the sign-in card's frame. */
  connect: (name: string) => Port;
  /** The extension's sign-in page for a nonce, framed in the sign-in card. */
  signInUrl: (nonce: CardNonce) => string;
  /** Ticks each time the overlay put its element back after the page removed it. */
  reattached: Store<number>;
  /** Screens that take a key or token, which Critiqs draws in its own window instead of on the page. */
  secretScreens: SecretScreens;
  /** Opens the Critiqs window at a screen, such as the sign-in; resolves when it is saved, closed, or couldn't open. */
  openWindow: (screen: WindowScreen) => Promise<SecretOutcome>;
}

/**
 * Critiqs on the page: the sign-in card while nobody is signed in (a frame of
 * the extension's own sign-in page, which the page can't read), then the
 * page's project (found by the worker from Chrome's address for the tab),
 * then Critiqs's own interface, as installed, for that project.
 */
export function Gate({ send, session, host, shadow, backend, supplyCapture, hidden: hiddenStore, onHiddenChange, changes, asks, allowUrl, connect, signInUrl, reattached, secretScreens, openWindow }: GateProps) {
  const { reviewer, ready, problem, signIn } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  // The worker can't tell whether the sign-in stands: Critiqs says so and keeps trying; it never asks to sign in for it.
  const unreachable = signIn === "unknown";
  const hidden = useSyncExternalStore(hiddenStore.subscribe, hiddenStore.get);
  const heard = useSyncExternalStore(changes.subscribe, changes.get);
  const [place, setPlace] = useState<Place>({ name: "looking" });
  const [lookups, setLookups] = useState(0);
  const askedAt = useSyncExternalStore(asks.subscribe, asks.get);
  const [answeredAt, setAnsweredAt] = useState(askedAt);
  const [hadReviewer, setHadReviewer] = useState(reviewer !== null);
  if (hadReviewer !== (reviewer !== null)) {
    setHadReviewer(reviewer !== null);
    if (reviewer !== null && askedAt > answeredAt) setAnsweredAt(askedAt);
  }
  const asked = askedAt > answeredAt;
  const answerAsk = () => setAnsweredAt(askedAt);
  // Each sign-in through the asked card: Critiqs's interface connects again, since its connection gave up on the
  // sign-in that ended and doesn't ask again by itself.
  const [signIns, setSignIns] = useState(0);
  const [allowing, setAllowing] = useState(false);
  const [automatic, setAutomatic] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requests = useRef(0);
  const card = useRef<SignInFrameHandle | null>(null);
  // Something on the page covers the card: the sign-in opens in the Critiqs window instead.
  const signInInWindow = (signedIn: () => void) => async () => {
    const outcome = await openWindow({ kind: "sign-in" });
    if (outcome === "saved") signedIn();
    return outcome;
  };
  const root = useMemo(() => ({ shadow, trustedEventsOnly: true }), [shadow]);
  // A comment being written when the sign-in ends: the interface gives way to the sign-in card, and when the same
  // reviewer signs in again it is drawn anew with that comment. Nobody else gets it.
  const drafts = useMemo(() => keptDrafts(), []);

  // Critiqs's own interface hides itself; until it shows, these cards hide the same way.
  useLayoutEffect(() => {
    if (place.name === "show" && reviewer !== null) return;
    if (hidden) host.style.setProperty("display", "none", "important");
    else host.style.removeProperty("display");
  }, [hidden, host, place.name, reviewer]);

  // The page's own read of the settings, by the worker's rule for the service's answers: one that isn't the service's
  // settings (a page from something in the way, a server error, a rate limit) is "can't tell" for the tab, which says
  // so, tries again, and connects again once it can. Critiqs's interface draws nothing meanwhile.
  const readSettings = useCallback(
    async (backendUrl: string): Promise<Deployment> => {
      const seen: { fault: ServiceUnreachable | null } = { fault: null };
      try {
        return await resolveDeployment(backendUrl, serviceFetch(undefined, (fault) => (seen.fault = fault)));
      } catch (error) {
        if (seen.fault === null) throw error;
        session.observe({ signIn: { state: "unknown", retryAfterMs: seen.fault.retryAfterMs } });
        return await new Promise<never>(() => undefined);
      }
    },
    [session],
  );

  const reviewerId = reviewer?.id ?? null;
  // Critiqs couldn't reach its service, and now can: the project is looked up again, and its interface, drawn anew
  // after the lookup, connects again, since its connection gave up on the token it couldn't get. The comment being
  // written comes back with it. (Drawn once: the lookup takes the interface down until it answers.)
  const wasUnreachable = useRef(unreachable);
  useEffect(() => {
    if (wasUnreachable.current && !unreachable && reviewer !== null) setLookups((count) => count + 1);
    wasUnreachable.current = unreachable;
  }, [unreachable, reviewer]);
  useEffect(() => {
    if (reviewerId === null) return;
    let live = true;
    setPlace({ name: "looking" });
    setError(null);
    void send({ type: "critiqs:project" }).then((answer) => live && setPlace(placeOf(answer, session)));
    return () => {
      live = false;
    };
  }, [reviewerId, lookups, send, session]);

  // Whether this site's comments show automatically, for the account menu; asked again when the worker says it changed.
  const shownProject = place.name === "show" ? place.project._id : null;
  useEffect(() => {
    if (shownProject === null) return;
    let live = true;
    void send({ type: "critiqs:auto" }).then((answer) => live && setAutomatic(answer !== null && "on" in answer ? answer.on : null));
    return () => {
      live = false;
    };
  }, [shownProject, heard, send]);
  useEffect(() => {
    if (automatic === true) setAllowing(false);
  }, [automatic]);

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      const answer = await work();
      const failure = problemOf(answer);
      if (failure !== null) return setError(failure);
      setPlace((current) => placeOf(answer, session, current));
    } finally {
      setBusy(false);
    }
  };

  if (!ready) return null;

  if (reviewer === null) {
    const focusEmail = () => card.current?.focus();
    return (
      <CritiqsRootContext.Provider value={root}>
        <div className="layer">
          {unreachable ? (
            <Card title="Critiqs can't reach its service" line="Trying again." />
          ) : problem !== null ? (
            <Card title="Critiqs can't connect" line={problem}>
              <div className="ds-actions">
                <button type="button" className="btn primary" onClick={() => void session.refresh()}>Try again</button>
              </div>
            </Card>
          ) : (
            <SignInFrame
              send={send}
              connect={connect}
              frameUrl={signInUrl}
              reattached={reattached}
              shadow={shadow}
              handle={card}
              onSignedIn={() => (answerAsk(), void session.refresh())}
              onWindow={signInInWindow(() => (answerAsk(), void session.refresh()))}
            />
          )}
          <Toolbar
            mode="browse"
            onMode={focusEmail}
            sidebarOpen={false}
            onToggleSidebar={focusEmail}
            unreadCount={0}
            reviewer={null}
            onSignIn={focusEmail}
            onSignOut={() => undefined}
            onRename={() => undefined}
            onYourAi={null}
            onYourTrackers={null}
            onOrganization={null}
            onBilling={null}
            onNotifications={null}
            mockupAvailable={false}
            needsSetup={false}
            onSetup={focusEmail}
            avoid={null}
          />
        </div>
      </CritiqsRootContext.Provider>
    );
  }

  const site = place.name === "looking" || place.name === "error" || place.name === "unsupported" ? "" : siteName(place.origin);
  const who = (
    <p className="xt-who">
      Signed in as {reviewer.name} ({reviewer.email}).{" "}
      <button type="button" className="btn ghost small" onClick={() => (drafts.drop(), void session.signOut())}>Sign out</button>
    </p>
  );

  switch (place.name) {
    case "looking":
      return unreachable && !hidden ? (
        <Layer>
          <Card title="Critiqs can't reach its service" line="Trying again." />
        </Layer>
      ) : null;
    case "error":
      return (
        <Layer>
          <Card title="Critiqs can't find this site's project" line={place.message} alone>
            <div className="ds-actions">
              <button type="button" className="btn primary" onClick={() => setLookups((value) => value + 1)}>Try again</button>
            </div>
            {who}
          </Card>
        </Layer>
      );
    case "unsupported":
      return (
        <Layer>
          <Card title="Critiqs can't comment here" line="Critiqs comments on web pages: addresses that start with http or https." alone>
            {who}
          </Card>
        </Layer>
      );
    case "choose":
      return (
        <Layer>
          <Card title="Which project is this?" line={<>Projects you can reach list <span className="xt-site">{site}</span>.</>} alone onBack={place.back === null ? undefined : () => setPlace(place.back!)}>
            {error !== null && <p className="error" role="alert">{error}</p>}
            <div className="xt-list">
              {place.projects.map((project) => (
                <NavRow key={project._id} label={project.name} value={project.organization?.name} disabled={busy} onClick={() => void act(() => send({ type: "critiqs:project/choose", projectId: project._id }))} />
              ))}
            </div>
          </Card>
        </Layer>
      );
    case "none":
      return (
        <Layer>
          <Card title="No project for this site yet" line={<span className="xt-site">{site}</span>} alone>
            {error !== null && <p className="error" role="alert">{error}</p>}
            <div className="ds-actions">
              <button type="button" className="btn primary" disabled={busy} onClick={() => void act(() => send({ type: "critiqs:project/start" }))}>
                Start reviewing this site
              </button>
            </div>
            <div className="xt-quiet">
              <button
                type="button"
                className="btn ghost"
                disabled={busy}
                onClick={() => {
                  setError(null);
                  const request = ++requests.current;
                  const origin = place.origin;
                  setPlace({ name: "add", origin, request, projects: null, failure: null });
                  void send({ type: "critiqs:project/manageable" }).then((answer) => {
                    if (session.observe(answer) !== null) {
                      setPlace((current) => (waitingFor(current, request) ? { name: "looking" } : current));
                      return;
                    }
                    const failure = problemOf(answer);
                    const change =
                      failure !== null
                        ? { projects: null, failure }
                        : isManageableProjects(answer)
                          ? { projects: answer, failure: null }
                          : { projects: null, failure: "Critiqs couldn't list your projects. Try again." };
                    // An answer that comes after the person went back is dropped.
                    setPlace((current) => (waitingFor(current, request) ? { ...current, ...change } : current));
                  });
                }}
              >
                Add to a project
              </button>
            </div>
            {who}
          </Card>
        </Layer>
      );
    case "add": {
      const named = place.projects !== null && inSeveralOrganizations(place.projects.projects);
      return (
        <Layer>
          <Card title="Add this site to a project" line={<span className="xt-site">{site}</span>} alone onBack={() => (setError(null), setPlace({ name: "none", origin: place.origin }))}>
            {error !== null && <p className="error" role="alert">{error}</p>}
            {place.failure !== null && <p className="error" role="alert">{place.failure}</p>}
            {place.projects === null ? null : place.projects.projects.length === 0 ? (
              <p className="note">
                {place.projects.complete
                  ? "Projects you created, and projects in organizations you're an admin of, show here. You don't have one yet."
                  : "Critiqs couldn't list the projects you manage here. You belong to more organizations than it reads."}
              </p>
            ) : (
              <>
                <div className="xt-list">
                  {place.projects.projects.map((project) => (
                    <NavRow key={project._id} label={project.name} value={named ? project.organization?.name : undefined} disabled={busy} onClick={() => void act(() => send({ type: "critiqs:project/add", projectId: project._id }))} />
                  ))}
                </div>
                {!place.projects.complete && <p className="note">Showing the first {place.projects.projects.length} projects.</p>}
              </>
            )}
          </Card>
        </Layer>
      );
    }
    case "show": {
      const accountItems: AccountItem[] = [
        {
          label: `Show comments here automatically: ${automatic === true ? "On" : "Off"}`,
          onSelect: () => {
            if (automatic !== true) return setAllowing(true);
            void send({ type: "critiqs:auto/off" }).then((answer) => setAutomatic(answer !== null && "on" in answer ? answer.on : null));
          },
        },
        ...(place.choices !== null && place.choices.length > 1 ? [{ label: "Change project for this site", onSelect: () => setPlace({ name: "choose", origin: place.origin, projects: place.choices!, back: place }) }] : []),
      ];
      return (
        <>
          <Connect
            key={`${place.project._id}:${signIns}`}
            props={{ projectId: place.project._id, backend }}
            host={host}
            shadow={shadow}
            session={session}
            supplyCapture={supplyCapture}
            surface="extension"
            trustedEventsOnly
            accountItems={accountItems}
            hidden={hidden}
            onHiddenChange={onHiddenChange}
            secretScreens={secretScreens}
            keptDrafts={drafts}
            readSettings={readSettings}
          />
          {(unreachable || problem !== null) && !asked && !hidden && (
            <Layer>
              {unreachable ? <Card title="Critiqs can't reach its service" line="Trying again." /> : <Card title="Critiqs can't connect" line={problem} />}
            </Layer>
          )}
          {(asked || allowing) && !hidden && (
            <Layer>
              {asked ? (
                <SignInFrame send={send} connect={connect} frameUrl={signInUrl} reattached={reattached} shadow={shadow} onSignedIn={() => (answerAsk(), setSignIns((count) => count + 1), void session.refresh())} onClose={answerAsk} onWindow={signInInWindow(() => (answerAsk(), setSignIns((count) => count + 1), void session.refresh()))} />
              ) : (
                <Card title="Show comments here automatically" line={<>Allow Critiqs on <span className="xt-site">{site}</span> in Chrome, and it shows on this site's pages without a click.</>}>
                  <iframe className="xt-allow" title="Allow Critiqs on this site" src={allowUrl} />
                  <div className="xt-quiet">
                    <button type="button" className="btn ghost" onClick={() => setAllowing(false)}>Not now</button>
                  </div>
                </Card>
              )}
            </Layer>
          )}
        </>
      );
    }
  }
}

function isManageableProjects(value: unknown): value is ManageableProjects {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as { projects?: unknown }).projects) &&
    typeof (value as { complete?: unknown }).complete === "boolean"
  );
}

/** What the worker's answer about the page's project means for the page; what it says of the sign-in goes to the tab's sign-in state. */
function placeOf(answer: unknown, session: WorkerSession, current?: Place): Place {
  if (session.observe(answer) !== null) return { name: "looking" };
  const problem = problemOf(answer);
  if (problem !== null) return { name: "error", message: problem };
  const view = answer as ProjectView;
  switch (view.kind) {
    case "show":
      return { name: "show", origin: view.origin, project: view.project, choices: view.choices ?? (current?.name === "choose" ? current.projects : null) };
    case "choose":
      return { name: "choose", origin: view.origin, projects: view.projects, back: null };
    case "none":
      return { name: "none", origin: view.origin };
    case "unsupported":
      return { name: "unsupported" };
  }
}

function Layer({ children }: { children: ReactNode }) {
  return <div className="layer">{children}</div>;
}

function Card({ title, line, alone = false, onBack, children }: { title: string; line?: ReactNode; alone?: boolean; onBack?: () => void; children?: ReactNode }) {
  return (
    <section className={alone ? "xt-card alone" : "xt-card"} aria-label={title}>
      {onBack !== undefined && (
        <div>
          <button type="button" className="icon-btn" aria-label="Back" onClick={onBack}>
            <BackIcon />
          </button>
        </div>
      )}
      <h1>{title}</h1>
      {line !== undefined && <p className="xt-line">{line}</p>}
      {children}
    </section>
  );
}

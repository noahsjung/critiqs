import type { StartupVisibility } from "@critiqs/core";
import type { ConvexReactClient } from "convex/react";
import { useEffect, useMemo, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { type AccountItem, App, type MockupPlace, type ReviewSurface, type SupplyCapture } from "./App.tsx";
import { convexClient } from "./convex/client.ts";
import { convexTransport } from "./convex/transport.tsx";
import { addressesOf, type Deployment, HOSTED_BACKEND_URL, type PanelSurface, readPublicProject, resolveDeployment } from "./deployment.ts";
import { writeCachedStartupVisibility } from "./startup-visibility.ts";
import { attachHost } from "./host-element.ts";
import type { CritiqsProps } from "./host.ts";
import { CookieSession } from "./http/session.ts";
import { httpTransport } from "./http/transport.tsx";
import { LocalAiProvider } from "./local-ai.tsx";
import type { KeptDrafts } from "./kept-drafts.ts";
import type { PageLink } from "./page-layer/link.ts";
import type { SecretScreens } from "./secrets.ts";
import { Session, type TokenSession } from "./session.ts";
import { TransportContext } from "./transport.ts";

// Critiqs's own element on a page, and the panel's connection to its backend.

export { attachHost } from "./host-element.ts";

/** A shadow root on the page's body, isolating Critiqs's styles from the app's in both directions. */
export function mountShadowRoot(): { root: Root; host: HTMLElement; shadow: ShadowRoot } {
  const { host, shadow, container } = attachHost(document.body);
  return { root: createRoot(container), host, shadow };
}

/** Where the panel's page layer runs, when not in this document, and where captures come from. */
export interface PanelPage {
  page?: PageLink;
  supplyCapture?: SupplyCapture;
  /**
   * The reviewer's sign-in where the panel keeps its own, such as the
   * extension's side panel, which signs in without a popup and stores the
   * session in the extension. Convex backends only; otherwise the popup's.
   */
  session?: TokenSession;
  /** A comment to open as a link to it would, such as the one whose pin opened the side panel. */
  openThread?: string;
  /** Where Mockup mode opens when the panel isn't drawn over the page, such as the extension's side panel. Convex backends only. */
  mockups?: MockupPlace;
  /** A review link's page around the panel, which owns its mode, sign-in and widths. */
  review?: ReviewSurface;
  /**
   * The browser extension draws the panel in the reviewed page itself: its
   * threads record that they came from the extension, and it never reports
   * the project as Connected, which only an install does.
   */
  surface?: PanelSurface;
  /** Shortcuts ignore key events the page's own scripts make up, as where the panel runs inside a page it doesn't trust. */
  trustedEventsOnly?: boolean;
  /** More items in the account menu, after Critiqs's own, such as the extension's. */
  accountItems?: AccountItem[];
  /** Hides or shows all of Critiqs, as its Ctrl or Cmd + \ shortcut does, such as from the extension's icon. */
  hidden?: boolean;
  /** Told whenever Critiqs is hidden or shown, by the shortcut or by `hidden`. */
  onHiddenChange?: (hidden: boolean) => void;
  /**
   * Where screens that take a key or token are drawn instead of in their
   * dialogs, as the browser extension draws them in a window of its own,
   * out of the reviewed page's reach. Convex backends only.
   */
  secretScreens?: SecretScreens;
  /**
   * Keeps a comment being written when the sign-in ends, for the same
   * reviewer, where the interface is drawn anew after signing in again, as the
   * browser extension draws it. Installed, there is none.
   */
  keptDrafts?: KeptDrafts;
}

/** Critiqs's element, and the shadow root it renders in, which a closed root hides from `host.shadowRoot`. */
type Placed = { props: CritiqsProps; host: HTMLElement; shadow: ShadowRoot };

/**
 * Reads the backend's settings. The browser extension passes its own, which reads them by the extension's rule for
 * its service's answers; installed, it is `resolveDeployment`. `fetchFn` stops its requests once they aren't needed.
 */
export type ReadSettings = (backendUrl: string, fetchFn: typeof fetch) => Promise<Deployment>;

export function Connect({ props, host, shadow, readSettings = resolveDeployment, ...page }: Placed & PanelPage & { readSettings?: ReadSettings }) {
  const backendUrl = props.backend ?? HOSTED_BACKEND_URL;
  const required = props.requireProjectId === true;
  // Only a required project is checked against the backend, so only its changes start a new check.
  const projectId = required ? props.projectId : undefined;
  const [deployment, setDeployment] = useState<
    { deployment: Deployment; initialStartupVisibility?: { projectId: string; value: StartupVisibility } } | { error: string } | null
  >(null);

  useEffect(() => {
    const stop = new AbortController();
    const stoppable = ((input: RequestInfo | URL) => fetch(input, { signal: stop.signal })) as typeof fetch;
    setDeployment(null);
    (async () => {
      // Asked together, at the one address both answer from; `readPublicProject` never rejects, so the settings' error always wins.
      const project = projectId === undefined ? undefined : readPublicProject(addressesOf(backendUrl), projectId, stoppable);
      const resolved = await readSettings(backendUrl, stoppable);
      const checked = await project;
      let initialStartupVisibility: { projectId: string; value: StartupVisibility } | undefined;
      // Configured through the environment: a project the backend doesn't know stays hidden from visitors.
      if (projectId !== undefined && checked !== undefined && !stop.signal.aborted) {
        if (checked.status === "missing") {
          throw new Error(`The project ${projectId} doesn't exist on the Critiqs backend at ${resolved.backendUrl}. Check this app's project ID setting and backend.`);
        }
        if (checked.startupVisibility !== undefined) {
          writeCachedStartupVisibility(projectId, checked.startupVisibility);
          initialStartupVisibility = { projectId, value: checked.startupVisibility };
        }
      }
      return { deployment: resolved, initialStartupVisibility };
    })()
      .then((result) => !stop.signal.aborted && setDeployment(result))
      .catch((error) => {
        if (stop.signal.aborted) return;
        stop.abort();
        const message = error instanceof Error ? error.message : String(error);
        if (required) console.warn(`Critiqs: ${message} Critiqs stays hidden; run npx critiqs doctor to check the setup.`);
        setDeployment({ error: message });
      });
    return () => stop.abort();
  }, [backendUrl, required, projectId, readSettings]);

  if (deployment === null) return null;
  if ("error" in deployment) return required ? null : <Unavailable message={deployment.error} />;
  return (
    <LocalAiProvider bridge={props.localAi}>
      <Connected
        props={props}
        host={host}
        shadow={shadow}
        deployment={deployment.deployment}
        initialStartupVisibility={deployment.initialStartupVisibility}
        {...page}
      />
    </LocalAiProvider>
  );
}

type ConnectedProps = Placed & {
  deployment: Deployment;
  initialStartupVisibility?: { projectId: string; value: StartupVisibility };
} & PanelPage;

function Connected(args: ConnectedProps) {
  return args.deployment.transport === "http" ? <ConnectedHttp {...args} /> : <ConnectedConvex {...args} />;
}

/** A server in the host app: cookie sign-in on this site, checked for changes every few seconds. */
function ConnectedHttp({ props, host, shadow, deployment, initialStartupVisibility, page, supplyCapture, review, surface, trustedEventsOnly, accountItems, hidden, onHiddenChange }: ConnectedProps) {
  const session = useMemo(() => new CookieSession(deployment.backendUrl, deployment.signIn), [deployment.backendUrl, deployment.signIn]);
  const transport = useMemo(() => httpTransport(deployment, session), [deployment, session]);
  useEffect(() => {
    void session.refresh().catch(() => undefined);
  }, [session]);
  return (
    <TransportContext.Provider value={transport}>
      <App props={props} deployment={deployment} initialStartupVisibility={initialStartupVisibility} session={session} host={host} shadow={shadow} page={page} supplyCapture={supplyCapture} review={review} surface={surface} trustedEventsOnly={trustedEventsOnly} accountItems={accountItems} hidden={hidden} onHiddenChange={onHiddenChange} />
    </TransportContext.Provider>
  );
}

function ConnectedConvex({ props, host, shadow, deployment, initialStartupVisibility, session: own, surface, ...panel }: ConnectedProps) {
  const session = useMemo(() => own ?? new Session(deployment.signInUrl), [own, deployment.signInUrl]);
  // Created in an effect so its cleanup closes the same client; StrictMode
  // remounts would otherwise reuse a closed one.
  const [client, setClient] = useState<ConvexReactClient | null>(null);
  useEffect(() => {
    const created = convexClient(deployment.backendUrl);
    setClient(created);
    // Close after the Convex provider's own cleanup, which still uses the client.
    return () => void setTimeout(() => void created.close());
  }, [deployment.backendUrl]);

  const transport = useMemo(
    () => (client === null ? null : convexTransport(client, deployment, session, surface)),
    [client, deployment, session, surface],
  );

  if (transport === null) return null;
  return (
    <TransportContext.Provider value={transport}>
      {transport.wrap(
        <App props={props} deployment={deployment} initialStartupVisibility={initialStartupVisibility} session={session} host={host} shadow={shadow} surface={surface} {...panel} />,
      )}
    </TransportContext.Provider>
  );
}

function Unavailable({ message }: { message: string }) {
  return (
    <div className="layer">
      <div className="toolbar" style={{ left: "50%", bottom: 16, transform: "translateX(-50%)" }} role="status">
        <span className="hint">{message}</span>
      </div>
    </div>
  );
}

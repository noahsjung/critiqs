import type { ConvexReactClient } from "convex/react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { convexClient } from "./convex/client.ts";
import { convexTransport } from "./convex/transport.tsx";
import { type Deployment, resolveDeployment } from "./deployment.ts";
import { CritiqsRootContext } from "./root.ts";
import type { SecretScreen } from "./secrets.ts";
import type { TokenSession } from "./session.ts";
import { TransportContext } from "./transport.ts";
import { TagsAiDialog } from "./ui/TagsAiDialog.tsx";
import { YourAiDialog } from "./ui/YourAiDialog.tsx";
import { YourTrackersDialog } from "./ui/YourTrackersDialog.tsx";

export interface SecretScreenOptions {
  screen: SecretScreen;
  /** The Critiqs backend, as the panel takes it. */
  backend: string;
  /** The reviewer's sign-in, which hands Convex its token. */
  session: TokenSession;
  /** The person saved, or left the screen without saving. */
  onDone(outcome: "saved" | "closed"): void;
  /** Critiqs's shadow root the screen is drawn in, if it is in one. */
  shadow?: ShadowRoot | null;
  /** A line under the screen, such as whose window this is. */
  footer?: string;
}

/**
 * Draws one secret screen (`SecretScreen`) on a page of its own, such as the
 * browser extension's window: the same steps as the dialog's own page, drawn
 * alone, connected to the backend as the panel connects (`Connect`). Answers a
 * function that takes it down.
 */
export function mountSecretScreen(container: HTMLElement, options: SecretScreenOptions): () => void {
  const root = createRoot(container);
  root.render(<SecretScreenPage {...options} />);
  return () => root.unmount();
}

function SecretScreenPage({ screen, backend, session, onDone, shadow = null, footer }: SecretScreenOptions) {
  const [deployment, setDeployment] = useState<Deployment | { error: string } | null>(null);
  useEffect(() => {
    let live = true;
    resolveDeployment(backend).then(
      (resolved) => live && setDeployment(resolved),
      (error) => live && setDeployment({ error: error instanceof Error ? error.message : String(error) }),
    );
    return () => {
      live = false;
    };
  }, [backend]);
  const [client, setClient] = useState<ConvexReactClient | null>(null);
  const backendUrl = deployment !== null && !("error" in deployment) ? deployment.backendUrl : null;
  useEffect(() => {
    if (backendUrl === null) return;
    const created = convexClient(backendUrl);
    setClient(created);
    return () => void setTimeout(() => void created.close());
  }, [backendUrl]);
  const transport = useMemo(() => (client === null || deployment === null || "error" in deployment ? null : convexTransport(client, deployment, session, "extension")), [client, deployment, session]);
  const root = useMemo(() => ({ shadow, trustedEventsOnly: false }), [shadow]);

  const say = (text: string): ReactNode => (
    <p className="note" role="status">
      {text}
    </p>
  );
  if (deployment !== null && "error" in deployment) return say(deployment.error);
  if (deployment === null || transport === null) return null;
  const close = () => onDone("closed");
  // Toasts belong to the dialog the person came from, which hears that the screen was saved.
  const notify = () => undefined;
  const drawn = (() => {
    switch (screen.kind) {
      case "your-ai-key":
        return <YourAiDialog only="key" onDone={onDone} onClose={close} notify={notify} modelLists={deployment.modelLists === true} />;
      case "project-ai-key":
        return <TagsAiDialog only="key" onDone={onDone} onClose={close} notify={notify} projectId={screen.projectId} initialTab="ai" modelLists={deployment.modelLists === true} />;
      case "tracker-token": {
        const offered = deployment.tickets ?? null;
        if (offered === null || transport.tickets === undefined || !offered.trackers.some((tracker) => tracker.id === screen.tracker)) return say("This Critiqs backend doesn't connect that tracker.");
        return <YourTrackersDialog only={{ token: screen.tracker }} onDone={onDone} onClose={close} notify={notify} offered={offered} />;
      }
    }
  })();
  return (
    <CritiqsRootContext.Provider value={root}>
      <TransportContext.Provider value={transport}>
        {transport.wrap(
          <div className="layer secret-screen">
            {drawn}
            {footer !== undefined && <p className="secret-screen-footer">{footer}</p>}
          </div>,
        )}
      </TransportContext.Provider>
    </CritiqsRootContext.Provider>
  );
}

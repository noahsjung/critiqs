import { installCommands, PROJECT_ID_PATTERN, STARTUP_VISIBILITY_LABELS, type StartupVisibility } from "@critiqs/core";
import { useEffect, useId, useRef, useState } from "react";
import { type Backend, failureMessage, type SetupInfo, useAcceptInvites, useAuth, useBackend } from "../backend.ts";
import { copy } from "../copy.ts";
import { Select, type QueryState } from "../shared.ts";
import { DeleteProjectDialog, stashDeletedToast } from "./DeleteProjectDialog.tsx";
import { BackendStep, Command, ConnectionStatus, Heading, ScriptTagStep, SendList, SignInButton, waitingForInstall } from "./parts.tsx";

/**
 * The developer's setup page at /setup/<id>: after sign-in, the project, its
 * address as text, and the install commands. `id` is a send's, from a setup
 * email, or a project's, from a copied message.
 */
export function SetupPage({ id }: { id: string }) {
  const auth = useAuth();
  useAcceptInvites();
  if (auth.reviewer === null || !auth.ready) {
    return (
      <>
        <Heading title={copy.signIn.title} lead={copy.setup.signInLead} />
        <SignInButton />
      </>
    );
  }
  return <SetupDetails id={id} email={auth.reviewer.email} onSignOut={() => void auth.signOut()} />;
}

function SetupDetails({ id, email, onSignOut }: { id: string; email: string; onSignOut: () => void }) {
  return <SetupView state={useSetup(useBackend(), id)} email={email} onSignOut={onSignOut} />;
}

/**
 * The setup an ID opens: a send's, naming who asked, else, for a copied
 * message's project ID, the project's own setup (its saved stack only for
 * the people who manage it). A
 * project ID that names no project looks the same as a send that doesn't exist.
 */
export function useSetup(backend: Backend, id: string): QueryState<SetupInfo> {
  const send = backend.useDeveloperSetup(id);
  const tryProject = send.status === "error" && send.code === "not-found" && PROJECT_ID_PATTERN.test(id);
  const project = backend.useProjectSetup(tryProject ? id : null);
  if (!tryProject) return send;
  if (project.status === "error") return send;
  return project.status === "ready" ? { status: "ready", data: { ...project.data, inviterName: null } } : project;
}

/** What the setup page shows for each state of its query. A send that doesn't exist and one for someone else look the same. */
export function SetupView({ state, email, onSignOut }: { state: QueryState<SetupInfo>; email: string; onSignOut: () => void }) {
  const { componentBackend } = useBackend();
  if (state.status === "loading") return <p className="note">{copy.loading}</p>;
  if (state.status === "error") {
    return (
      <>
        <Heading title={copy.setup.notFoundTitle} lead={state.code === "not-found" || state.code === "forbidden" ? copy.setup.notFound : state.message} />
        <p className="note">{copy.signIn.signedInAs(email)}</p>
        <div className="actions">
          <button type="button" className="btn" onClick={onSignOut}>
            {copy.setup.signOut}
          </button>
        </div>
      </>
    );
  }
  const setup = state.data;
  // Worked out here rather than taken from the answer, so a backend from before a framework's package still shows its commands.
  const commands = installCommands(setup.projectId, setup.stack?.id ?? null);
  const facts: [string, string][] = [
    [copy.setup.project, setup.projectName],
    [copy.setup.address, setup.address ?? copy.setup.notGiven],
    [copy.setup.builtWith, setup.stack?.label ?? copy.setup.notConfirmed],
  ];
  return (
    <>
      <Heading title={copy.setup.title(setup.projectName)} lead={setup.inviterName === null ? copy.setup.askedNoName : copy.setup.asked(setup.inviterName)} />
      <dl className="facts">
        {facts.map(([label, value]) => (
          <div key={label} className="fact">
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {commands === null ? (
        <div className="stacked">
          <ScriptTagStep label={setup.stack?.label ?? ""} projectId={setup.projectId} />
          {componentBackend !== null && <BackendStep backend={componentBackend} whose="your team's" stack={setup.stack?.id ?? null} />}
        </div>
      ) : (
        <div className="stacked">
          <p className="note">{setup.stack === null ? `${copy.setup.commandLabel} ${copy.install.unknownStack}` : copy.setup.commandLabel}</p>
          <Command commands={commands} />
          {componentBackend !== null && <BackendStep backend={componentBackend} whose="your team's" stack={setup.stack?.id ?? null} />}
        </div>
      )}
      <SetupStatus state={state} setup={setup} />
      <p className="note">{copy.setup.noApproval}</p>
      <SetupStartupVisibilitySection projectId={setup.projectId} />
      <SetupDeleteSection projectId={setup.projectId} />
    </>
  );
}

const STARTUP_VISIBILITY_OPTIONS = [
  { value: "remember", label: STARTUP_VISIBILITY_LABELS.remember, detail: "Each person's last show/hide state" },
  { value: "visible", label: STARTUP_VISIBILITY_LABELS.visible, detail: "Shown on every page load" },
  { value: "hidden", label: STARTUP_VISIBILITY_LABELS.hidden, detail: "Nothing shown until ⌘\\ or Ctrl+\\" },
] as const;

/** Project-wide default Critiqs startup visibility in Project setup, for project owners. */
function SetupStartupVisibilitySection({ projectId }: { projectId: string }) {
  const backend = useBackend();
  const project = backend.useProject(backend.startupVisibility ? projectId : null);
  const labelId = useId();
  const [saving, setSaving] = useState<StartupVisibility | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (toast === null) return;
    const timer = window.setTimeout(() => setToast(null), 4000);
    return () => window.clearTimeout(timer);
  }, [toast]);
  if (!backend.startupVisibility || project.status !== "ready" || !project.data.isOwner || project.data.startupVisibility === undefined) return null;
  const value = saving ?? project.data.startupVisibility;
  const choose = async (next: StartupVisibility) => {
    setSaving(next);
    setError(null);
    setToast(null);
    try {
      await backend.setStartupVisibility(project.data._id, next);
      setToast(copy.setup.startupVisibilitySaved(STARTUP_VISIBILITY_LABELS[next]));
    } catch (failure) {
      setError(failureMessage(failure, copy.setup.startupVisibilityFailed));
    } finally {
      setSaving(null);
    }
  };
  return (
    <section className="setup-setting" aria-labelledby={labelId}>
      <h2 id={labelId}>{copy.setup.startupVisibilityTitle}</h2>
      <p className="note">{copy.setup.startupVisibilityNote}</p>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <Select
        value={value}
        options={STARTUP_VISIBILITY_OPTIONS}
        labelledBy={labelId}
        disabled={saving !== null}
        onChange={(next) => void choose(next as StartupVisibility)}
      />
      <div className="workspace-toast-region" role="status" aria-live="polite">
        {toast !== null && (
          <div className="workspace-toast">
            <span className="workspace-toast-text">{toast}</span>
          </div>
        )}
      </div>
    </section>
  );
}

/** Small danger section at the bottom of Project setup for project owners. */
function SetupDeleteSection({ projectId }: { projectId: string }) {
  const backend = useBackend();
  const project = backend.useProject(backend.projectDeletion ? projectId : null);
  const button = useRef<HTMLButtonElement>(null);
  const [deleting, setDeleting] = useState(false);
  if (!backend.projectDeletion || project.status !== "ready" || !project.data.isOwner) return null;
  return (
    <section className="setup-danger" aria-label={copy.setup.deleteSectionTitle}>
      <h2>{copy.setup.deleteSectionTitle}</h2>
      <p className="note">{copy.setup.deleteSectionNote}</p>
      <button ref={button} type="button" className="btn danger" onClick={() => setDeleting(true)}>
        {copy.setup.deleteButton}
      </button>
      {deleting && (
        <DeleteProjectDialog
          project={project.data}
          returnFocus={button.current}
          onClose={() => setDeleting(false)}
          onDeleted={({ purgeAfter }) => {
            stashDeletedToast({ projectId: project.data._id, name: project.data.name, purgeAfter });
            window.location.assign("/projects");
          }}
        />
      )}
    </section>
  );
}

/**
 * Whether Critiqs has loaded on the prototype yet, live. The project's owners
 * also see its setup emails: "Waiting for install", who they went to and
 * when, or Not sent.
 */
function SetupStatus({ state, setup }: { state: QueryState<SetupInfo>; setup: SetupInfo }) {
  // Only the project's owners can read its sends; anyone else gets an error here, and sees no list.
  const backend = useBackend();
  const sends = backend.useDeveloperSends(setup.projectId);
  const waiting = sends.status === "ready" ? waitingForInstall(sends.data) : null;
  const host = setup.address === null ? null : setup.address.replace(/^https?:\/\//, "").replace(/\/$/, "");
  return (
    <>
      <ConnectionStatus setup={state} host={host} waiting={waiting ?? undefined} waitingNote={waiting === null ? copy.connection.setupWaiting : undefined} />
      <SendList sends={sends} resend={backend.developerResends ? (email) => backend.sendDeveloperSetup(setup.projectId, [email], true) : undefined} />
    </>
  );
}

import { type FormEvent, type Ref, useState } from "react";
import type { CardSend } from "../card-protocol.ts";
import type { SignInFailure, SignInHandle } from "../overlay-protocol.ts";
import { problemOf } from "../overlay/WorkerSession.ts";

export type SignInStep =
  | { name: "email" }
  | { name: "code"; handle: SignInHandle; email: string; developmentCode?: string }
  | { name: "name"; handle: SignInHandle };
type Step = SignInStep;

/** A failure that needs a new attempt, from the email step. */
const RESTARTS = new Set(["expired", "locked", "too-many-codes"]);

/**
 * Signing in to Critiqs, with no popup: an email address, the code sent to
 * it, and on a first sign-in a display name. Drawn in Critiqs's sign-in page
 * (`signin.html`), which the extension frames in Critiqs's card on the
 * reviewed page, or in the Critiqs window: an extension page either way, so
 * the reviewed page can't see what is typed here. Every request goes through
 * the extension's worker, which keeps the sign-in attempt; this card holds
 * only an opaque handle for it.
 */
export function SignInCard({
  send,
  onSignedIn,
  fieldRef,
  onClose,
  initial = { name: "email" },
}: {
  send: CardSend;
  onSignedIn: () => void;
  /** The step's own field (email, code or name), for the sign-in page to put the caret in. */
  fieldRef?: Ref<HTMLInputElement>;
  onClose?: () => void;
  /** Where to start: the code step, when the tab's sign-in was under way before this card was drawn. */
  initial?: Step;
}) {
  const [step, setStep] = useState<Step>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [emailText, setEmailText] = useState("");
  const [codeText, setCodeText] = useState("");
  const [nameText, setNameText] = useState("");

  /** Runs one step; a failure says why, and one that needs a new attempt goes back to the email. */
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      const answer = await work();
      if (isFailure(answer)) {
        if (RESTARTS.has(answer.code)) setStep({ name: "email" });
        setError(failureText(answer));
        return;
      }
      const problem = problemOf(answer);
      if (problem !== null) {
        // The worker no longer holds this attempt: start again from the email.
        setStep({ name: "email" });
        setError(problem);
      }
    } finally {
      setBusy(false);
    }
  };
  const submit = (work: () => Promise<unknown>) => (event: FormEvent) => {
    event.preventDefault();
    if (!busy) void run(work);
  };
  const sendCode = async (address: string, again?: SignInHandle) => {
    const answer = await send({ type: "critiqs:sign-in/email", email: address, ...(again === undefined ? {} : { again }) });
    if (answer !== null && "handle" in answer) {
      setCodeText("");
      setStep({ name: "code", handle: answer.handle, email: answer.email, ...(answer.developmentCode === undefined ? {} : { developmentCode: answer.developmentCode }) });
    }
    return answer;
  };
  const finished = (answer: unknown, handle: SignInHandle) => {
    const status = (answer as { status?: unknown } | null)?.status;
    if (status === "needs-name") setStep({ name: "name", handle });
    else if (status === "signed-in") onSignedIn();
    return answer;
  };

  const close = onClose === undefined ? null : (
    <button type="button" className="btn ghost small xt-close" onClick={onClose}>
      Not now
    </button>
  );

  if (step.name === "email") {
    return (
      <section className="xt-card" aria-label="Sign in to Critiqs">
        <h1>Sign in to Critiqs</h1>
        <p className="xt-line">We'll email you a code.</p>
        <form onSubmit={submit(() => sendCode(emailText.trim()))}>
          <label>
            Email
            <input
              ref={fieldRef}
              value={emailText}
              onChange={(event) => setEmailText(event.target.value)}
              className="field"
              type="email"
              spellCheck={false}
              autoCapitalize="none"
              name="email"
              autoComplete="email"
              required
              autoFocus
            />
          </label>
          {error !== null && <p className="error" role="alert">{error}</p>}
          <div className="ds-actions">
            {close}
            <button type="submit" className="btn primary" disabled={busy}>Send code</button>
          </div>
        </form>
      </section>
    );
  }

  if (step.name === "code") {
    return (
      <section className="xt-card" aria-label="Check your email">
        <h1>Check your email</h1>
        <p className="xt-line">Enter the code we sent to {step.email}.</p>
        <form onSubmit={submit(async () => finished(await send({ type: "critiqs:sign-in/code", handle: step.handle, code: codeText.trim() }), step.handle))}>
          <label>
            Code
            <input ref={fieldRef} value={codeText} onChange={(event) => setCodeText(event.target.value)} key={step.handle + (step.developmentCode ?? "")} className="field" name="code" inputMode="numeric" autoComplete="one-time-code" required autoFocus />
          </label>
          {step.developmentCode !== undefined && <p className="note">Development code: {step.developmentCode}</p>}
          {error !== null && <p className="error" role="alert">{error}</p>}
          <div className="ds-actions">
            <button type="submit" className="btn primary" disabled={busy}>Continue</button>
          </div>
        </form>
        <div className="xt-quiet">
          <button type="button" className="btn ghost" disabled={busy} onClick={() => void run(() => sendCode(step.email, step.handle))}>Send a new code</button>
          <button type="button" className="btn ghost" disabled={busy} onClick={() => (setError(null), setStep({ name: "email" }))}>Use another email</button>
        </div>
      </section>
    );
  }

  return (
    <section className="xt-card" aria-label="Choose your name">
      <h1>Choose your name</h1>
      <p className="xt-line">People see it beside your comments.</p>
      <form onSubmit={submit(async () => finished(await send({ type: "critiqs:sign-in/name", handle: step.handle, name: nameText.trim() }), step.handle))}>
        <label>
          Name
          <input ref={fieldRef} value={nameText} onChange={(event) => setNameText(event.target.value)} className="field" name="name" autoComplete="name" maxLength={60} required autoFocus />
        </label>
        {error !== null && <p className="error" role="alert">{error}</p>}
        <div className="ds-actions">
          <button type="submit" className="btn primary" disabled={busy}>Continue</button>
        </div>
      </form>
    </section>
  );
}

function isFailure(answer: unknown): answer is SignInFailure {
  return typeof answer === "object" && answer !== null && (answer as { status?: unknown }).status === "failed";
}

/** The card's sentence for a failed step, as the sign-in service explains it. */
export function failureText(failure: SignInFailure): string {
  if (failure.code === "wrong-code" && failure.guessesLeft !== undefined) return `That code isn't right. ${failure.guessesLeft === 1 ? "1 try" : `${failure.guessesLeft} tries`} left.`;
  if (failure.code === "rate-limited" && failure.retryAfter !== undefined) return `Too many tries. Wait ${Math.ceil(failure.retryAfter / 60)} min and try again.`;
  return failure.message;
}

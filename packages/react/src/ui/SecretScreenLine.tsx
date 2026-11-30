import type { useSecretScreen } from "../secrets.ts";

/**
 * Under a dialog whose key or token screen the surface draws elsewhere (the
 * browser extension's window): while that screen is open, where to finish and
 * a way to bring it forward; if it couldn't open, why.
 */
export function SecretScreenLine({ secret, onShow }: { secret: ReturnType<typeof useSecretScreen>; onShow: () => void }) {
  if (secret === null) return null;
  if (secret.failure !== null) {
    return (
      <p className="error" role="alert">
        {secret.failure}
      </p>
    );
  }
  if (!secret.waiting) return null;
  return (
    <div className="warning row between" role="status">
      <span>Finish in the Critiqs window. Critiqs never asks for a key on the page itself.</span>
      <button type="button" className="btn small" onClick={onShow}>
        Show the window
      </button>
    </div>
  );
}

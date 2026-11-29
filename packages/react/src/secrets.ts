import type { TrackerId } from "@critiqs/core";
import { createContext, useContext, useEffect, useRef, useState } from "react";

/**
 * Screens that take a key or token: an AI provider's API key, or a tracker's
 * API key or personal access token. Installed, they are pages of their
 * dialogs, as always. Where Critiqs is drawn inside a page it doesn't trust,
 * such as the browser extension's, that page's scripts could see what is
 * typed there, so the surface draws these screens somewhere the page can't
 * reach (the extension's own window) through `SecretScreens`. Everything else
 * in those dialogs stays where it is.
 *
 * A new field that takes a credential belongs on one of these screens:
 * `test/secret-fields.test.ts` fails for one drawn anywhere else.
 */
export type SecretScreen =
  /** Your AI's own-key steps. */
  | { kind: "your-ai-key" }
  /** Tags and AI's own-key steps for a project. */
  | { kind: "project-ai-key"; projectId: string }
  /** Your trackers' token page for one tracker. */
  | { kind: "tracker-token"; tracker: TrackerId };

/** How a secret screen ended: saved, left without saving, or it couldn't be shown at all. */
export type SecretOutcome = "saved" | "closed" | "unavailable";

export interface SecretScreens {
  /** Draws the screen somewhere the page can't see; resolves when the person saves or leaves it. Asked again, shows it again. */
  open(screen: SecretScreen): Promise<SecretOutcome>;
}

/** The surface's secret screens; null when Critiqs is installed, where the dialogs show these screens themselves. */
export const SecretScreensContext = createContext<SecretScreens | null>(null);

/** What the dialog says when the surface couldn't show the screen. */
export const SECRET_SCREEN_UNAVAILABLE = "Critiqs couldn't open its window. Set this up on critiqs.app instead.";

/**
 * A dialog's use of the secret screens: null when installed. `open` shows the
 * screen and marks the dialog as waiting until it ends; `saved` runs when the
 * person saved there (the dialog's live query already shows the result).
 */
export function useSecretScreen(saved: () => void): { open(screen: SecretScreen): void; waiting: boolean; failure: string | null } | null {
  const screens = useContext(SecretScreensContext);
  const [waiting, setWaiting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // Only the latest request's ending counts; a dialog that closed hears nothing.
  const latest = useRef(0);
  const onSaved = useRef(saved);
  onSaved.current = saved;
  useEffect(
    () => () => {
      latest.current = -1;
    },
    [],
  );
  if (screens === null) return null;
  return {
    waiting,
    failure,
    open(screen) {
      const asked = ++latest.current;
      setWaiting(true);
      setFailure(null);
      void screens.open(screen).then(
        (outcome) => {
          if (asked !== latest.current) return;
          setWaiting(false);
          if (outcome === "saved") onSaved.current();
          else if (outcome === "unavailable") setFailure(SECRET_SCREEN_UNAVAILABLE);
        },
        () => {
          if (asked !== latest.current) return;
          setWaiting(false);
          setFailure(SECRET_SCREEN_UNAVAILABLE);
        },
      );
    },
  };
}

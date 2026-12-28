import { STARTUP_VISIBILITY_LABELS } from "@critiqs/core";

/** Install commands joined into the one line people paste into a terminal. */
export function oneCommand(commands: readonly string[]): string {
  return commands.join(" && ");
}

/** Options for the project-wide default Critiqs startup visibility selector. */
export const STARTUP_VISIBILITY_OPTIONS = [
  { value: "remember", label: STARTUP_VISIBILITY_LABELS.remember, detail: "Each person's last show/hide state" },
  { value: "visible", label: STARTUP_VISIBILITY_LABELS.visible, detail: "Shown on every page load" },
  { value: "hidden", label: STARTUP_VISIBILITY_LABELS.hidden, detail: "Nothing shown until ⌘\\ or Ctrl+\\" },
] as const;

/**
 * Whether this browser has the Critiqs extension: `present`, `absent`, or
 * `unknown` while the website can't tell or is still asking. Opening a site
 * counts only `present` as having it.
 *
 * Not built yet: the website can't ask the extension until the extension
 * answers websites it names (`externally_connectable`), so this says
 * `unknown`.
 */
export function useExtensionPresence(): "present" | "absent" | "unknown" {
  return "unknown";
}

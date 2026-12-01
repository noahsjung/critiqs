import { isPrivateHost } from "./local-host.ts";

/**
 * Where a comment was left, as the panel groups it: every address on this
 * computer or a private network is one site, `"local"`; every shared build
 * (`critiqs share`) is one site, `"builds"`, since each share of the same app
 * gets a new address; anything else is its exact origin, such as
 * `https://qa.acme.com`.
 */
export type SiteKey = "local" | "builds" | `${"http" | "https"}://${string}`;

/**
 * Where a shared build's pages are said to be, in threads, exports and
 * anything else that keeps a page's address: `https://<publicId>.build.invalid`.
 * `.invalid` never resolves (RFC 2606), so the address names the build
 * without being one anybody can open, and it never carries the review link's
 * key or a frame host.
 */
export const BUILD_ORIGIN_SUFFIX = ".build.invalid";

/** Whether an origin is a shared build's (`https://<publicId>.build.invalid`). */
export function isBuildOrigin(origin: string): boolean {
  return /^https:\/\/b[a-z2-7]{20}\.build\.invalid$/.test(origin);
}

/**
 * The site a saved page address belongs to. Null when it can't be read, or
 * isn't a web page: such a thread counts as the current site, so a bad
 * address never hides a comment.
 */
export function siteKeyOf(pageUrl: string): SiteKey | null {
  let url: URL;
  try {
    url = new URL(pageUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (isPrivateHost(url.hostname)) return "local";
  if (isBuildOrigin(url.origin)) return "builds";
  // A host written with its final dot is the same site.
  if (url.hostname.endsWith(".")) url.hostname = url.hostname.slice(0, -1);
  return url.origin as SiteKey;
}

/** Whether a comment left on `site` belongs to another site than `current`; an unknown address on either side counts as the same site. */
export function isOtherSite(site: SiteKey | null, current: SiteKey | null): boolean {
  return site !== null && current !== null && site !== current;
}

/** How a site is named: the owners' name for it, else "Local" for local addresses, "Shared builds" for shared builds, else its host. */
export function siteLabel(key: SiteKey, names?: ReadonlyMap<string, string>): string {
  if (key === "local") return "Local";
  if (key === "builds") return "Shared builds";
  return names?.get(key) ?? new URL(key).host;
}

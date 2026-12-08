import { canonicalOrigin, hostOf, isHostWithin } from "./host.ts";
import { buildLink } from "./links.ts";
import { isPrivateHost } from "./local-host.ts";

/**
 * Where a comment was left, as the panel groups it: every address on this
 * computer or a private network is one site, `"local"`; every shared build
 * (`critiqs share`) is one site, `"builds"`, since each share of the same app
 * gets a new address; anything else is its exact origin, such as
 * `https://qa.acme.com` (`siteKeyOf`), or, where the project's sites say a
 * `www.` host and the bare host are one site, that site's (`siteKeyIn`).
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
 * Which hosts are public suffixes, names under which unrelated people get
 * their own sites (`isPublicSuffix`): `www.` before one names a site of its
 * own, not the suffix's.
 */
export type PublicSuffixRule = (host: string) => boolean;

/**
 * A host as its site knows it: lowercase, without a final dot, and without a
 * leading `www.`, so `acme.com`, `www.acme.com` and `acme.com.` are one site.
 * `www.` stays when the rest is a public suffix by `publicSuffix`, since
 * `www.github.io` and `github.io` belong to different people.
 */
export function siteHost(hostname: string, publicSuffix: PublicSuffixRule): string {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  const rest = host.replace(/^www\./, "");
  return rest !== host && !publicSuffix(rest) ? rest : host;
}

/**
 * The site a saved page address belongs to, by its exact origin. Null when it
 * can't be read, or isn't a web page: such a thread counts as the current
 * site, so a bad address never hides a comment. Whether `www.acme.com` and
 * `acme.com` are one site is the server's to say (`siteKeyIn`), as only it
 * carries the public-suffix list that decides it.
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
  // A host written with its final dot is the same site.
  const origin = canonicalOrigin(url);
  return isBuildOrigin(origin) ? "builds" : (origin as SiteKey);
}

/**
 * A site as the server describes it (`ProjectSite`, `ProjectAddressEntry`):
 * the origin it opens at and every origin form it covers. A backend from
 * before `forms` sends none: then the site is its origin alone.
 */
export interface SiteForms {
  origin: string;
  forms?: readonly string[];
}

/**
 * The site a page address is on, as a project's sites say (`SiteForms`): the
 * first site that covers its exact origin (`siteKeyOf`), keyed by the origin
 * that site opens at, so `www.acme.com` and `acme.com` share a key only when
 * the server lists them as one site. An origin no site covers, and everything
 * for someone who gets no sites (`sites` null), keys by its exact origin.
 */
export function siteKeyIn(pageUrl: string, sites: readonly SiteForms[] | null | undefined): SiteKey | null {
  const exact = siteKeyOf(pageUrl);
  if (exact === null || exact === "local" || exact === "builds") return exact;
  const site = sites?.find((candidate) => candidate.origin === exact || (candidate.forms?.includes(exact) ?? false));
  return site === undefined ? exact : (siteKeyOf(site.origin) ?? exact);
}

/** Whether `site` is a public web site (an https origin): not local addresses, shared builds, or plain http. */
export function isWebSite(site: SiteKey | null): site is `https://${string}` {
  return site !== null && site.startsWith("https://");
}

/** Whether a comment left on `site` belongs to another site than `current`; an unknown address on either side counts as the same site. */
export function isOtherSite(site: SiteKey | null, current: SiteKey | null): boolean {
  return site !== null && current !== null && site !== current;
}

/** How a site is named: the owners' name for it (`names`, by site key), else "Local" for local addresses, "Shared builds" for shared builds, else its host. */
export function siteLabel(key: SiteKey, names?: ReadonlyMap<string, string>): string {
  if (key === "local") return "Local";
  if (key === "builds") return "Shared builds";
  return names?.get(key) ?? new URL(key).host;
}

/**
 * A deep link to reopen `threadId` on the original site where it was left,
 * when `pageUrl` is a real web address (http or https, not local/private or a
 * shared `.build.invalid` build). Null when the original address can't be opened.
 */
export function originalSiteLink(pageUrl: string, threadId: string): string | null {
  const site = siteKeyOf(pageUrl);
  if (site === null || site === "local" || site === "builds") return null;
  let url: URL;
  try {
    url = new URL(pageUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = hostOf(url);
  if (host === null || isHostWithin(host, "build.invalid")) return null;
  return buildLink(url.origin, pageUrl, { threadId, messageId: null });
}

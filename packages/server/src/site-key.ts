import { isPublicSuffix, type SiteKey, siteHost, siteKeyOf } from "@critiqs/core";

// What a site is, decided here and nowhere else: a page address's exact
// origin (`siteKeyOf`), with a `www.` host and the bare host as one site,
// unless the bare host is a public suffix (`isPublicSuffix`), under which
// unrelated people get their own sites, so `www.github.io` and `github.io`
// stay apart. Clients get the answer as each site's `forms` (`projects:sites`,
// `projects:addressEntries`) and never carry the public-suffix list.

/** The site a page address is on, by the rule above; null when it can be none (`siteKeyOf`). */
export function siteOf(pageUrl: string): SiteKey | null {
  const exact = siteKeyOf(pageUrl);
  if (exact === null || exact === "local" || exact === "builds") return exact;
  const url = new URL(exact);
  url.hostname = siteHost(url.hostname, isPublicSuffix);
  return url.origin as SiteKey;
}

/**
 * Every origin on `origin`'s site, `origin` first when it is one of them:
 * exactly the origins whose site (`siteOf`) is that site, so each origin is
 * on one site's forms and no two sites share one. A site key's host and its
 * `www.` form are the only candidates, as `siteOf` drops one `www.` at most:
 * `acme.com` covers `acme.com` and `www.acme.com`; `www.www.acme.com`'s site
 * (key `www.acme.com`) covers `www.www.acme.com` alone, as `www.acme.com` is
 * `acme.com`'s; `github.io` covers itself alone, as `www.github.io` is a site
 * of its own.
 */
export function siteForms(origin: string): string[] {
  const site = siteOf(origin);
  if (site === null || site === "local" || site === "builds") return [origin];
  const forms = formsOfSite(site);
  const exact = siteKeyOf(origin);
  return [...forms.filter((form) => form === exact), ...forms.filter((form) => form !== exact)];
}

/**
 * The origins on the site whose key is `site` (as `siteOf` gives it, never an
 * origin to resolve again): `www.acme.com`, the key of `www.www.acme.com`'s
 * site, covers `www.www.acme.com` alone, where `siteForms("https://www.acme.com")`
 * would answer for `acme.com`'s site.
 */
export function formsOfSite(site: SiteKey): string[] {
  if (site === "local" || site === "builds") return [site];
  const url = new URL(site);
  return [site, `${url.protocol}//www.${url.host}`].filter((form) => siteOf(form) === site);
}

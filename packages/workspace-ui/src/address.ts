import { canonicalOrigin, isLocalAddress, isPrivateHost } from "@critiqs/core";

/**
 * A pasted prototype link, and how it can be reviewed: `live` through a
 * review link (public https:// on the usual port), `local` only on the
 * person's computer or network, `insecure` public but not https:// on the
 * usual port, which a review link refuses.
 */
export interface ReviewTarget {
  url: URL;
  kind: "live" | "local" | "insecure";
}

/**
 * The address to check from what the person typed, with `https://` added to
 * a bare host (`http://` for one on this computer or a private network,
 * except Tailscale's `*.ts.net`), or null when it isn't an http or https
 * address without a username or password.
 */
export function addressToCheck(text: string): URL | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  let candidate = trimmed;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    const host = trimmed.split(/[/?#]/, 1)[0]!.replace(/:\d+$/, "");
    // Tailscale serves *.ts.net names over HTTPS, so they get https:// as public hosts do.
    candidate = `${isPrivateHost(host) && !/\.ts\.net\.?$/i.test(host) ? "http" : "https"}://${trimmed}`;
  }
  try {
    const url = new URL(candidate);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username !== "" || url.password !== "" || url.hostname === "") return null;
    // Browsers differ on what a host may hold: Chrome keeps a space as %20. A host is letters, digits, dots, and hyphens (IDNs arrive as xn--), or an IP literal.
    if (!/^([a-z0-9-]+\.)*[a-z0-9-]+\.?$|^\[[0-9a-f:.]+\]$/i.test(url.hostname)) return null;
    // A host needs a dot, or must be one on this computer or a private network: "hello" is a typo, not a prototype.
    if (!url.hostname.includes(".") && !url.hostname.includes(":") && !isPrivateHost(url.hostname)) return null;
    return url;
  } catch {
    return null;
  }
}

/**
 * The origin of an address as the server compares origins
 * (`canonicalOrigin`: lowercase, no default port, no final dot), or null for
 * none or one that doesn't parse.
 */
export function originOf(address: string | null): string | null {
  if (address === null) return null;
  try {
    return canonicalOrigin(new URL(address));
  } catch {
    return null;
  }
}

/** The host of a saved review address, for a row; null for none or one that doesn't parse. */
export function hostOf(address: string | null): string | null {
  if (address === null) return null;
  try {
    return new URL(address).host;
  } catch {
    return null;
  }
}

/** The host to show for the prototype: what's typed, without https:// or a trailing slash. */
export function shownHost(text: string): string {
  return text.trim().replace(/^https?:\/\//i, "").replace(/\/$/, "");
}

/** The link as typed, with `https://` added to a bare host (as onboarding does); null when it isn't a web address. */
export function parseReviewTarget(text: string): ReviewTarget | null {
  const url = addressToCheck(text);
  if (url === null) return null;
  // isLocalAddress covers localhost, private IPs, single-label hosts, and .local, .internal, .ts.net names.
  if (isLocalAddress(url)) return { url, kind: "local" };
  if (url.protocol !== "https:" || url.port !== "") return { url, kind: "insecure" };
  return { url, kind: "live" };
}

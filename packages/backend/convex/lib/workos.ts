// Enterprise sign-in (SSO) through WorkOS, on Critiqs Cloud only.
//
// The operator turns it on for a deployment by setting WORKOS_API_KEY and
// WORKOS_CLIENT_ID. Without both, nothing here contacts WorkOS, `/critiqs/config`
// doesn't report `sso`, and every address signs in with an email code, even on
// an organization's enforced domains. With both, an address on a domain an
// organization claimed (sso.ts) signs in through that organization's identity
// provider instead, while its SSO is enabled.
//
// Only Web standards (fetch, URL, URLSearchParams) are used, so the package's
// bundle needs nothing new.

import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { isLoopback } from "./origins";

export const DEFAULT_WORKOS_API_BASE = "https://api.workos.com";

export interface WorkosConfig {
  apiKey: string;
  clientId: string;
  /** The API's origin: WorkOS's own, or `WORKOS_API_BASE` for tests. */
  apiBase: string;
}

/** The deployment's WorkOS credentials, or null while either is unset. */
export function workosConfig(): WorkosConfig | null {
  const apiKey = process.env.WORKOS_API_KEY ?? "";
  const clientId = process.env.WORKOS_CLIENT_ID ?? "";
  if (apiKey === "" || clientId === "") return null;
  const apiBase = apiOrigin(process.env.WORKOS_API_BASE);
  if (apiBase === null) {
    console.error("WORKOS_API_BASE isn't an https address (or http on this computer), so enterprise SSO is off.");
    return null;
  }
  return { apiKey, clientId, apiBase };
}

function apiOrigin(value: string | undefined): string | null {
  if (value === undefined || value === "") return DEFAULT_WORKOS_API_BASE;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || (url.protocol === "http:" && isLoopback(url.hostname)) ? url.origin : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Domains

/** Free mail providers, which no organization may claim. */
export const CONSUMER_DOMAINS: ReadonlySet<string> = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "yahoo.com",
  "icloud.com", "me.com", "proton.me", "protonmail.com", "aol.com",
]);

/** A hostname of letters, digits and hyphens with a letter top-level label: no IP addresses, wildcards, ports or paths. */
const HOSTNAME = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

/** A domain as typed, trimmed and lowercased; null when it isn't a hostname or is a free mail provider. */
export function normalizeDomain(value: string): string | null {
  const domain = value.trim().toLowerCase();
  return HOSTNAME.test(domain) && !CONSUMER_DOMAINS.has(domain) ? domain : null;
}

/**
 * The domain of a normalized email address, without the trailing dots of a
 * fully qualified name, so `alice@acme.com.` falls under `acme.com`'s SSO.
 */
export function emailDomain(email: string): string {
  return email.slice(email.lastIndexOf("@") + 1).replace(/\.+$/, "");
}

/**
 * The organization's SSO settings for an address's exact domain, when WorkOS is
 * configured and that organization has SSO enabled; null otherwise. Reads
 * nothing while WorkOS isn't configured.
 */
export async function enabledSso(ctx: Pick<QueryCtx, "db">, domain: string): Promise<Doc<"ssoSettings"> | null> {
  if (workosConfig() === null) return null;
  const claimed = await ctx.db.query("ssoDomains").withIndex("by_domain", (q) => q.eq("domain", domain)).unique();
  if (claimed === null) return null;
  const sso = await ssoSettingsOf(ctx, claimed.organizationId);
  return sso?.enabled === true ? sso : null;
}

/** Whether an address must sign in through its organization's SSO rather than with an email code. */
export async function ssoRequired(ctx: Pick<QueryCtx, "db">, email: string): Promise<boolean> {
  return (await enabledSso(ctx, emailDomain(email)))?.enforced === true;
}

export async function ssoSettingsOf(ctx: Pick<QueryCtx, "db">, organizationId: Id<"organizations">) {
  return await ctx.db.query("ssoSettings").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).unique();
}

// ---------------------------------------------------------------------------
// WorkOS's API

/**
 * Where the sign-in window goes to sign in with the organization's identity
 * provider: its connection when the settings name one, otherwise the
 * organization. Carries no address, attempt key or cookie.
 */
export function authorizationUrl(
  config: WorkosConfig,
  { redirectUri, state, organization, connection }: { redirectUri: string; state: string; organization: string; connection: string | null },
): string {
  const url = new URL("/sso/authorize", config.apiBase);
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", state);
  if (connection === null) url.searchParams.set("organization", organization);
  else url.searchParams.set("connection", connection);
  return url.href;
}

/** What Critiqs reads of a WorkOS profile, each field null when absent or not a string. */
export interface WorkosProfile {
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  organizationId: string | null;
  connectionId: string | null;
}

/** Exchanges an authorization code for the signed-in person's profile; null when WorkOS refuses it or answers unexpectedly. */
export async function exchangeCode(config: WorkosConfig, code: string): Promise<WorkosProfile | null> {
  let response: Response;
  try {
    response = await fetch(new URL("/sso/token", config.apiBase), {
      method: "POST",
      // The request carries the API key; a redirect is an unexpected answer, not somewhere to send it.
      redirect: "error",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.apiKey,
        grant_type: "authorization_code",
        code,
      }).toString(),
    });
  } catch (error) {
    console.error("WorkOS couldn't be reached to finish an SSO sign-in:", error instanceof Error ? error.message : String(error));
    return null;
  }
  if (!response.ok) {
    console.warn(`WorkOS refused an SSO authorization code (${response.status}).`);
    return null;
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return null;
  }
  const profile = (body as { profile?: unknown } | null)?.profile;
  if (typeof profile !== "object" || profile === null) return null;
  const text = (name: string) => {
    const value = (profile as Record<string, unknown>)[name];
    return typeof value === "string" ? value.slice(0, 300) : null;
  };
  return {
    email: text("email"),
    firstName: text("first_name"),
    lastName: text("last_name"),
    organizationId: text("organization_id"),
    connectionId: text("connection_id"),
  };
}

export type PortalIntent = "sso" | "dsync";

/** A one-time link to WorkOS's Admin Portal, where an organization's IT admin sets up its connection. */
export async function generatePortalLink(
  config: WorkosConfig,
  { organization, intent, returnUrl }: { organization: string; intent: PortalIntent; returnUrl: string | null },
): Promise<string> {
  const response = await fetch(new URL("/portal/generate_link", config.apiBase), {
    method: "POST",
    redirect: "error",
    headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ organization, intent, ...(returnUrl === null ? {} : { return_url: returnUrl }) }),
  });
  if (!response.ok) throw new Error(`WorkOS refused to create an Admin Portal link (${response.status}).`);
  const link = ((await response.json()) as { link?: unknown } | null)?.link;
  if (typeof link !== "string" || !link.startsWith("https://")) throw new Error("WorkOS answered without an Admin Portal link.");
  return link;
}

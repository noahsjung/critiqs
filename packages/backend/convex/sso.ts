import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, mutation, query, type QueryCtx } from "./_generated/server";
import { isLoopback, isPanelOrigin } from "./lib/origins";
import { generatePortalLink, normalizeDomain, ssoSettingsOf, workosConfig } from "./lib/workos";

// An organization's enterprise SSO (Okta, other SAML or OIDC providers) through
// WorkOS, on Critiqs Cloud. The operator sets it up with `configure` once the
// customer has a WorkOS organization, since claiming a domain decides how
// everyone at that company signs in. The organization's admins then read it,
// turn it on and off, and open WorkOS's Admin Portal to connect their identity
// provider. Sign-in itself is in signIn.ts and http.ts (`/auth/sso/callback`).

/** WorkOS's IDs: `org_…` and `conn_…`. */
const WORKOS_ID = /^[a-z]+_[A-Za-z0-9_]{1,100}$/;
const MAX_DOMAINS = 50;

const NOT_CONFIGURED = "Enterprise SSO is not configured for this organization.";

/**
 * Sets up or replaces an organization's SSO, for the operator:
 * `npx convex run sso:configure '{"organizationId":"…","domains":["acme.com"],"workosOrganizationId":"org_…","enabled":false}'`.
 * Each domain is matched exactly (list subdomains separately), must be a
 * hostname, can't be a free mail provider, and can't belong to another
 * organization. Domains left out are released. Nothing changes when any is refused.
 */
export const configure = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    domains: v.array(v.string()),
    workosOrganizationId: v.string(),
    workosConnectionId: v.optional(v.string()),
    enabled: v.boolean(),
    enforced: v.optional(v.boolean()),
  },
  handler: async (ctx, { organizationId, domains: typed, workosOrganizationId, workosConnectionId, enabled, enforced = false }) => {
    if ((await ctx.db.get(organizationId)) === null) invalid("That organization doesn't exist.");
    if (!WORKOS_ID.test(workosOrganizationId) || !workosOrganizationId.startsWith("org_")) invalid("Use the WorkOS organization ID, org_….");
    if (workosConnectionId !== undefined && (!WORKOS_ID.test(workosConnectionId) || !workosConnectionId.startsWith("conn_"))) {
      invalid("Use the WorkOS connection ID, conn_….");
    }
    if (typed.length === 0 || typed.length > MAX_DOMAINS) invalid(`List 1 to ${MAX_DOMAINS} domains.`);
    const domains = new Set<string>();
    for (const value of typed) {
      const domain = normalizeDomain(value);
      if (domain === null) invalid(`${value.trim().slice(0, 100)} can't be an SSO domain: use a company's own hostname, such as acme.com.`);
      domains.add(domain);
    }
    for (const domain of domains) {
      const claimed = await ctx.db.query("ssoDomains").withIndex("by_domain", (q) => q.eq("domain", domain)).unique();
      if (claimed !== null && claimed.organizationId !== organizationId) invalid(`${domain} already belongs to another organization's SSO.`);
    }

    for (const row of await domainRows(ctx, organizationId)) {
      if (!domains.delete(row.domain)) await ctx.db.delete(row._id);
    }
    for (const domain of domains) await ctx.db.insert("ssoDomains", { domain, organizationId });
    const settings = { workosOrganizationId, workosConnectionId, enabled, enforced, updatedAt: Date.now() };
    const existing = await ssoSettingsOf(ctx, organizationId);
    if (existing === null) await ctx.db.insert("ssoSettings", { organizationId, ...settings });
    else await ctx.db.patch(existing._id, settings);
  },
});

/** Removes an organization's SSO and releases its domains, for the operator: `npx convex run sso:remove '{"organizationId":"…"}'`. */
export const remove = internalMutation({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    for (const row of await domainRows(ctx, organizationId)) await ctx.db.delete(row._id);
    const existing = await ssoSettingsOf(ctx, organizationId);
    if (existing !== null) await ctx.db.delete(existing._id);
  },
});

/** The organization's SSO settings, for its admins; `sso` is null until the operator sets it up. */
export const get = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    await requireAdmin(ctx, organizationId);
    const sso = await ssoSettingsOf(ctx, organizationId);
    if (sso === null) return { configured: false as const, sso: null };
    return {
      configured: true as const,
      sso: {
        domains: (await domainRows(ctx, organizationId)).map((row) => row.domain),
        workosOrganizationId: sso.workosOrganizationId,
        workosConnectionId: sso.workosConnectionId ?? null,
        enabled: sso.enabled,
        enforced: sso.enforced,
        updatedAt: sso.updatedAt,
      },
    };
  },
});

/**
 * Turns the organization's SSO on or off (`enabled`), and whether it is the
 * only way its domains sign in (`enforced`); a setting left out stays as it
 * is. For its admins, once the operator set it up. Sign-ins already on their
 * way to the identity provider finish only while it stays on.
 */
export const setEnabled = mutation({
  args: { organizationId: v.id("organizations"), enabled: v.optional(v.boolean()), enforced: v.optional(v.boolean()) },
  handler: async (ctx, { organizationId, enabled, enforced }) => {
    await requireAdmin(ctx, organizationId);
    const sso = await ssoSettingsOf(ctx, organizationId);
    if (sso === null) throw new ConvexError({ code: "not-found", message: NOT_CONFIGURED });
    if (enabled === undefined && enforced === undefined) throw new ConvexError({ code: "invalid", message: "Choose a setting to change." });
    if (enabled === undefined && enforced === true && !sso.enabled) {
      throw new ConvexError({ code: "invalid", message: "Turn on SSO before requiring it." });
    }
    await ctx.db.patch(sso._id, {
      ...(enabled === undefined ? {} : { enabled }),
      ...(enforced === undefined ? {} : { enforced }),
      updatedAt: Date.now(),
    });
  },
});

/**
 * A one-time link to WorkOS's Admin Portal, where the organization's IT admin
 * connects its identity provider (`intent: "sso"`, the default) or directory
 * (`"dsync"`). `returnUrl`, where the portal's back link goes, must be on
 * Critiqs's website (or this computer, for a local deployment). For its admins.
 */
export const portalLink = action({
  args: {
    organizationId: v.id("organizations"),
    intent: v.optional(v.union(v.literal("sso"), v.literal("dsync"))),
    returnUrl: v.optional(v.string()),
  },
  handler: async (ctx, { organizationId, intent = "sso", returnUrl }): Promise<{ link: string }> => {
    const organization: string | null = await ctx.runQuery(internal.sso.portalOrganization, { organizationId });
    const config = workosConfig();
    if (config === null) throw new ConvexError({ code: "unavailable", message: "Enterprise SSO is not configured on this deployment." });
    if (organization === null) throw new ConvexError({ code: "not-found", message: NOT_CONFIGURED });
    const back = returnUrl === undefined ? null : portalReturnUrl(returnUrl);
    if (back === null && returnUrl !== undefined) {
      throw new ConvexError({ code: "invalid", message: "The return address must be a page of Critiqs's website." });
    }
    return { link: await generatePortalLink(config, { organization, intent, returnUrl: back }) };
  },
});

/** The WorkOS organization behind an organization's SSO, for its admins; null before the operator sets it up. */
export const portalOrganization = internalQuery({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    await requireAdmin(ctx, organizationId);
    return (await ssoSettingsOf(ctx, organizationId))?.workosOrganizationId ?? null;
  },
});

/** An address on Critiqs's website, or on this computer when the deployment itself runs here; null for any other. */
function portalReturnUrl(value: string): string | null {
  if (value.length > 2000) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username !== "" || url.password !== "") return null;
  if (url.protocol === "https:" && isPanelOrigin(url.origin)) return url.href;
  const local = isLoopback(issuerHostname());
  return local && (url.protocol === "http:" || url.protocol === "https:") && isLoopback(url.hostname) ? url.href : null;
}

function issuerHostname(): string {
  try {
    return new URL(process.env.CRITIQS_AUTH_ISSUER ?? "").hostname;
  } catch {
    return "";
  }
}

async function requireAdmin(ctx: QueryCtx, organizationId: Id<"organizations">): Promise<void> {
  const identity = await ctx.auth.getUserIdentity();
  if (identity === null) throw new ConvexError({ code: "unauthenticated", message: "Sign in to manage enterprise SSO." });
  const user = await ctx.db.query("users").withIndex("by_token", (q) => q.eq("tokenIdentifier", identity.tokenIdentifier)).unique();
  const membership = user === null
    ? null
    : await ctx.db
        .query("memberships")
        .withIndex("by_organization_user", (q) => q.eq("organizationId", organizationId).eq("userId", user._id))
        .unique();
  if (membership?.role !== "admin") {
    throw new ConvexError({ code: "forbidden", message: "Only the organization's admins can manage its enterprise SSO." });
  }
}

/** The organization's SSO domains, alphabetically. */
async function domainRows(ctx: Pick<QueryCtx, "db">, organizationId: Id<"organizations">) {
  return await ctx.db.query("ssoDomains").withIndex("by_organization_domain", (q) => q.eq("organizationId", organizationId)).collect();
}

function invalid(message: string): never {
  throw new ConvexError({ code: "invalid", message });
}

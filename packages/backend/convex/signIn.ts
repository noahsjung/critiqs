import {
  countUse,
  displayName,
  EMAIL_SEND_LIMIT,
  EMAIL_SEND_WINDOW_MS,
  GLOBAL_SEND_LIMIT,
  GLOBAL_SEND_WINDOW_MS,
  MAX_CODE_SENDS,
  MAX_GUESSES,
  normalizeEmail,
  sameDigest,
} from "@critiqs/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { isPanelOrigin } from "./lib/origins";
import { type ReviewerProfile, SESSION_DAYS, SESSION_MAX_DAYS } from "./lib/tokens";
import { emailDomain, enabledSso, SOCIAL_CONNECTION_TYPES, type SocialProvider, socialProviders, ssoRequired } from "./lib/workos";

// State behind Critiqs's sign-in popup (see http.ts). Each attempt is bound to
// the browser that started it by a cookie, so a forwarded sign-in link or a
// leaked attempt key cannot finish it elsewhere. The reviewer proves they
// control an email address with a code sent to it. The popup reports back only
// to the site that opened it, and only after the reviewer allowed that site.
//
// Critiqs's own panels (lib/origins.ts) sign in with the same attempts and
// codes, as JSON (`panel: true`). Their attempt key travels in the request
// body instead of a cookie, bound to the panel's origin, and the two kinds of
// attempt never continue each other. Critiqs's own origins need no site grant.
//
// Where WorkOS is configured (lib/workos.ts), an address on a domain whose
// organization enabled SSO leaves the popup for its identity provider instead
// of receiving a code (`beginSso`, `claimSso`, `completeSso`). Where that
// organization enforces SSO, every step of email-code sign-in refuses the
// address, including codes sent before it was turned on. A sign-in the
// identity provider verified goes on only while the same organization still
// has SSO enabled for the address's domain (`signInStillAllowed`).
//
// The popup can also sign in with a social provider WorkOS offers (Google,
// Microsoft, Apple; `beginSocial`, `claimSso`, `completeSocial`). A provider's
// word about an address proves nothing (Microsoft's lets an account name any
// address), so a social account is known by the provider's own ID for the
// person, never by address. The first time an account signs in, a code goes to
// the address it reported, as for an email sign-in, and the matching code
// connects the account to that address's reviewer (`socialIdentities`). From
// then on the account signs that reviewer in without a code. Either way the
// attempt is treated as an email code's: an organization that enforces SSO for
// the address refuses it, at the callback and at every later step.

/** Which kind of attempt a step continues: a popup's (default) or a panel's. */
const panelArg = { panel: v.optional(v.boolean()) };

/** How long a sign-in window stays usable, long enough for a few codes. */
export const ATTEMPT_MINUTES = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const CLEANUP_BATCH = 500;
// Limits on starting a sign-in. Every start counts toward the deployment's
// ceiling. A popup start, from any site, Critiqs's own included, also shares
// that site's allowance a minute: it starts before an address is known.
// A panel start comes only from Critiqs's own origins (its website and
// extension), which serve all of Critiqs's users and whose origin a script
// can claim, so a shared allowance would let anyone lock everyone out. A panel
// starts with an email address instead, and is refused while that address
// can't receive another code (EMAIL_SEND_LIMIT), using the same counter as the
// code it then sends, so the two limits never disagree. Convex reports a client
// IP address, but documents no guarantee that a client can't set it through
// forwarding headers, so nothing here counts by network address.

/** The window for the per-site and deployment start limits. */
export const START_WINDOW_MS = 60_000;
/** Popup sign-ins one site may start a minute, shared by everyone on it. */
export const START_ORIGIN_LIMIT = 20;
/**
 * Sign-ins the whole deployment may start a minute, from any site, to cap the
 * attempts a script can store. Codes, not starts, limit how many people sign
 * in: the deployment sends at most 300 an hour (GLOBAL_SEND_LIMIT), five a
 * minute on average, and 200 starts a minute leaves room for bursts well
 * above that.
 */
export const START_GLOBAL_LIMIT = 200;

type StartLimit = { key: string; limit: number; windowMs: number; scope: "global" | "origin" | "email" | "codes"; counts: boolean };

/**
 * The limits a start must fit: always the deployment's, then the popup's
 * site allowance, or for a panel start, whether its address and the
 * deployment can send another code (checked here, counted when the code is
 * sent).
 */
function startLimits(origin: string, email: string | undefined): StartLimit[] {
  const limits: StartLimit[] = [{ key: "global", limit: START_GLOBAL_LIMIT, windowMs: START_WINDOW_MS, scope: "global", counts: true }];
  if (email !== undefined && isPanelOrigin(origin)) {
    limits.push({ key: `send:${email}`, limit: EMAIL_SEND_LIMIT, windowMs: EMAIL_SEND_WINDOW_MS, scope: "email", counts: false });
    limits.push({ key: "send:global", limit: GLOBAL_SEND_LIMIT, windowMs: GLOBAL_SEND_WINDOW_MS, scope: "codes", counts: false });
  } else {
    limits.push({ key: `origin:${origin}`, limit: START_ORIGIN_LIMIT, windowMs: START_WINDOW_MS, scope: "origin", counts: true });
  }
  return limits;
}

/**
 * Starts a sign-in attempt within the start limits. `email` is the normalized
 * address a panel starts with; the popup asks for it later. A refused start
 * stores and counts nothing, and says which limit refused it.
 */
export const startAttempt = internalMutation({
  args: {
    key: v.string(),
    origin: v.string(),
    clientState: v.string(),
    bindingHash: v.string(),
    email: v.optional(v.string()),
    ...panelArg,
  },
  handler: async (ctx, { panel, email, ...args }) => {
    const now = Date.now();
    const buckets = await Promise.all(startLimits(args.origin, email).map(async (limit) =>
      ({ ...limit, row: await ctx.db.query("signInLimits").withIndex("by_key", q => q.eq("key", limit.key)).unique() })));
    const counted = [];
    // Every limit that refuses is checked, so the answer names the longest wait.
    let refused: { retryAfterMs: number; scope: StartLimit["scope"] } | null = null;
    for (const { key, limit, windowMs, scope, counts, row } of buckets) {
      const use = countUse(row === null ? null : { count: row.count, expiresAt: row.expiresAt }, limit, windowMs, now);
      if (!use.allowed) {
        if (refused === null || use.retryAfterMs > refused.retryAfterMs) refused = { retryAfterMs: use.retryAfterMs, scope };
      } else if (counts) counted.push({ key, row, next: use.next });
    }
    if (refused !== null) return { allowed: false, retryAfter: Math.ceil(refused.retryAfterMs / 1000), scope: refused.scope as StartLimit["scope"] | null };
    for (const { key, row, next } of counted) {
      if (row === null) await ctx.db.insert("signInLimits", { key, ...next });
      else await ctx.db.patch(row._id, next);
    }
    await ctx.db.insert("signInAttempts", {
      ...args,
      ...(panel === true ? { panel: true } : {}),
      createdAt: now,
      codesSent: 0,
      codeGeneration: 0,
      guessesLeft: MAX_GUESSES,
    });
    return { allowed: true, retryAfter: 0, scope: null as StartLimit["scope"] | null };
  },
});

/**
 * Reserves the next code for an attempt and an address. Each attempt sends
 * a few codes at most; each address, and the deployment as a whole, a limited
 * number per window. A new code replaces any earlier one, but the attempt's
 * remaining guesses carry over. The caller generates the code and stores its
 * digest with `storeCode`. `connecting` means the caller tells the person the
 * code connects the social account waiting on the attempt; any other code
 * drops that account, so a code never connects one silently.
 */
export const prepareCode = internalMutation({
  args: { key: v.string(), bindingHash: v.string(), email: v.string(), connecting: v.optional(v.boolean()), ...panelArg },
  handler: async (ctx, { key, bindingHash, email, connecting, panel }) => {
    const attempt = await liveAttempt(ctx, key, bindingHash, panel);
    if (attempt === null || attempt.profile !== undefined || attempt.verifiedEmail !== undefined) {
      return { status: "expired" as const };
    }
    if (await ssoRequired(ctx, email)) return { status: "sso-required" as const };
    if ((attempt.guessesLeft ?? 0) <= 0) return { status: "locked" as const };
    if ((attempt.codesSent ?? 0) >= MAX_CODE_SENDS) return { status: "too-many-codes" as const };
    const now = Date.now();
    const limits = [
      { key: `send:${email}`, limit: EMAIL_SEND_LIMIT, windowMs: EMAIL_SEND_WINDOW_MS },
      { key: "send:global", limit: GLOBAL_SEND_LIMIT, windowMs: GLOBAL_SEND_WINDOW_MS },
    ];
    const rows = await Promise.all(
      limits.map(async (limit) => ({
        ...limit,
        row: await ctx.db.query("signInLimits").withIndex("by_key", (q) => q.eq("key", limit.key)).unique(),
      })),
    );
    const counted = [];
    for (const { key: limitKey, limit, windowMs, row } of rows) {
      const use = countUse(row === null ? null : { count: row.count, expiresAt: row.expiresAt }, limit, windowMs, now);
      if (!use.allowed) return { status: "rate-limited" as const, retryAfter: Math.ceil(use.retryAfterMs / 1000) };
      counted.push({ key: limitKey, row, next: use.next });
    }
    for (const { key: limitKey, row, next } of counted) {
      if (row === null) await ctx.db.insert("signInLimits", { key: limitKey, ...next });
      else await ctx.db.patch(row._id, next);
    }
    const generation = (attempt.codeGeneration ?? 0) + 1;
    await ctx.db.patch(attempt._id, {
      email,
      codeGeneration: generation,
      codesSent: (attempt.codesSent ?? 0) + 1,
      codeDigest: undefined,
      codeExpiresAt: undefined,
      // A window that went to an identity provider earlier can no longer come back from it.
      ...NO_SSO,
      // A code to another address can't connect the social account that reported this one, nor can a code the page doesn't say connects it.
      ...(connecting === true && email === attempt.pendingSocialEmail ? {} : NO_SOCIAL_LINK),
    });
    return { status: "ready" as const, generation, origin: attempt.origin };
  },
});

/** Stores the digest of the code just generated, if no newer code replaced it meanwhile. */
export const storeCode = internalMutation({
  args: { key: v.string(), bindingHash: v.string(), generation: v.number(), digest: v.string(), expiresAt: v.number(), ...panelArg },
  handler: async (ctx, { key, bindingHash, generation, digest, expiresAt, panel }) => {
    const attempt = await liveAttempt(ctx, key, bindingHash, panel);
    if (attempt === null || attempt.codeGeneration !== generation || attempt.verifiedEmail !== undefined) return false;
    await ctx.db.patch(attempt._id, { codeDigest: digest, codeExpiresAt: expiresAt });
    return true;
  },
});

/** The address and send a typed code must match, for computing its digest. */
export const codeContext = internalMutation({
  args: { key: v.string(), bindingHash: v.string(), ...panelArg },
  handler: async (ctx, { key, bindingHash, panel }) => {
    const attempt = await liveAttempt(ctx, key, bindingHash, panel);
    if (attempt === null || attempt.email === undefined || attempt.profile !== undefined) return null;
    return { email: attempt.email, generation: attempt.codeGeneration ?? 0, origin: attempt.origin, connecting: connecting(attempt) };
  },
});

/** The social provider whose account a code for this attempt's address would connect, if any. */
function connecting(attempt: Doc<"signInAttempts">): SocialProvider | null {
  return attempt.pendingSocialProvider !== undefined && attempt.pendingSocialEmail === attempt.email ? attempt.pendingSocialProvider : null;
}

/**
 * Checks a typed code, once per guess. A wrong code uses up one of the
 * attempt's guesses; when they run out, the attempt is locked. A right code
 * verifies the address: a known reviewer goes on to allow the site, and a new
 * one chooses a display name first. A code sent for a social account seen for
 * the first time also connects that account: at once to a known reviewer, or
 * to a new one when they register.
 */
export const verifyCode = internalMutation({
  args: { key: v.string(), bindingHash: v.string(), generation: v.number(), digest: v.string(), consentHash: v.string(), ...panelArg },
  handler: async (ctx, { key, bindingHash, generation, digest, consentHash, panel }) => {
    const attempt = await liveAttempt(ctx, key, bindingHash, panel);
    if (attempt === null || attempt.profile !== undefined || attempt.verifiedEmail !== undefined || attempt.email === undefined) {
      return { status: "expired" as const };
    }
    // A code sent before the organization enforced SSO no longer signs in.
    if (await ssoRequired(ctx, attempt.email)) {
      await ctx.db.patch(attempt._id, { codeDigest: undefined, codeExpiresAt: undefined });
      return { status: "sso-required" as const };
    }
    const guessesLeft = attempt.guessesLeft ?? 0;
    if (guessesLeft <= 0) return { status: "locked" as const };
    const now = Date.now();
    if (
      attempt.codeDigest === undefined ||
      attempt.codeGeneration !== generation ||
      attempt.codeExpiresAt === undefined ||
      attempt.codeExpiresAt <= now
    ) {
      return { status: "code-expired" as const };
    }
    if (!sameDigest(attempt.codeDigest, digest)) {
      await ctx.db.patch(attempt._id, { guessesLeft: guessesLeft - 1 });
      return guessesLeft - 1 <= 0 ? { status: "locked" as const } : { status: "wrong" as const, guessesLeft: guessesLeft - 1 };
    }
    const email = attempt.email;
    const social = pendingLink(attempt);
    const link = social === null ? {} : { verifiedSocialProvider: social.provider, verifiedSocialSubject: social.subject };
    const signedIn = { ...attempt, ...NO_SOCIAL_LINK, ...link, verifiedEmail: email };
    await ctx.db.patch(attempt._id, { codeDigest: undefined, codeExpiresAt: undefined, ...NO_SOCIAL_LINK, ...link, verifiedEmail: email });
    let reviewer = await ctx.db.query("reviewers").withIndex("by_email", (q) => q.eq("email", email)).unique();
    // Another window connected the same account to someone else meanwhile.
    if (social !== null && (await connectedElsewhere(ctx, social, reviewer))) {
      await ctx.db.delete(attempt._id);
      return { status: "social-taken" as const };
    }
    if (reviewer === null) {
      // A new reviewer keeps the name the provider gave, when it fits.
      const name = social === null ? null : displayName(social.name ?? "");
      if (name === null) return { status: "needs-name" as const, origin: attempt.origin };
      const id = await ctx.db.insert("reviewers", { email, name, nameVersion: 1, createdAt: Date.now() });
      reviewer = (await ctx.db.get(id))!;
    }
    await connectSocial(ctx, signedIn, reviewer);
    return await verified(ctx, signedIn, reviewer, consentHash);
  },
});

/** Registers a reviewer whose address was just verified, with the display name they chose. */
export const registerReviewer = internalMutation({
  args: { key: v.string(), bindingHash: v.string(), name: v.string(), consentHash: v.string(), ...panelArg },
  handler: async (ctx, { key, bindingHash, name, consentHash, panel }) => {
    const attempt = await liveAttempt(ctx, key, bindingHash, panel);
    if (attempt === null || attempt.profile !== undefined || attempt.verifiedEmail === undefined) {
      return { status: "expired" as const };
    }
    if (!(await signInStillAllowed(ctx, attempt, attempt.verifiedEmail))) {
      return attempt.ssoVerified === true ? { status: "expired" as const } : { status: "sso-required" as const };
    }
    const chosen = displayName(name);
    if (chosen === null) return { status: "invalid-name" as const };
    const email = attempt.verifiedEmail;
    // Another window may have registered the same address meanwhile; its name stands.
    let reviewer = await ctx.db.query("reviewers").withIndex("by_email", (q) => q.eq("email", email)).unique();
    // Another window connected the same account to someone else meanwhile: refused before anyone is created.
    const { verifiedSocialProvider: provider, verifiedSocialSubject: subject } = attempt;
    if (provider !== undefined && subject !== undefined && (await connectedElsewhere(ctx, { provider, subject }, reviewer))) {
      await ctx.db.delete(attempt._id);
      return { status: "social-taken" as const };
    }
    if (reviewer === null) {
      const id = await ctx.db.insert("reviewers", { email, name: chosen, nameVersion: 1, createdAt: Date.now() });
      reviewer = (await ctx.db.get(id))!;
    }
    await connectSocial(ctx, attempt, reviewer);
    return await verified(ctx, attempt, reviewer, consentHash);
  },
});

/** Records a verified reviewer on an attempt, and whether its site needs no consent: allowed before, or Critiqs's own. */
async function verified(ctx: MutationCtx, attempt: Doc<"signInAttempts">, reviewer: Doc<"reviewers">, consentHash: string) {
  const profile: ReviewerProfile = {
    subject: reviewer._id,
    name: reviewer.name,
    email: reviewer.email,
    pictureUrl: null,
    profileVersion: reviewer.nameVersion,
  };
  // A device approval is always asked, never remembered like a site.
  const device = attempt.device !== undefined;
  const allowed = !device && (isPanelOrigin(attempt.origin) || (await grantFor(ctx, profile.subject, attempt.origin)) !== null);
  const grant = device ? await ctx.db.get(attempt.device as Id<"deviceGrants">) : null;
  const keepSignedIn = grant?.keepSignedIn === true;
  await ctx.db.patch(attempt._id, { profile, consentHash });
  return { status: "verified" as const, origin: attempt.origin, allowed, device, keepSignedIn, backend: grant?.backend ?? null, site: grant?.site ?? null, profile };
}

/** No SSO or social sign-in in progress: what an attempt that turns to email codes clears. */
const NO_SSO = { ssoStateHash: undefined, ssoExpectedDomain: undefined, ssoOrganizationId: undefined, ssoVerified: undefined, socialProvider: undefined };

/** No social account waiting to be connected: what an attempt that turns to another address or way of signing in clears. */
const NO_SOCIAL_LINK = {
  pendingSocialProvider: undefined,
  pendingSocialSubject: undefined,
  pendingSocialEmail: undefined,
  pendingSocialName: undefined,
  verifiedSocialProvider: undefined,
  verifiedSocialSubject: undefined,
  socialReportedEmail: undefined,
};

/** The social account a right code for the attempt's current address connects, if one is waiting. */
function pendingLink(attempt: Doc<"signInAttempts">) {
  const { pendingSocialProvider: provider, pendingSocialSubject: subject, pendingSocialEmail: email } = attempt;
  if (provider === undefined || subject === undefined || email === undefined || email !== attempt.email) return null;
  return { provider, subject, name: attempt.pendingSocialName ?? null };
}

/** Whether the social account is already connected to a reviewer other than this one (or to anyone, for a reviewer not yet created). */
async function connectedElsewhere(
  ctx: MutationCtx,
  { provider, subject }: { provider: SocialProvider; subject: string },
  reviewer: Doc<"reviewers"> | null,
): Promise<boolean> {
  const existing = await socialIdentity(ctx, provider, subject);
  return existing !== null && existing.reviewerId !== reviewer?._id;
}

/**
 * Connects the social account whose address the attempt's code proved to the
 * reviewer with that address, once; the caller checked it isn't connected to
 * anyone else. Nothing to do when the attempt proved no social account.
 */
async function connectSocial(ctx: MutationCtx, attempt: Doc<"signInAttempts">, reviewer: Doc<"reviewers">) {
  const { verifiedSocialProvider: provider, verifiedSocialSubject: subject } = attempt;
  if (provider === undefined || subject === undefined) return;
  await ctx.db.patch(attempt._id, { verifiedSocialProvider: undefined, verifiedSocialSubject: undefined });
  if ((await socialIdentity(ctx, provider, subject)) !== null) return;
  await ctx.db.insert("socialIdentities", { provider, subject, reviewerId: reviewer._id, email: reviewer.email, createdAt: Date.now() });
}

async function socialIdentity(ctx: MutationCtx, provider: SocialProvider, subject: string) {
  return await ctx.db
    .query("socialIdentities")
    .withIndex("by_provider_subject", (q) => q.eq("provider", provider).eq("subject", subject))
    .unique();
}

/**
 * How an attempt or device grant's address was verified: by its
 * organization's identity provider, or by an email code (or a connected
 * social account, with the other address it reported, if any).
 */
export interface VerifiedBy {
  ssoVerified?: boolean;
  ssoOrganizationId?: Id<"organizations">;
  socialReportedEmail?: string;
}

/**
 * Whether a verified sign-in may still go on to a session or a device
 * approval, checked again at each step, since settings can change between
 * them. An email code's stops once the address's organization enforces SSO,
 * and a social account's also once an organization enforces SSO for the
 * other address the provider reported. An identity provider's stops once the
 * organization that verified it no longer has SSO enabled for the address's
 * domain: turned off, the domain removed or claimed by another organization,
 * or WorkOS unconfigured.
 */
export async function signInStillAllowed(ctx: MutationCtx, verifiedBy: VerifiedBy, email: string): Promise<boolean> {
  if (verifiedBy.ssoVerified !== true) {
    if (await ssoRequired(ctx, email)) return false;
    return verifiedBy.socialReportedEmail === undefined || !(await ssoRequired(ctx, verifiedBy.socialReportedEmail));
  }
  const sso = await enabledSso(ctx, emailDomain(email));
  return sso !== null && verifiedBy.ssoOrganizationId !== undefined && sso.organizationId === verifiedBy.ssoOrganizationId;
}

/**
 * Sends a sign-in window to the identity provider of the organization that
 * claimed the address's domain, when it has SSO enabled. Records the hash of
 * the OAuth state the window carries, and the domain and organization the
 * provider's answer must match. `email` means the address signs in with a code.
 */
export const beginSso = internalMutation({
  args: { key: v.string(), bindingHash: v.string(), email: v.string(), stateHash: v.string() },
  handler: async (ctx, { key, bindingHash, email, stateHash }) => {
    const attempt = await liveAttempt(ctx, key, bindingHash);
    if (attempt === null || attempt.profile !== undefined || attempt.verifiedEmail !== undefined) return { status: "expired" as const };
    const domain = emailDomain(email);
    const sso = await enabledSso(ctx, domain);
    if (sso === null) return { status: "email" as const };
    await ctx.db.patch(attempt._id, {
      ...NO_SSO,
      ...NO_SOCIAL_LINK,
      ...nextWindow(attempt),
      ssoStateHash: stateHash,
      ssoExpectedDomain: domain,
      ssoOrganizationId: sso.organizationId,
    });
    return { status: "redirect" as const, organization: sso.workosOrganizationId, connection: sso.workosConnectionId ?? null };
  },
});

/** The social providers WorkOS can sign a person in with. */
const socialProviderArg = v.union(v.literal("google"), v.literal("microsoft"), v.literal("apple"));

/**
 * Sends a sign-in window to a social provider through WorkOS instead of
 * sending a code. Records the hash of the OAuth state the window carries and
 * the provider its answer must come from. Any code sent earlier, and any
 * enterprise SSO sign-in begun earlier, stops working. The caller checks the
 * deployment offers the provider.
 */
export const beginSocial = internalMutation({
  args: { key: v.string(), bindingHash: v.string(), provider: socialProviderArg, stateHash: v.string() },
  handler: async (ctx, { key, bindingHash, provider, stateHash }) => {
    const attempt = await liveAttempt(ctx, key, bindingHash);
    if (attempt === null || attempt.profile !== undefined || attempt.verifiedEmail !== undefined) return { status: "expired" as const };
    await ctx.db.patch(attempt._id, {
      ...NO_SSO,
      ...NO_SOCIAL_LINK,
      ...nextWindow(attempt),
      ssoStateHash: stateHash,
      socialProvider: provider,
    });
    return { status: "redirect" as const };
  },
});

/**
 * What sending a window to an identity provider or social provider changes
 * besides its state: the current code stops working, a code still being
 * prepared can't be stored (`storeCode`), and an answer from an earlier
 * window still being exchanged can't finish the attempt (`completeSso`,
 * `completeSocial`).
 */
function nextWindow(attempt: Doc<"signInAttempts">) {
  return {
    codeDigest: undefined,
    codeExpiresAt: undefined,
    codeGeneration: (attempt.codeGeneration ?? 0) + 1,
    ssoGeneration: (attempt.ssoGeneration ?? 0) + 1,
  };
}

/**
 * Claims the OAuth state a window came back from WorkOS with, once, before its
 * authorization code is exchanged, so the same callback can never be used
 * again. Only the browser that started the attempt can claim it; from another,
 * the state stays unclaimed. Returns the attempt's key and the window's
 * generation, which the completion must still match, with the social provider
 * it went to unless it is an organization's SSO, or null.
 */
export const claimSso = internalMutation({
  args: { stateHash: v.string(), bindingHash: v.string() },
  handler: async (ctx, { stateHash, bindingHash }) => {
    const found = await ctx.db.query("signInAttempts").withIndex("by_sso_state", (q) => q.eq("ssoStateHash", stateHash)).first();
    if (found === null) return null;
    const attempt = await liveAttempt(ctx, found.key, bindingHash);
    if (attempt === null || attempt.profile !== undefined || attempt.verifiedEmail !== undefined) return null;
    if (attempt.ssoExpectedDomain === undefined) {
      const provider = attempt.socialProvider;
      if (provider === undefined) return null;
      await ctx.db.patch(attempt._id, { ssoStateHash: undefined });
      // Not worth asking WorkOS once the deployment stopped offering the provider.
      if (!socialProviders().includes(provider)) {
        await ctx.db.delete(attempt._id);
        return null;
      }
      return { key: attempt.key, generation: attempt.ssoGeneration ?? 0, social: provider };
    }
    await ctx.db.patch(attempt._id, { ssoStateHash: undefined });
    // Not worth asking WorkOS when the organization turned SSO off or gave up the domain meanwhile.
    const sso = await enabledSso(ctx, attempt.ssoExpectedDomain);
    if (sso === null || sso.organizationId !== attempt.ssoOrganizationId) {
      await ctx.db.delete(attempt._id);
      return null;
    }
    return { key: attempt.key, generation: attempt.ssoGeneration ?? 0 };
  },
});

/** A WorkOS profile, as `exchangeCode` reads it. */
const profileFields = {
  email: v.union(v.string(), v.null()),
  firstName: v.union(v.string(), v.null()),
  lastName: v.union(v.string(), v.null()),
  organizationId: v.union(v.string(), v.null()),
  connectionId: v.union(v.string(), v.null()),
  idpId: v.optional(v.union(v.string(), v.null())),
};
/** An organization's SSO is checked by its WorkOS organization and connection, not the connection's type. */
const ssoProfileArg = v.object({ ...profileFields, connectionType: v.optional(v.union(v.string(), v.null())) });
/** A social sign-in is checked by its connection type, which names the provider. */
const socialProfileArg = v.object({ ...profileFields, connectionType: v.union(v.string(), v.null()) });

/**
 * Finishes a claimed SSO attempt with the profile WorkOS returned for its
 * code. Checked again now, after the exchange: the organization still has SSO
 * enabled and still owns the domain the address had, the profile's address is
 * on exactly that domain, and it comes from the organization's WorkOS
 * organization (and connection, when the settings name one). Anything else
 * ends the attempt. A known reviewer keeps their ID and name; a new one takes
 * the identity provider's name, or chooses one when it has none that fits.
 */
export const completeSso = internalMutation({
  args: { key: v.string(), bindingHash: v.string(), generation: v.number(), consentHash: v.string(), profile: ssoProfileArg },
  handler: async (ctx, { key, bindingHash, generation, consentHash, profile }) => {
    const attempt = await liveAttempt(ctx, key, bindingHash);
    if (
      attempt === null ||
      // The window went somewhere else since this answer's callback claimed it.
      (attempt.ssoGeneration ?? 0) !== generation ||
      attempt.ssoStateHash !== undefined ||
      attempt.ssoExpectedDomain === undefined ||
      attempt.profile !== undefined ||
      attempt.verifiedEmail !== undefined
    ) {
      return { status: "expired" as const };
    }
    const domain = attempt.ssoExpectedDomain;
    const sso = await enabledSso(ctx, domain);
    const email = profile.email === null ? null : normalizeEmail(profile.email);
    const accepted =
      sso !== null &&
      sso.organizationId === attempt.ssoOrganizationId &&
      email !== null &&
      emailDomain(email) === domain &&
      profile.organizationId === sso.workosOrganizationId &&
      (sso.workosConnectionId === undefined || profile.connectionId === sso.workosConnectionId);
    if (!accepted) {
      await ctx.db.delete(attempt._id);
      return { status: "refused" as const };
    }
    // The domain and organization stay, so each later step checks the organization still has SSO for it.
    const signedIn = { ...attempt, verifiedEmail: email, ssoVerified: true };
    await ctx.db.patch(attempt._id, { verifiedEmail: email, ssoVerified: true });
    return await continueVerified(ctx, signedIn, email, profile, consentHash);
  },
});

/**
 * Finishes a claimed social sign-in with the profile WorkOS returned for its
 * code. The profile must come from the provider the window went to (its
 * connection type, so neither another provider nor an organization's
 * connection can stand in for it), with a valid address and the provider's ID
 * for the person, while the deployment still offers that provider. Anything
 * else ends the attempt. An address whose organization enforces SSO is
 * refused, as its email codes are.
 *
 * The address alone signs no one in. An account already connected signs in
 * the reviewer it was connected to, whatever address it reports now, unless
 * that reviewer's organization enforces SSO. An account seen for the first
 * time waits on the attempt (`code`): the caller sends a code to the address
 * it reported, and only that code connects it (`verifyCode`).
 */
export const completeSocial = internalMutation({
  args: { key: v.string(), bindingHash: v.string(), generation: v.number(), consentHash: v.string(), profile: socialProfileArg },
  handler: async (ctx, { key, bindingHash, generation, consentHash, profile }) => {
    const attempt = await liveAttempt(ctx, key, bindingHash);
    if (
      attempt === null ||
      // The window went somewhere else since this answer's callback claimed it.
      (attempt.ssoGeneration ?? 0) !== generation ||
      attempt.ssoStateHash !== undefined ||
      attempt.socialProvider === undefined ||
      attempt.ssoExpectedDomain !== undefined ||
      attempt.profile !== undefined ||
      attempt.verifiedEmail !== undefined
    ) {
      return { status: "expired" as const };
    }
    const provider = attempt.socialProvider;
    const email = profile.email === null ? null : normalizeEmail(profile.email);
    const subject = profile.idpId ?? null;
    if (
      email === null ||
      subject === null ||
      profile.connectionType !== SOCIAL_CONNECTION_TYPES[provider] ||
      !socialProviders().includes(provider)
    ) {
      await ctx.db.delete(attempt._id);
      return { status: "refused" as const };
    }
    if (await ssoRequired(ctx, email)) {
      await ctx.db.delete(attempt._id);
      return { status: "sso-required" as const };
    }
    const identity = await socialIdentity(ctx, provider, subject);
    const reviewer = identity === null ? null : await ctx.db.get(identity.reviewerId);
    if (identity !== null && reviewer === null) await ctx.db.delete(identity._id);
    if (reviewer !== null) {
      if (await ssoRequired(ctx, reviewer.email)) {
        await ctx.db.delete(attempt._id);
        return { status: "sso-required" as const };
      }
      // Not `ssoVerified`: each later step refuses it once the reviewer's organization enforces SSO,
      // or the organization of the other address the provider reported.
      const reported = email === reviewer.email ? {} : { socialReportedEmail: email };
      const signedIn = { ...attempt, socialProvider: undefined, verifiedEmail: reviewer.email, ...reported };
      await ctx.db.patch(attempt._id, { socialProvider: undefined, verifiedEmail: reviewer.email, ...reported });
      return await verified(ctx, signedIn, reviewer, consentHash);
    }
    const name = [profile.firstName, profile.lastName].filter((part) => part !== null).join(" ");
    await ctx.db.patch(attempt._id, {
      ...NO_SOCIAL_LINK,
      socialProvider: undefined,
      pendingSocialProvider: provider,
      pendingSocialSubject: subject,
      pendingSocialEmail: email,
      ...(name === "" ? {} : { pendingSocialName: name.slice(0, 200) }),
    });
    return { status: "code" as const, email, provider };
  },
});

/**
 * Continues a sign-in WorkOS verified: a known reviewer keeps their ID and
 * name; a new one takes the profile's name, or chooses one when it has none
 * that fits.
 */
async function continueVerified(
  ctx: MutationCtx,
  attempt: Doc<"signInAttempts">,
  email: string,
  profile: { firstName: string | null; lastName: string | null },
  consentHash: string,
) {
  let reviewer = await ctx.db.query("reviewers").withIndex("by_email", (q) => q.eq("email", email)).unique();
  if (reviewer === null) {
    const name = displayName([profile.firstName, profile.lastName].filter((part) => part !== null).join(" "));
    if (name === null) return { status: "needs-name" as const, origin: attempt.origin };
    const id = await ctx.db.insert("reviewers", { email, name, nameVersion: 1, createdAt: Date.now() });
    reviewer = (await ctx.db.get(id))!;
  }
  return await verified(ctx, attempt, reviewer, consentHash);
}

/**
 * Changes a reviewer's display name, for the reviewer whose session this is.
 * Every deployment sees the new name from the next token.
 */
export const renameReviewer = internalMutation({
  args: { refreshHash: v.string(), origin: v.string(), name: v.string() },
  handler: async (ctx, { refreshHash, origin, name }) => {
    const session = await sessionFor(ctx, refreshHash);
    if (session === null || session.origin !== origin || !sessionLive(session, Date.now())) return "signed-out" as const;
    if (!stillTrusted(session)) {
      await ctx.db.delete(session._id);
      return "signed-out" as const;
    }
    const chosen = displayName(name);
    if (chosen === null) return "invalid" as const;
    const reviewer = await reviewerOf(ctx, session.profile.subject);
    if (reviewer === null) return "signed-out" as const;
    await ctx.db.patch(reviewer._id, { name: chosen, nameVersion: reviewer.nameVersion + 1 });
    return "renamed" as const;
  },
});

/**
 * Finishes an attempt once. Allowing records the site grant and starts a
 * session; declining ends the attempt without one. A consent token is needed
 * unless the reviewer allowed the site before, or the site is Critiqs's own,
 * which is never recorded as a grant.
 */
export const finishAttempt = internalMutation({
  args: {
    key: v.string(),
    bindingHash: v.string(),
    consentHash: v.union(v.string(), v.null()),
    allow: v.boolean(),
    refreshHash: v.string(),
    ...panelArg,
  },
  handler: async (ctx, { key, bindingHash, consentHash, allow, refreshHash, panel }) => {
    const attempt = await liveAttempt(ctx, key, bindingHash, panel);
    // A device approval never becomes a site session; it finishes in deviceSignIn.ts.
    if (attempt?.profile === undefined || attempt.device !== undefined) return null;
    const { origin, clientState, profile } = attempt;
    if (!(await signInStillAllowed(ctx, attempt, profile.email))) return null;
    const firstParty = isPanelOrigin(origin);
    const existing = await grantFor(ctx, profile.subject, origin);
    if (consentHash === null ? existing === null && !firstParty : consentHash !== attempt.consentHash) return null;
    await ctx.db.delete(attempt._id);
    if (!allow) return { origin, clientState, profile: null };

    const now = Date.now();
    if (existing === null && !firstParty) await ctx.db.insert("siteGrants", { subject: profile.subject, origin, grantedAt: now });
    const endsAt = now + SESSION_MAX_DAYS * DAY_MS;
    await ctx.db.insert("sessions", {
      refreshHash,
      origin,
      profile,
      createdAt: now,
      expiresAt: now + SESSION_DAYS * DAY_MS,
      endsAt,
      // Without a grant, only the panel setting backs this session.
      ...(firstParty && existing === null ? { firstParty: true } : {}),
    });
    if (firstParty && existing === null) {
      const tracked = await ctx.db.query("panelSessionOrigins").withIndex("by_origin", (q) => q.eq("origin", origin)).unique();
      if (tracked === null) await ctx.db.insert("panelSessionOrigins", { origin });
    }
    return { origin, clientState, profile, endsAt };
  },
});

/**
 * Keeps a session alive for the site that owns it, replacing its refresh
 * token. Sessions slide forward on use.
 *
 * The client may choose the replacement and save it before asking, so it can
 * repeat a refresh whose answer it never received. Repeating it, with both
 * the replaced token and the replacement, is accepted until the replacement
 * is used. Any other use of a replaced token, however long ago it was
 * replaced, means two holders: the session ends, as stolen. "invalid" means
 * the replacement is already in use.
 */
export const refreshSession = internalMutation({
  args: { refreshHash: v.string(), nextRefreshHash: v.string(), origin: v.string() },
  handler: async (ctx, { refreshHash, nextRefreshHash, origin }) => {
    const now = Date.now();
    let session = await sessionFor(ctx, refreshHash);
    let repeated = false;
    if (session === null) {
      const replaced = await replacedToken(ctx, refreshHash);
      const owner = replaced === null ? null : await ctx.db.get(replaced.sessionId);
      if (replaced === null || owner === null || owner.origin !== origin) return null;
      if (replaced.nextRefreshHash !== nextRefreshHash || owner.refreshHash !== nextRefreshHash) {
        await ctx.db.delete(owner._id);
        return null;
      }
      session = owner;
      repeated = true;
    } else if (session.origin !== origin) {
      return null;
    } else if ((await sessionFor(ctx, nextRefreshHash)) !== null || (await replacedToken(ctx, nextRefreshHash)) !== null) {
      return "invalid" as const;
    }
    // Sessions slide forward with use, but never past their absolute end, so a
    // leaked refresh token can't keep a session alive forever.
    const endsAt = sessionEnd(session);
    if (!sessionLive(session, now) || !stillTrusted(session)) {
      await ctx.db.delete(session._id);
      return null;
    }
    // A session whose reviewer no longer exists ends rather than renewing a stale identity.
    const reviewer = await reviewerOf(ctx, session.profile.subject);
    if (reviewer === null) {
      await ctx.db.delete(session._id);
      return null;
    }
    const expiresAt = Math.min(now + SESSION_DAYS * DAY_MS, endsAt);
    await ctx.db.patch(session._id, { ...(repeated ? {} : { refreshHash: nextRefreshHash }), expiresAt });
    // Kept until the session can't be used however often it is renewed, so a repeat or a reuse is always recognized.
    if (!repeated) await ctx.db.insert("replacedRefreshTokens", { refreshHash, sessionId: session._id, nextRefreshHash, expiresAt: endsAt });
    // The current display name, so a rename reaches every deployment with the next token.
    return { profile: { ...session.profile, name: reviewer.name, profileVersion: reviewer.nameVersion }, endsAt };
  },
});

/**
 * Ends the session; whether there was one to end. A replaced token ends its
 * session too, so a sign-out that crosses a refresh still ends it, unless
 * `onlyIfCurrent`: a client cleaning up after a refresh answered late uses
 * that, since another tab may have finished the refresh and moved on.
 */
export const endSession = internalMutation({
  args: { refreshHash: v.string(), origin: v.string(), onlyIfCurrent: v.optional(v.boolean()) },
  handler: async (ctx, { refreshHash, origin, onlyIfCurrent }) => {
    const replaced = onlyIfCurrent === true ? null : await replacedToken(ctx, refreshHash);
    const session = (await sessionFor(ctx, refreshHash)) ?? (replaced === null ? null : await ctx.db.get(replaced.sessionId));
    if (session === null || session.origin !== origin) return false;
    await ctx.db.delete(session._id);
    return true;
  },
});

/** Removes abandoned attempts, expired sessions, and tracker sign-ins nobody finished (scheduled in crons.ts). */
export const cleanUp = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const attempts = await ctx.db
      .query("signInAttempts")
      .withIndex("by_created", (q) => q.lt("createdAt", now - ATTEMPT_MINUTES * 60 * 1000))
      .take(CLEANUP_BATCH);
    for (const attempt of attempts) await ctx.db.delete(attempt._id);
    const sessions = await ctx.db
      .query("sessions")
      .withIndex("by_expiry", (q) => q.lt("expiresAt", now))
      .take(CLEANUP_BATCH);
    for (const session of sessions) await ctx.db.delete(session._id);
    const limits = await ctx.db.query("signInLimits").withIndex("by_expiry", q => q.lt("expiresAt", now)).take(CLEANUP_BATCH);
    for (const limit of limits) await ctx.db.delete(limit._id);
    const devices = await ctx.db.query("deviceGrants").withIndex("by_expiry", (q) => q.lt("expiresAt", now)).take(CLEANUP_BATCH);
    for (const device of devices) await ctx.db.delete(device._id);
    // Consent-free sessions of panel origins no longer listed, so adding an origin back doesn't revive them.
    let unlisted = false;
    for (const tracked of await ctx.db.query("panelSessionOrigins").collect()) {
      if (isPanelOrigin(tracked.origin)) continue;
      const ended = await endFirstPartySessions(ctx, tracked.origin);
      if (ended === CLEANUP_BATCH) unlisted = true;
      else await ctx.db.delete(tracked._id);
    }
    const replaced = await ctx.db.query("replacedRefreshTokens").withIndex("by_expiry", (q) => q.lt("expiresAt", now)).take(CLEANUP_BATCH);
    for (const token of replaced) await ctx.db.delete(token._id);
    // Tracker sign-ins nobody finished.
    const trackerSignIns = await ctx.db.query("trackerSignIns").withIndex("by_expiry", (q) => q.lt("expiresAt", now)).take(CLEANUP_BATCH);
    for (const signIn of trackerSignIns) await ctx.db.delete(signIn._id);
    // Keep going in further transactions until the backlog is gone.
    if (unlisted || [attempts, sessions, limits, devices, replaced, trackerSignIns].some((batch) => batch.length === CLEANUP_BATCH)) {
      await ctx.scheduler.runAfter(0, internal.signIn.cleanUp, {});
    }
  },
});

/** Ends up to one batch of an origin's consent-free sessions; how many it ended. */
async function endFirstPartySessions(ctx: MutationCtx, origin: string): Promise<number> {
  const sessions = await ctx.db
    .query("sessions")
    .withIndex("by_first_party_origin", (q) => q.eq("firstParty", true).eq("origin", origin))
    .take(CLEANUP_BATCH);
  for (const session of sessions) await ctx.db.delete(session._id);
  return sessions.length;
}

/**
 * Ends every consent-free session of one panel origin at once, such as after
 * removing it from the settings: `npx convex run signIn:endPanelSessions
 * '{"origin":"https://…"}'`. Sessions backed by a site grant stay. Returns how
 * many it ended in this transaction; it continues in later ones.
 */
export const endPanelSessions = internalMutation({
  args: { origin: v.string() },
  handler: async (ctx, { origin }) => {
    const ended = await endFirstPartySessions(ctx, origin);
    if (ended === CLEANUP_BATCH) await ctx.scheduler.runAfter(0, internal.signIn.endPanelSessions, { origin });
    return ended;
  },
});

/** The attempt, if it is still open, of the kind asked for, and bound to this browser or panel. */
export async function liveAttempt(ctx: MutationCtx, key: string, bindingHash: string, panel = false) {
  const attempt = await ctx.db
    .query("signInAttempts")
    .withIndex("by_key", (q) => q.eq("key", key))
    .unique();
  if (attempt === null) return null;
  if (attempt.createdAt < Date.now() - ATTEMPT_MINUTES * 60 * 1000) {
    await ctx.db.delete(attempt._id);
    return null;
  }
  return attempt.bindingHash === bindingHash && (attempt.panel === true) === panel ? attempt : null;
}

async function grantFor(ctx: MutationCtx, subject: string, origin: string) {
  return await ctx.db
    .query("siteGrants")
    .withIndex("by_subject_origin", (q) => q.eq("subject", subject).eq("origin", origin))
    .unique();
}

async function reviewerOf(ctx: MutationCtx, subject: string) {
  const id = ctx.db.normalizeId("reviewers", subject);
  return id === null ? null : await ctx.db.get(id as Id<"reviewers">);
}

/** When a session ends however often it is used; older sessions without a recorded end count from sign-in. */
function sessionEnd(session: Doc<"sessions">): number {
  return session.endsAt ?? session.createdAt + SESSION_MAX_DAYS * DAY_MS;
}

/** A session no grant backs ends once its origin is no longer one of Critiqs's own panels. */
function stillTrusted(session: Doc<"sessions">): boolean {
  return session.firstParty !== true || isPanelOrigin(session.origin);
}

/** Whether a session may still be used: within both its sliding and its absolute end. */
function sessionLive(session: Doc<"sessions">, now: number): boolean {
  return session.expiresAt > now && sessionEnd(session) > now;
}

async function replacedToken(ctx: MutationCtx, refreshHash: string) {
  return await ctx.db
    .query("replacedRefreshTokens")
    .withIndex("by_refresh_hash", (q) => q.eq("refreshHash", refreshHash))
    .first();
}

async function sessionFor(ctx: MutationCtx, refreshHash: string) {
  return await ctx.db
    .query("sessions")
    .withIndex("by_refresh_hash", (q) => q.eq("refreshHash", refreshHash))
    .unique();
}

/** The site an attempt signs in to, for the browser that started it. */
export const attemptOrigin = internalMutation({
  args: { key: v.string(), bindingHash: v.string() },
  handler: async (ctx, { key, bindingHash }) => (await liveAttempt(ctx, key, bindingHash, false))?.origin ?? null,
});

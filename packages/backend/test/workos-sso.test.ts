import assert from "node:assert/strict";
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { makeFunctionReference } from "convex/server";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { redirectPage } from "../convex/lib/pages";
import { hashSecret } from "../convex/lib/tokens";
import { emailDomain, normalizeDomain } from "../convex/lib/workos";
import { anchor, reviewer, setup } from "./harness";

const ISSUER = "https://critiqs-auth.example";
const PROTOTYPE = "https://proto.example";
const PANEL = "https://critiqs.example";
const CLIENT_STATE = "prototype-state";
const EMAIL = "alice@acme.com";
const API_BASE = "https://workos.example";
const DEFAULT_API_BASE = "https://api.workos.com";
const API_KEY = "sk_test_critiqs";
const CLIENT_ID = "client_critiqs";
const WORKOS_ORG = "org_acme";
const CONNECTION = "conn_okta_acme";
const PORTAL_LINK = "https://portal.workos.example/setup/acme";
const AUTHORIZATION_CODE = "workos-authorization-code";
const WORKOS_TOKEN = "workos-access-token";
const RESEND = "https://api.resend.com/emails";

type Deployment = ReturnType<typeof setup>;
type Organization = { organizationId: Id<"organizations"> };
type SsoSettings = {
  domains: string[];
  workosOrganizationId: string;
  workosConnectionId?: string;
  enabled: boolean;
  enforced?: boolean;
};

// Use Convex references by name until codegen knows about sso.ts.
const configureSso = makeFunctionReference<"mutation", Organization & SsoSettings, unknown>("sso:configure");
const removeSso = makeFunctionReference<"mutation", Organization, unknown>("sso:remove");
const getSso = makeFunctionReference<"query", Organization, unknown>("sso:get");
const setEnabled = makeFunctionReference<"mutation", Organization & Partial<Pick<SsoSettings, "enabled" | "enforced">>, unknown>("sso:setEnabled");
const portalLink = makeFunctionReference<"action", Organization & { intent?: "sso" | "dsync"; returnUrl?: string }, unknown>("sso:portalLink");

const owner = reviewer("Owner");
const member = reviewer("Member");
const outsider = reviewer("Outsider");

let signingKey: string;
let profile: Record<string, unknown>;
let exchange: () => Response | Promise<Response>;
let outbound: Request[];
let realFetch: typeof fetch | undefined;
let previousEnv: Record<string, string | undefined>;

function interceptFetch() {
  const original = globalThis.fetch;
  const standIn = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const request = new Request(input, init);
    outbound.push(request);
    if (request.url === RESEND) return Response.json({ id: "email_1" });
    const url = new URL(request.url);
    if (url.origin === API_BASE || url.origin === DEFAULT_API_BASE) {
      if (url.pathname === "/sso/token") return await exchange();
      if (url.pathname === "/portal/generate_link") return Response.json({ link: PORTAL_LINK });
    }
    throw new Error(`Unexpected outbound request: ${request.method} ${url.origin}${url.pathname}`);
  };
  globalThis.fetch = Object.assign(standIn, { preconnect: original.preconnect }) as typeof fetch;
  return original;
}

function workosTokenResponse() {
  return Response.json({ profile, access_token: WORKOS_TOKEN, token_type: "Bearer", expires_in: 300 });
}

function workosCalls() {
  return outbound.filter((request) => request.url !== RESEND);
}

beforeAll(async () => {
  const { privateKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
  signingKey = JSON.stringify(await crypto.subtle.exportKey("jwk", privateKey));
});

beforeEach(() => {
  const settings = {
    WORKOS_API_KEY: API_KEY,
    WORKOS_CLIENT_ID: CLIENT_ID,
    WORKOS_API_BASE: API_BASE,
    CRITIQS_AUTH_ISSUER: ISSUER,
    CRITIQS_AUTH_PRIVATE_KEY: signingKey,
    CRITIQS_WEB_ORIGINS: PANEL,
    RESEND_API_KEY: "re_test_critiqs",
    CRITIQS_EMAIL_FROM: "Critiqs <sign-in@critiqs.example>",
  };
  previousEnv = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, settings);
  profile = {
    object: "profile",
    id: "prof_alice",
    idp_id: "okta_alice",
    email: EMAIL,
    first_name: "Alice",
    last_name: "Ng",
    organization_id: WORKOS_ORG,
    connection_id: CONNECTION,
    connection_type: "OktaSAML",
  };
  exchange = workosTokenResponse;
  outbound = [];
  realFetch = interceptFetch();
});

afterEach(() => {
  if (realFetch !== undefined) {
    globalThis.fetch = realFetch;
    realFetch = undefined;
  }
  for (const [name, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

async function organization(t: Deployment, admin = owner, name = "Acme") {
  const organizationId = await t.run(async ({ db }) => {
    const { tokenIdentifier, name: adminName, email } = admin;
    const userId = await db.insert("users", { tokenIdentifier, name: adminName, email, imageUrl: null });
    const organizationId = await db.insert("organizations", { name, createdBy: userId, createdAt: Date.now() });
    await db.insert("memberships", { organizationId, userId, role: "admin", createdAt: Date.now() });
    return organizationId;
  });
  return { organizationId };
}

function configure(t: Deployment, org: Organization, settings: Partial<SsoSettings> = {}) {
  return t.mutation(configureSso, {
    ...org,
    domains: ["acme.com"],
    workosOrganizationId: WORKOS_ORG,
    enabled: true,
    ...settings,
  });
}

async function enterprise(settings: Partial<SsoSettings> = {}) {
  const t = setup();
  const org = await organization(t);
  await configure(t, org, settings);
  return { t, org, admin: t.withIdentity(owner) };
}

function form(t: Deployment, path: string, fields: Record<string, string>, cookie = "") {
  return t.fetch(path, { method: "POST", headers: { Cookie: cookie }, body: new URLSearchParams(fields).toString() });
}

function postJson(t: Deployment, path: string, body: object, origin = PANEL) {
  return t.fetch(path, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

function field(page: string, name: "attempt" | "consent") {
  const value = new RegExp(`name="${name}" value="([^"]+)"`).exec(page)?.[1];
  assert.ok(value, `Expected the ${name} form field`);
  return value;
}

async function browserAttempt(response: Response) {
  expect(response.status).toBe(200);
  const cookie = response.headers.get("Set-Cookie")?.split(";")[0] ?? "";
  assert.ok(cookie.startsWith("critiqs_sign_in="), "Expected the sign-in cookie");
  return { key: field(await response.text(), "attempt"), cookie };
}

type Browser = Awaited<ReturnType<typeof browserAttempt>>;

async function popup(t: Deployment) {
  const params = new URLSearchParams({ origin: PROTOTYPE, state: CLIENT_STATE });
  return browserAttempt(await t.fetch(`/auth/start?${params}`));
}

function enterEmail(t: Deployment, browser: Browser, email = EMAIL) {
  return form(t, "/auth/email", { attempt: browser.key, email }, browser.cookie);
}

function unescapeHtml(text: string) {
  return text.replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));
}

/**
 * The address a same-origin continuation page sends the window on to. Not a
 * redirect: browsers apply `form-action 'self'` to each hop of a form's redirects.
 */
async function continuation(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get("Location")).toBeNull();
  expect(response.headers.get("Content-Type")).toContain("text/html");
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
  const policy = (response.headers.get("Content-Security-Policy") ?? "").split(";").map((directive) => directive.trim());
  expect(policy).toEqual(expect.arrayContaining(["default-src 'none'", "script-src 'none'", "form-action 'self'", "frame-ancestors 'none'"]));
  const page = await response.text();
  expect(page).not.toMatch(/<script/i);
  expect(page).toContain("Continuing to your organization&#39;s sign-in");
  const refresh = /<meta http-equiv="refresh" content="0;url=([^"]+)">/.exec(page)?.[1];
  const link = /<a class="button primary" href="([^"]+)">Continue<\/a>/.exec(page)?.[1];
  assert.ok(refresh, "Expected a meta refresh");
  assert.ok(link, "Expected a fallback link");
  expect(link).toBe(refresh);
  // Escaped for an attribute: no bare ampersand, quote or angle bracket.
  expect(refresh).not.toMatch(/&(?!#\d+;)|[<>"']/);
  return unescapeHtml(refresh);
}

async function authorize(t: Deployment, browser: Browser, email = EMAIL) {
  const location = await continuation(await enterEmail(t, browser, email));
  const url = new URL(location);
  const state = url.searchParams.get("state");
  assert.ok(state, "Expected an OAuth state");
  return { url, state };
}

async function beginSso(t: Deployment, email = EMAIL) {
  const browser = await popup(t);
  const { state } = await authorize(t, browser, email);
  return { ...browser, state };
}

function callback(t: Deployment, state: string, cookie?: string, fields: Record<string, string> = { code: AUTHORIZATION_CODE }) {
  const params = new URLSearchParams({ state, ...fields });
  return t.fetch(`/auth/sso/callback?${params}`, cookie === undefined ? undefined : { headers: { Cookie: cookie } });
}

function decide(t: Deployment, browser: Browser, page: string, decision = "allow", path = "/auth/consent") {
  return form(t, path, { attempt: browser.key, consent: field(page, "consent"), decision }, browser.cookie);
}

function delivery(page: string) {
  const json = /const \{ message, origin \} = (.*);/.exec(page)?.[1];
  assert.ok(json, "Expected the popup's sign-in message");
  return JSON.parse(json);
}

function popupTokens(page: string) {
  const { origin, message } = delivery(page);
  expect(origin).toBe(PROTOTYPE);
  expect(message).toMatchObject({ type: "critiqs:sign-in", state: CLIENT_STATE, expiresAt: expect.any(Number) });
  return readTokens(message);
}

function readTokens(body: { accessToken?: unknown; refreshToken?: unknown }) {
  const { accessToken, refreshToken } = body;
  assert.ok(typeof accessToken === "string" && accessToken.length > 0, "Expected a Critiqs access token");
  assert.ok(typeof refreshToken === "string" && refreshToken.length > 0, "Expected a Critiqs refresh token");
  return { accessToken, refreshToken };
}

async function verifiedClaims(t: Deployment, token: string) {
  const [header, payload, signature, extra] = token.split(".");
  assert.ok(header && payload && signature && extra === undefined, "Expected a signed JWT");
  const { keys } = await (await t.fetch("/.well-known/jwks.json")).json();
  expect(JSON.parse(Buffer.from(header, "base64url").toString())).toMatchObject({ alg: "ES256", kid: keys[0].kid });
  const key = await crypto.subtle.importKey("jwk", keys[0], { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  expect(await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" }, key, Buffer.from(signature, "base64url"), new TextEncoder().encode(`${header}.${payload}`),
  )).toBe(true);
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
  // A copy: Bun's toMatchObject writes asymmetric matchers into the object it checks, which would replace `sub`.
  expect({ ...claims }).toMatchObject({ iss: new URL(ISSUER).origin, aud: "critiqs", email_verified: true, sub: expect.any(String) });
  return claims;
}

function attempts(t: Deployment) {
  return t.run(({ db }) => db.query("signInAttempts").collect());
}

function sessions(t: Deployment) {
  return t.run(({ db }) => db.query("sessions").collect());
}

async function expectNoEmailCode(t: Deployment) {
  expect(outbound.filter((request) => request.url === RESEND)).toEqual([]);
  const rows = await attempts(t);
  // Leaving for an identity provider advances `codeGeneration` (so no code reserved earlier can be stored), but sends nothing.
  expect(rows.every((row) => row.codeDigest === undefined && row.codeExpiresAt === undefined && (row.codesSent ?? 0) === 0)).toBe(true);
  const sendLimits = await t.run(({ db }) => db.query("signInLimits").collect());
  expect(sendLimits.filter(({ key }) => key.startsWith("send:"))).toEqual([]);
}

async function refusedCallback(response: Response) {
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(response.status).toBeLessThan(500);
  expect(response.headers.get("Content-Type")).toContain("text/html");
  expect(response.headers.get("Location")).toBeNull();
  const page = await response.text();
  expect(page).not.toContain("window.opener.postMessage");
  return page;
}

async function expectNoIdentity(t: Deployment) {
  expect(await sessions(t)).toEqual([]);
  expect(await t.run(({ db }) => db.query("reviewers").collect())).toEqual([]);
  expect(await t.run(({ db }) => db.query("siteGrants").collect())).toEqual([]);
}

async function emailedCode(mailCount = 1) {
  const sent = outbound.filter((request) => request.url === RESEND);
  expect(sent).toHaveLength(mailCount);
  const last = sent.at(-1);
  assert.ok(last);
  const { to, subject } = await last.json();
  assert.ok(typeof subject === "string");
  const code = /^(\d{6}) is your Critiqs sign-in code/.exec(subject)?.[1];
  assert.ok(code, "Expected a six-digit code in the sign-in email");
  return { code, to };
}

describe("WorkOS deployment settings", () => {
  test("advertises SSO with both credentials without publishing the API key", async () => {
    const response = await setup().fetch("/critiqs/config");
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(JSON.parse(body)).toMatchObject({ sso: true });
    expect(body).not.toContain(API_KEY);
  });

  test.each([
    ["WORKOS_API_KEY", undefined],
    ["WORKOS_API_KEY", ""],
    ["WORKOS_CLIENT_ID", undefined],
    ["WORKOS_CLIENT_ID", ""],
  ])("an unavailable credential (%s = %p) leaves enforced domains on popup and panel email sign-in", async (key, value) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
    const t = setup();
    expect((await (await t.fetch("/critiqs/config")).json()).sso).toBeFalsy();
    expect((await t.fetch("/auth/sso/callback")).status).toBe(503);
    const org = await organization(t);
    await configure(t, org, { enforced: true });
    await expect(t.withIdentity(owner).action(portalLink, org)).rejects.toThrow(/enterprise sso is not configured/i);

    const browser = await popup(t);
    const sent = await enterEmail(t, browser);
    expect(sent.status).toBe(200);
    expect(await sent.text()).toContain("a 6-digit code is on its way");
    const { code, to } = await emailedCode();
    expect(to).toEqual([EMAIL]);
    const named = await form(t, "/auth/code", { attempt: browser.key, code }, browser.cookie);
    expect(await named.text()).toContain("Choose your display name");
    const consent = await form(t, "/auth/name", { attempt: browser.key, name: "Alice" }, browser.cookie);
    const tokens = popupTokens(await (await decide(t, browser, await consent.text())).text());
    expect(await verifiedClaims(t, tokens.accessToken)).toMatchObject({ email: EMAIL });

    const panel = await postJson(t, "/auth/panel/email", { email: EMAIL });
    expect(panel.status).toBe(200);
    const { attempt } = await panel.json();
    const panelMail = await emailedCode(2);
    expect(panelMail.to).toEqual([EMAIL]);
    const signedIn = await postJson(t, "/auth/panel/code", { attempt, code: panelMail.code });
    expect(signedIn.status).toBe(200);
    const panelTokens = readTokens(await signedIn.json());
    expect(await verifiedClaims(t, panelTokens.accessToken)).toMatchObject({ email: EMAIL, origin: PANEL });
    expect(workosCalls()).toEqual([]);
  });

  test("uses the default WorkOS API base with no override", async () => {
    delete process.env.WORKOS_API_BASE;
    const { t, admin, org } = await enterprise();
    const browser = await popup(t);
    const { url, state } = await authorize(t, browser);
    expect(url.origin + url.pathname).toBe(`${DEFAULT_API_BASE}/sso/authorize`);
    expect((await callback(t, state, browser.cookie)).status).toBe(200);
    expect(await admin.action(portalLink, org)).toEqual({ link: PORTAL_LINK });
    expect(outbound.map((request) => request.url)).toEqual([
      `${DEFAULT_API_BASE}/sso/token`,
      `${DEFAULT_API_BASE}/portal/generate_link`,
    ]);
  });
});

describe("Organization SSO settings", () => {
  test("an admin reads normalized settings, toggles them, and sees removal", async () => {
    const t = setup();
    const org = await organization(t);
    const admin = t.withIdentity(owner);
    expect(await admin.query(getSso, org)).toEqual({ configured: false, sso: null });
    await expect(admin.mutation(setEnabled, { ...org, enabled: true })).rejects.toThrow();

    await configure(t, org, { domains: ["  Acme.COM ", "Sales.Acme.COM"], workosConnectionId: CONNECTION });
    expect(await admin.query(getSso, org)).toEqual({
      configured: true,
      sso: {
        domains: ["acme.com", "sales.acme.com"],
        workosOrganizationId: WORKOS_ORG,
        workosConnectionId: CONNECTION,
        enabled: true,
        enforced: false,
        updatedAt: expect.any(Number),
      },
    });

    await admin.mutation(setEnabled, { ...org, enabled: true, enforced: true });
    expect(await admin.query(getSso, org)).toMatchObject({ sso: { enabled: true, enforced: true } });
    await admin.mutation(setEnabled, { ...org, enabled: false, enforced: false });
    expect(await admin.query(getSso, org)).toMatchObject({ sso: { enabled: false, enforced: false } });

    await t.mutation(removeSso, org);
    expect(await admin.query(getSso, org)).toEqual({ configured: false, sso: null });
  });

  test("a partial update changes only the setting given, and requiring SSO needs it on", async () => {
    const { org, admin } = await enterprise({ enabled: true, enforced: false });
    await admin.mutation(setEnabled, { ...org, enforced: true });
    expect(await admin.query(getSso, org)).toMatchObject({ sso: { enabled: true, enforced: true } });
    await admin.mutation(setEnabled, { ...org, enabled: false });
    expect(await admin.query(getSso, org)).toMatchObject({ sso: { enabled: false, enforced: true } });
    await admin.mutation(setEnabled, { ...org, enforced: false });
    expect(await admin.query(getSso, org)).toMatchObject({ sso: { enabled: false, enforced: false } });

    await expect(admin.mutation(setEnabled, { ...org, enforced: true })).rejects.toMatchObject({
      data: { code: "invalid", message: "Turn on SSO before requiring it." },
    });
    expect(await admin.query(getSso, org)).toMatchObject({ sso: { enabled: false, enforced: false } });
    await expect(admin.mutation(setEnabled, org)).rejects.toMatchObject({ data: { code: "invalid", message: "Choose a setting to change." } });
    expect(await admin.query(getSso, org)).toMatchObject({ sso: { enabled: false, enforced: false } });
  });

  test("an address's domain matches its claimed domain with or without a trailing dot", () => {
    const claimed = normalizeDomain("acme.com");
    assert.ok(claimed);
    expect(emailDomain("alice@acme.com")).toBe(claimed);
    expect(emailDomain("alice@acme.com.")).toBe(claimed);
    expect(emailDomain("alice@acme.com..")).toBe("acme.com");
  });

  test.each(["localhost", "ac me.com", "*.acme.com", "acme.com/path", "https://acme.com", "127.0.0.1", "2001:db8::1"])(
    "refuses invalid domain %s without replacing existing settings",
    async (domain) => {
      const { t, org, admin } = await enterprise();
      await expect(configure(t, org, { domains: ["new.acme.com", domain] })).rejects.toThrow();
      expect(await admin.query(getSso, org)).toMatchObject({ sso: { domains: ["acme.com"], workosConnectionId: null } });
    },
  );

  test.each([
    "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "yahoo.com",
    "icloud.com", "me.com", "proton.me", "protonmail.com", "aol.com",
  ])("refuses the consumer domain %s even with mixed case and whitespace", async (domain) => {
    const t = setup();
    const org = await organization(t);
    await expect(configure(t, org, { domains: [` ${domain.toUpperCase()} `] })).rejects.toThrow();
    expect(await t.withIdentity(owner).query(getSso, org)).toEqual({ configured: false, sso: null });
  });

  test("another organization cannot take a claimed domain until it is replaced or removed", async () => {
    const { t, org, admin } = await enterprise({ enabled: false, domains: ["acme.com", "sales.acme.com"] });
    const other = await organization(t, outsider, "Other");
    const otherAdmin = t.withIdentity(outsider);
    const claim = (domains: string[]) => configure(t, other, { domains, workosOrganizationId: "org_other" });

    await expect(claim(["  ACME.COM "])).rejects.toThrow();
    expect(await otherAdmin.query(getSso, other)).toEqual({ configured: false, sso: null });

    await configure(t, org, { domains: ["sales.acme.com"] });
    expect(await admin.query(getSso, org)).toMatchObject({ sso: { domains: ["sales.acme.com"] } });
    await claim(["acme.com"]);
    await expect(claim(["acme.com", "sales.acme.com"])).rejects.toThrow();
    expect(await otherAdmin.query(getSso, other)).toMatchObject({ sso: { domains: ["acme.com"] } });

    await t.mutation(removeSso, org);
    await claim(["acme.com", "sales.acme.com"]);
    expect(await otherAdmin.query(getSso, other)).toMatchObject({ sso: { domains: ["acme.com", "sales.acme.com"] } });
  });

  test.each([
    ["signed out", undefined, "unauthenticated"],
    ["a member", member, "forbidden"],
    ["an admin of another organization", outsider, "forbidden"],
  ] as const)("refuses SSO settings and the Admin Portal to %s", async (_role, identity, code) => {
    const { t, org, admin } = await enterprise();
    await organization(t, outsider, "Other");
    await t.run(async ({ db }) => {
      const { tokenIdentifier, name, email } = member;
      const userId = await db.insert("users", { tokenIdentifier, name, email, imageUrl: null });
      await db.insert("memberships", { ...org, userId, role: "member", createdAt: Date.now() });
    });
    const caller = identity === undefined ? t : t.withIdentity(identity);
    await expect(caller.query(getSso, org)).rejects.toMatchObject({ data: { code } });
    await expect(caller.mutation(setEnabled, { ...org, enabled: false })).rejects.toMatchObject({ data: { code } });
    await expect(caller.action(portalLink, org)).rejects.toMatchObject({ data: { code } });
    expect(await admin.query(getSso, org)).toMatchObject({ sso: { enabled: true } });
    expect(outbound).toEqual([]);
  });

  test("an admin generates a WorkOS portal link with default SSO intent or explicit Directory Sync intent", async () => {
    const { org, admin } = await enterprise();
    const returnUrl = "https://critiqs.example/settings?tab=sso#organization";
    expect(await admin.action(portalLink, org)).toEqual({ link: PORTAL_LINK });
    expect(await admin.action(portalLink, { ...org, intent: "dsync", returnUrl })).toEqual({ link: PORTAL_LINK });
    expect(outbound).toHaveLength(2);
    for (const request of outbound) {
      expect(request.url).toBe(`${API_BASE}/portal/generate_link`);
      expect(request.method).toBe("POST");
      expect(request.headers.get("Authorization")).toBe(`Bearer ${API_KEY}`);
      expect(request.headers.get("Content-Type")).toContain("application/json");
    }
    expect(await outbound[0]!.json()).toEqual({ organization: WORKOS_ORG, intent: "sso" });
    expect(await outbound[1]!.json()).toEqual({ organization: WORKOS_ORG, intent: "dsync", return_url: returnUrl });
  });

  test.each(["javascript:alert(1)", "http://evil.example", "http://127.0.0.1:5299/settings", "/settings", "//evil.example/settings", "not a URL"])(
    "rejects Admin Portal return URL %p before contacting WorkOS",
    async (returnUrl) => {
      const { org, admin } = await enterprise();
      await expect(admin.action(portalLink, { ...org, returnUrl })).rejects.toThrow();
      expect(outbound).toEqual([]);
    },
  );

  test("allows loopback HTTP as the Admin Portal return URL on a local deployment", async () => {
    process.env.CRITIQS_AUTH_ISSUER = "http://127.0.0.1:3211";
    const { org, admin } = await enterprise();
    const returnUrl = "http://127.0.0.1:5299/settings";
    expect(await admin.action(portalLink, { ...org, returnUrl })).toEqual({ link: PORTAL_LINK });
    expect(await outbound[0]!.json()).toMatchObject({ return_url: returnUrl });
  });
});

describe("Choosing a sign-in method", () => {
  test.each([
    ["organization", undefined],
    ["connection", CONNECTION],
  ] as const)("redirects to WorkOS by %s without sending a code or leaking the popup's secrets", async (selector, connection) => {
    const { t } = await enterprise({ domains: [" ACME.com "], workosConnectionId: connection });
    const browser = await popup(t);
    const { url, state } = await authorize(t, browser, " Alice@ACME.com ");
    expect(url.origin + url.pathname).toBe(`${API_BASE}/sso/authorize`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: CLIENT_ID,
      redirect_uri: `${ISSUER}/auth/sso/callback`,
      response_type: "code",
      [selector]: connection ?? WORKOS_ORG,
    });
    expect(url.searchParams.has(selector === "organization" ? "connection" : "organization")).toBe(false);
    const expected = new URL("/sso/authorize", API_BASE);
    for (const [name, value] of Object.entries({
      client_id: CLIENT_ID,
      redirect_uri: `${ISSUER}/auth/sso/callback`,
      response_type: "code",
      state,
      [selector]: connection ?? WORKOS_ORG,
    })) {
      expected.searchParams.set(name, value);
    }
    expect(url.href).toBe(expected.href);
    expect(decodeURIComponent(url.href)).not.toContain(browser.key);
    expect(decodeURIComponent(url.href)).not.toContain(browser.cookie.split("=")[1]!);
    expect(decodeURIComponent(url.href).toLowerCase()).not.toContain(EMAIL);
    expect(decodeURIComponent(url.href)).not.toContain(API_KEY);
    expect(state).not.toBe(CLIENT_STATE);
    expect((await beginSso(t)).state).not.toBe(state);
    expect(JSON.stringify(await attempts(t))).not.toContain(state);
    await expectNoEmailCode(t);
    expect(workosCalls()).toEqual([]);
  });

  test.each([
    ["a disabled SSO domain", EMAIL],
    ["an unrelated domain", "alice@other.example"],
    ["a suffix lookalike", "alice@acme.com.other.example"],
  ])("sends an email code for %s", async (kind, email) => {
    const { t } = await enterprise({ enabled: kind !== "a disabled SSO domain", enforced: true });
    const response = await enterEmail(t, await popup(t), email);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("a 6-digit code is on its way");
    expect((await emailedCode()).to).toEqual([email]);
    expect(workosCalls()).toEqual([]);
  });

  test("an address whose domain ends in a dot is still sent to its organization's SSO", async () => {
    const { t } = await enterprise({ enforced: true });
    const { url } = await authorize(t, await popup(t), "alice@ACME.com.");
    expect(url.origin + url.pathname).toBe(`${API_BASE}/sso/authorize`);
    await expectNoEmailCode(t);
  });

  test("the continuation page escapes its address and refuses other schemes", async () => {
    const location = `${API_BASE}/sso/authorize?state=a"b'c<d>&organization=${WORKOS_ORG}`;
    const page = await redirectPage(location).text();
    expect(page).toContain(`content="0;url=${API_BASE}/sso/authorize?state=a%22b%27c%3Cd%3E&#38;organization=${WORKOS_ORG}"`);
    expect(page).not.toContain('a"b');
    expect(await continuation(redirectPage(location))).toBe(new URL(location).href);
    for (const unsafe of ["javascript:alert(1)", "data:text/html,<script>alert(1)</script>", "vbscript:msgbox(1)", "/relative"]) {
      expect(() => redirectPage(unsafe)).toThrow();
    }
  });

  test("enforced SSO refuses panel and direct code preparation without sending, storing or counting a code", async () => {
    const { t } = await enterprise({ enforced: true });
    const response = await postJson(t, "/auth/panel/email", { email: " Alice@ACME.com " });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
    expect(await response.json()).toMatchObject({ error: "sso-required" });

    const browser = await popup(t);
    const bindingHash = await hashSecret(browser.cookie.slice("critiqs_sign_in=".length));
    const result = await t.mutation(internal.signIn.prepareCode, { key: browser.key, bindingHash, email: EMAIL });
    expect(result).toMatchObject({ status: "sso-required" });
    await expectNoEmailCode(t);
    expect(workosCalls()).toEqual([]);
  });

  test("optional SSO still redirects the popup and leaves email codes available in the panel and to prepareCode", async () => {
    const { t } = await enterprise({ enforced: false });
    await beginSso(t);
    const browser = await popup(t);
    const bindingHash = await hashSecret(browser.cookie.slice("critiqs_sign_in=".length));
    const prepared = await t.mutation(internal.signIn.prepareCode, { key: browser.key, bindingHash, email: EMAIL });
    expect(prepared).toMatchObject({ status: "ready" });

    const response = await postJson(t, "/auth/panel/email", { email: EMAIL });
    expect(response.status).toBe(200);
    expect((await emailedCode()).to).toEqual([EMAIL]);
    expect(workosCalls()).toEqual([]);
  });
});

describe("Completing WorkOS sign-in", () => {
  test("exchanges the code, asks for site consent, and issues Critiqs tokens that refresh from the site", async () => {
    const { t } = await enterprise({ workosConnectionId: CONNECTION });
    profile.email = " Alice@ACME.com ";
    const sso = await beginSso(t);
    const response = await callback(t, sso.state, sso.cookie);
    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).toContain("Allow this site to use Critiqs?");
    expect(page).toContain(PROTOTYPE);
    expect(page).toContain("Alice Ng");
    expect(page).not.toContain("window.opener.postMessage");
    expect(await sessions(t)).toEqual([]);

    expect(outbound).toHaveLength(1);
    const [request] = outbound;
    assert.ok(request);
    expect(request.url).toBe(`${API_BASE}/sso/token`);
    expect(request.method).toBe("POST");
    expect(request.headers.get("Content-Type")).toContain("application/x-www-form-urlencoded");
    expect(Object.fromEntries(await request.formData())).toMatchObject({
      client_id: CLIENT_ID,
      client_secret: API_KEY,
      grant_type: "authorization_code",
      code: AUTHORIZATION_CODE,
    });

    const tokens = popupTokens(await (await decide(t, sso, page)).text());
    expect(await verifiedClaims(t, tokens.accessToken)).toMatchObject({ email: EMAIL, name: "Alice Ng", origin: PROTOTYPE });
    expect(tokens.refreshToken).not.toBe(WORKOS_TOKEN);
    const refresh = (origin: string) => postJson(t, "/auth/refresh", { refreshToken: tokens.refreshToken }, origin);
    expect((await refresh("https://other.example")).status).toBe(401);
    const renewed = await refresh(PROTOTYPE);
    expect(renewed.status).toBe(200);
    const next = readTokens(await renewed.json());
    expect(next.refreshToken).not.toBe(tokens.refreshToken);
    expect(await verifiedClaims(t, next.accessToken)).toMatchObject({ email: EMAIL, origin: PROTOTYPE });
  });

  test.each([
    ["missing", undefined, undefined],
    ["invalid", "x".repeat(61), "Ng"],
  ])("a new reviewer chooses a display name when the WorkOS name is %s", async (_kind, firstName, lastName) => {
    const { t } = await enterprise();
    profile.first_name = firstName;
    profile.last_name = lastName;

    const sso = await beginSso(t);
    const response = await callback(t, sso.state, sso.cookie);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Choose your display name");
    await expectNoIdentity(t);
    const named = await form(t, "/auth/name", { attempt: sso.key, name: "Alice N." }, sso.cookie);
    const tokens = popupTokens(await (await decide(t, sso, await named.text())).text());
    expect(await verifiedClaims(t, tokens.accessToken)).toMatchObject({ email: EMAIL, name: "Alice N." });
  });

  test("declining site consent after SSO delivers no tokens or site grant", async () => {
    const { t } = await enterprise();
    const sso = await beginSso(t);
    const consent = await (await callback(t, sso.state, sso.cookie)).text();
    const declined = await decide(t, sso, consent, "cancel");
    expect(delivery(await declined.text())).toEqual({
      origin: PROTOTYPE,
      message: { type: "critiqs:sign-in", state: CLIENT_STATE, error: "cancelled" },
    });
    expect(await sessions(t)).toEqual([]);
    expect(await t.run(({ db }) => db.query("siteGrants").collect())).toEqual([]);
  });

  test.each([false, true])("SSO device approval respects keepSignedIn=%p and delivers only to the polling device", async (keepSignedIn) => {
    const { t } = await enterprise({ workosConnectionId: CONNECTION });
    const started = await postJson(t, "/auth/device/start", { keepSignedIn });
    expect(started.status).toBe(200);
    const { userCode, deviceCode } = await started.json();
    const browser = await browserAttempt(await form(t, "/auth/device", { user_code: userCode }));
    const { state } = await authorize(t, browser);
    const response = await callback(t, state, browser.cookie);
    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).toContain(keepSignedIn ? "Approve Critiqs access?" : "Approve Critiqs setup?");
    expect(page).toContain(EMAIL);
    expect(page).not.toContain("window.opener.postMessage");
    expect(await sessions(t)).toEqual([]);

    const poll = () => postJson(t, "/auth/device/token", { deviceCode });
    expect(await (await poll()).json()).toMatchObject({ error: "authorization_pending" });
    const approval = await decide(t, browser, page, "approve", "/auth/device/decision");
    expect(await approval.text()).toContain(keepSignedIn ? "Access approved" : "Setup approved");
    await t.run(async ({ db }) => {
      for (const grant of await db.query("deviceGrants").collect()) await db.patch(grant._id, { lastPolledAt: 0 });
    });
    const redeemed = await poll();
    expect(redeemed.status).toBe(200);
    const tokens = await redeemed.json();
    expect(tokens.reviewer).toEqual({ name: "Alice Ng", email: EMAIL });
    expect(await verifiedClaims(t, tokens.accessToken)).toMatchObject({ email: EMAIL, origin: ISSUER });
    if (keepSignedIn) {
      const { refreshToken } = readTokens(tokens);
      expect((await postJson(t, "/auth/refresh", { refreshToken }, ISSUER)).status).toBe(200);
    } else {
      expect(tokens.refreshToken).toBeUndefined();
      expect(await sessions(t)).toEqual([]);
    }
    expect(await (await poll()).json()).toMatchObject({ error: "invalid_grant" });
    expect(await t.run(({ db }) => db.query("siteGrants").collect())).toEqual([]);
    await expectNoEmailCode(t);
  });

  test("an email-code reviewer keeps their subject, display name, projects, comments and remembered site after switching to Okta", async () => {
    const t = setup();
    const email = "dana@acme.com";
    const browser = await popup(t);
    expect((await enterEmail(t, browser, email)).status).toBe(200);
    const { code } = await emailedCode();
    const verified = await form(t, "/auth/code", { attempt: browser.key, code }, browser.cookie);
    expect(await verified.text()).toContain("Choose your display name");
    const named = await form(t, "/auth/name", { attempt: browser.key, name: "Dana From Critiqs" }, browser.cookie);
    const first = popupTokens(await (await decide(t, browser, await named.text())).text());
    const claims = await verifiedClaims(t, first.accessToken);
    const signedIn = (identity: { sub: string; name: string; email: string }) => t.withIdentity({
      subject: identity.sub,
      tokenIdentifier: `${ISSUER}|${identity.sub}`,
      name: identity.name,
      email: identity.email,
      email_verified: true,
    });
    const dana = signedIn(claims);
    const projectId = await dana.mutation(api.projects.create, { name: "Pilot" });
    const threadId = await dana.mutation(api.threads.create, {
      projectId, anchor, body: "Keep this feedback", tags: [], capture: { status: "failed", failureReason: "Unavailable" },
    });

    await configure(t, await organization(t), { workosConnectionId: CONNECTION, enforced: true });
    profile = { ...profile, id: "prof_dana", idp_id: "okta_dana", email: " DANA@ACME.COM ", first_name: "Different", last_name: "Provider Name" };
    const sso = await beginSso(t, email);
    const completed = await callback(t, sso.state, sso.cookie);
    const second = popupTokens(await completed.text());
    const next = await verifiedClaims(t, second.accessToken);
    expect(next).toMatchObject({ sub: claims.sub, email, name: "Dana From Critiqs", profile_version: claims.profile_version });
    expect(await t.run(({ db }) => db.query("reviewers").collect())).toEqual([
      expect.objectContaining({ _id: claims.sub, email, name: "Dana From Critiqs" }),
    ]);
    const returningDana = signedIn(next);
    expect(await returningDana.query(api.projects.get, { projectId })).toMatchObject({ name: "Pilot", isOwner: true });
    expect(await returningDana.query(api.threads.get, {
      threadId, paginationOpts: { numItems: 10, cursor: null },
    })).toMatchObject({ page: [expect.objectContaining({ body: "Keep this feedback", isMine: true })] });
    expect(outbound.map((request) => request.url)).toEqual([RESEND, `${API_BASE}/sso/token`]);
  });
});

describe("WorkOS callback security", () => {
  test("rejects a stolen callback in browsers with no cookie or a different live cookie", async () => {
    const { t } = await enterprise();
    const victim = await beginSso(t);
    const other = await beginSso(t);
    for (const cookie of [undefined, other.cookie]) {
      expect(await refusedCallback(await callback(t, victim.state, cookie))).toMatch(/expired|invalid/i);
    }
    expect(outbound).toEqual([]);
    await expectNoIdentity(t);
    expect(await (await callback(t, victim.state, victim.cookie)).text()).toContain("Allow this site to use Critiqs?");
  });

  test("rejects unknown or missing state before exchanging the code", async () => {
    const { t } = await enterprise();
    const { cookie } = await beginSso(t);
    await refusedCallback(await callback(t, "unknown-state", cookie));
    await refusedCallback(await t.fetch(`/auth/sso/callback?code=${AUTHORIZATION_CODE}`, { headers: { Cookie: cookie } }));
    expect(outbound).toEqual([]);
    await expectNoIdentity(t);
  });

  test("a live browser cookie cannot revive an expired SSO attempt", async () => {
    const { t } = await enterprise();
    const sso = await beginSso(t);
    await t.run(async ({ db }) => {
      const attempt = await db.query("signInAttempts").withIndex("by_key", (q) => q.eq("key", sso.key)).unique();
      assert.ok(attempt);
      await db.patch(attempt._id, { createdAt: Date.now() - 60 * 60 * 1000 });
    });
    await refusedCallback(await callback(t, sso.state, sso.cookie));
    expect(outbound).toEqual([]);
    await expectNoIdentity(t);
  });

  test("a callback consumes its state before site consent, and replay cannot mint another session", async () => {
    const { t } = await enterprise();
    const sso = await beginSso(t);
    const complete = () => callback(t, sso.state, sso.cookie);
    const consent = await (await complete()).text();
    expect(consent).toContain("Allow this site to use Critiqs?");
    await refusedCallback(await complete());
    expect(await sessions(t)).toEqual([]);
    popupTokens(await (await decide(t, sso, consent)).text());
    await refusedCallback(await complete());
    expect(workosCalls()).toHaveLength(1);
    expect(await sessions(t)).toHaveLength(1);
  });

  test.each([
    ["different domain", { email: "bob@other.com" }],
    ["different domain enabled in the same organization", { email: "bob@sales.acme.com" }],
    ["malformed email", { email: "alice ng@acme.com" }],
    ["missing email", { email: undefined }],
    ["wrong WorkOS organization", { organization_id: "org_other" }],
    ["missing WorkOS organization", { organization_id: undefined }],
    ["wrong WorkOS connection", { connection_id: "conn_other" }],
    ["missing required WorkOS connection", { connection_id: undefined }],
  ])("rejects a WorkOS profile with %s before creating an identity or session", async (_reason, fields) => {
    const { t } = await enterprise({ domains: ["acme.com", "sales.acme.com"], workosConnectionId: CONNECTION });
    profile = { ...profile, ...fields };
    const sso = await beginSso(t);
    await refusedCallback(await callback(t, sso.state, sso.cookie));
    expect(workosCalls()).toHaveLength(1);
    await expectNoIdentity(t);
  });

  test("a WorkOS error page cannot reflect query parameters as executable HTML", async () => {
    const { t } = await enterprise();
    const sso = await beginSso(t);
    const response = await callback(t, sso.state, sso.cookie, {
      error: "<script>alert(1)</script>",
      error_description: "<b>bad</b>",
    });
    expect(response.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
    const page = await refusedCallback(response);
    expect(page).not.toMatch(/<script(?:\s|>)/i);
    expect(page).not.toContain("<b>bad</b>");
    expect(outbound).toEqual([]);
    await expectNoIdentity(t);
  });

  test("rejects a callback when the organization disables SSO after redirect", async () => {
    const { t, org, admin } = await enterprise();
    const sso = await beginSso(t);
    await admin.mutation(setEnabled, { ...org, enabled: false });
    await refusedCallback(await callback(t, sso.state, sso.cookie));
    await expectNoIdentity(t);
  });

  test("a domain removed while the WorkOS exchange is in flight cannot create a session", async () => {
    const { t, org } = await enterprise({ domains: ["acme.com", "sales.acme.com"] });
    const sso = await beginSso(t);
    exchange = async () => {
      await configure(t, org, { domains: ["sales.acme.com"] });
      return workosTokenResponse();
    };
    await refusedCallback(await callback(t, sso.state, sso.cookie));
    expect(workosCalls()).toHaveLength(1);
    await expectNoIdentity(t);
  });

  test("a failed token exchange cannot verify the sign-in", async () => {
    const { t } = await enterprise();
    const sso = await beginSso(t);
    exchange = () => Response.json({ error: "invalid_grant" }, { status: 400 });
    await refusedCallback(await callback(t, sso.state, sso.cookie));
    expect(workosCalls()).toHaveLength(1);
    await expectNoIdentity(t);
  });
});

describe("Enforcing SSO while an email-code sign-in is under way", () => {
  // The organization has SSO set up but off, so its addresses get codes; then an admin turns it on, enforced.
  async function enforceLater() {
    const setUp = await enterprise({ enabled: false, enforced: true });
    const enforce = () => setUp.admin.mutation(setEnabled, { ...setUp.org, enabled: true });
    return { ...setUp, enforce };
  }

  async function expectSsoRequired(response: Response) {
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("Sign in with your organization");
  }

  test("a popup code sent before enforcement no longer verifies, even when typed again", async () => {
    const { t, enforce } = await enforceLater();
    const browser = await popup(t);
    expect((await enterEmail(t, browser)).status).toBe(200);
    const { code } = await emailedCode();
    await enforce();
    const typeCode = () => form(t, "/auth/code", { attempt: browser.key, code }, browser.cookie);
    await expectSsoRequired(await typeCode());
    expect(await (await typeCode()).text()).not.toContain("Choose your display name");
    await expectNoIdentity(t);
    expect(workosCalls()).toEqual([]);
  });

  test("a panel code sent before enforcement no longer verifies", async () => {
    const { t, enforce } = await enforceLater();
    const sent = await postJson(t, "/auth/panel/email", { email: EMAIL });
    expect(sent.status).toBe(200);
    const { attempt } = await sent.json();
    const { code } = await emailedCode();
    await enforce();
    const refused = await postJson(t, "/auth/panel/code", { attempt, code });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: "sso-required" });
    await expectNoIdentity(t);
  });

  test("a new reviewer verified before enforcement can't finish choosing a name", async () => {
    const { t, enforce } = await enforceLater();
    const browser = await popup(t);
    await enterEmail(t, browser);
    const { code } = await emailedCode();
    const verified = await form(t, "/auth/code", { attempt: browser.key, code }, browser.cookie);
    expect(await verified.text()).toContain("Choose your display name");
    await enforce();
    await expectSsoRequired(await form(t, "/auth/name", { attempt: browser.key, name: "Alice" }, browser.cookie));
    await expectNoIdentity(t);
  });

  test("a reviewer verified by code before enforcement can't allow the site afterwards", async () => {
    const { t, enforce } = await enforceLater();
    await t.run(({ db }) => db.insert("reviewers", { email: EMAIL, name: "Alice", nameVersion: 1, createdAt: Date.now() }));
    const browser = await popup(t);
    await enterEmail(t, browser);
    const { code } = await emailedCode();
    const consent = await (await form(t, "/auth/code", { attempt: browser.key, code }, browser.cookie)).text();
    expect(consent).toContain("Allow this site to use Critiqs?");
    await enforce();
    const allowed = await (await decide(t, browser, consent)).text();
    expect(allowed).not.toContain("window.opener.postMessage");
    expect(allowed).toContain("Sign-in expired");
    expect(await sessions(t)).toEqual([]);
    expect(await t.run(({ db }) => db.query("siteGrants").collect())).toEqual([]);
  });
});

describe("Enforcing SSO after a device was approved with an email code", () => {
  test.each([false, true])("the poll refuses an approval made before enforcement (keepSignedIn=%p)", async (keepSignedIn) => {
    const { t, org, admin } = await enterprise({ enabled: false, enforced: true });
    await t.run(({ db }) => db.insert("reviewers", { email: EMAIL, name: "Alice", nameVersion: 1, createdAt: Date.now() }));
    const { userCode, deviceCode } = await (await postJson(t, "/auth/device/start", { keepSignedIn })).json();
    const browser = await browserAttempt(await form(t, "/auth/device", { user_code: userCode }));
    expect((await enterEmail(t, browser)).status).toBe(200);
    const { code } = await emailedCode();
    const page = await (await form(t, "/auth/code", { attempt: browser.key, code }, browser.cookie)).text();
    const approval = await decide(t, browser, page, "approve", "/auth/device/decision");
    expect(await approval.text()).toContain(keepSignedIn ? "Access approved" : "Setup approved");

    await admin.mutation(setEnabled, { ...org, enabled: true });
    const poll = () => postJson(t, "/auth/device/token", { deviceCode });
    const refused = await poll();
    expect(refused.status).toBe(400);
    const body = await refused.json();
    expect(body).toMatchObject({ error: "access_denied" });
    expect(body.accessToken).toBeUndefined();
    expect(await sessions(t)).toEqual([]);
    expect(await t.run(({ db }) => db.query("deviceGrants").collect())).toEqual([]);
    expect(await (await poll()).json()).toMatchObject({ error: "invalid_grant" });
    expect(workosCalls()).toEqual([]);
  });
});

describe("SSO turned off or the domain released after the identity provider verified the address", () => {
  // Each way an operator or admin can take SSO away from the domain after `completeSso`.
  const changes = [
    ["SSO is turned off", async ({ admin, org }: Changeable) => {
      await admin.mutation(setEnabled, { ...org, enabled: false });
    }],
    ["the domain is removed", async ({ t, org }: Changeable) => {
      await configure(t, org, { domains: ["sales.acme.com"] });
    }],
    ["another organization claims the domain", async ({ t }: Changeable) => {
      const other = await organization(t, outsider, "Other");
      await t.run(async ({ db }) => {
        for (const row of await db.query("ssoDomains").collect()) await db.delete(row._id);
      });
      await configure(t, other, { workosOrganizationId: "org_other" });
    }],
  ] as const;
  type Changeable = Awaited<ReturnType<typeof enterprise>>;

  async function approvalPage(t: Deployment, keepSignedIn = false) {
    const { userCode, deviceCode } = await (await postJson(t, "/auth/device/start", { keepSignedIn })).json();
    const browser = await browserAttempt(await form(t, "/auth/device", { user_code: userCode }));
    const { state } = await authorize(t, browser);
    const page = await (await callback(t, state, browser.cookie)).text();
    expect(page).toContain(keepSignedIn ? "Approve Critiqs access?" : "Approve Critiqs setup?");
    return { browser, deviceCode, page, poll: () => postJson(t, "/auth/device/token", { deviceCode }) };
  }

  test.each(changes)("a new reviewer can't finish choosing a name when %s", async (_change, change) => {
    const setUp = await enterprise({ domains: ["acme.com", "sales.acme.com"] });
    const { t } = setUp;
    profile.first_name = undefined;
    profile.last_name = undefined;
    const sso = await beginSso(t);
    expect(await (await callback(t, sso.state, sso.cookie)).text()).toContain("Choose your display name");
    await change(setUp);
    const named = await form(t, "/auth/name", { attempt: sso.key, name: "Alice" }, sso.cookie);
    const page = await named.text();
    expect(page).toContain("Sign-in expired");
    expect(page).not.toContain("window.opener.postMessage");
    await expectNoIdentity(t);
  });

  test.each(changes)("allowing the site starts no session when %s", async (_change, change) => {
    const setUp = await enterprise({ domains: ["acme.com", "sales.acme.com"] });
    const { t } = setUp;
    const sso = await beginSso(t);
    const consent = await (await callback(t, sso.state, sso.cookie)).text();
    expect(consent).toContain("Allow this site to use Critiqs?");
    await change(setUp);
    const allowed = await (await decide(t, sso, consent)).text();
    expect(allowed).toContain("Sign-in expired");
    expect(allowed).not.toContain("window.opener.postMessage");
    expect(await sessions(t)).toEqual([]);
    expect(await t.run(({ db }) => db.query("siteGrants").collect())).toEqual([]);
  });

  test.each(changes)("a site allowed before starts no session when %s between the callback's two steps", async (_change, change) => {
    // The callback verifies the address and, for a remembered site, finishes in a second mutation; settings can change in between.
    const setUp = await enterprise({ domains: ["acme.com", "sales.acme.com"] });
    const { t } = setUp;
    const subject = await t.run(({ db }) => db.insert("reviewers", { email: EMAIL, name: "Alice", nameVersion: 1, createdAt: Date.now() }));
    await t.run(({ db }) => db.insert("siteGrants", { subject, origin: PROTOTYPE, grantedAt: Date.now() }));
    const sso = await beginSso(t);
    const bindingHash = await hashSecret(sso.cookie.slice("critiqs_sign_in=".length));
    const claimed = await t.mutation(internal.signIn.claimSso, { stateHash: await hashSecret(sso.state), bindingHash });
    expect(claimed).toEqual({ key: sso.key, generation: expect.any(Number) });
    assert.ok(claimed !== null);
    const completed = await t.mutation(internal.signIn.completeSso, {
      key: sso.key,
      bindingHash,
      generation: claimed.generation,
      consentHash: await hashSecret("consent"),
      profile: { email: EMAIL, firstName: "Alice", lastName: "Ng", organizationId: WORKOS_ORG, connectionId: CONNECTION },
    });
    expect(completed).toMatchObject({ status: "verified", allowed: true });
    await change(setUp);
    const finished = await t.mutation(internal.signIn.finishAttempt, {
      key: sso.key, bindingHash, consentHash: null, allow: true, refreshHash: await hashSecret("refresh"),
    });
    expect(finished).toBeNull();
    expect(await sessions(t)).toEqual([]);
  });

  test.each(changes)("a device can't be approved when %s", async (_change, change) => {
    const setUp = await enterprise({ domains: ["acme.com", "sales.acme.com"] });
    const { t } = setUp;
    const device = await approvalPage(t, true);
    await change(setUp);
    const approval = await (await decide(t, device.browser, device.page, "approve", "/auth/device/decision")).text();
    expect(approval).not.toContain("Access approved");
    expect(approval).toContain("expired");
    expect(await (await device.poll()).json()).toMatchObject({ error: "authorization_pending" });
    expect(await t.run(({ db }) => db.query("deviceGrants").collect())).toEqual([expect.objectContaining({ status: "pending" })]);
    expect(await sessions(t)).toEqual([]);
  });

  test.each(changes.flatMap(([name, change]) => [false, true].map((keepSignedIn) => [name, keepSignedIn, change] as const)))(
    "the poll refuses a device approved before %s (keepSignedIn=%p)",
    async (_change, keepSignedIn, change) => {
      const setUp = await enterprise({ domains: ["acme.com", "sales.acme.com"] });
      const { t } = setUp;
      const device = await approvalPage(t, keepSignedIn);
      const approval = await decide(t, device.browser, device.page, "approve", "/auth/device/decision");
      expect(await approval.text()).toContain(keepSignedIn ? "Access approved" : "Setup approved");
      await change(setUp);
      const refused = await device.poll();
      expect(refused.status).toBe(400);
      const body = await refused.json();
      expect(body).toMatchObject({ error: "access_denied" });
      expect(body.accessToken).toBeUndefined();
      expect(await sessions(t)).toEqual([]);
      expect(await t.run(({ db }) => db.query("deviceGrants").collect())).toEqual([]);
    },
  );

  test("changes that keep the organization's SSO on the domain don't interrupt the sign-in", async () => {
    const { t, org, admin } = await enterprise({ domains: ["acme.com", "sales.acme.com"] });
    profile.first_name = undefined;
    profile.last_name = undefined;
    const sso = await beginSso(t);
    expect(await (await callback(t, sso.state, sso.cookie)).text()).toContain("Choose your display name");
    await admin.mutation(setEnabled, { ...org, enabled: true, enforced: true });
    await configure(t, org, { domains: ["acme.com"], enforced: true });
    const named = await form(t, "/auth/name", { attempt: sso.key, name: "Alice" }, sso.cookie);
    const tokens = popupTokens(await (await decide(t, sso, await named.text())).text());
    expect(await verifiedClaims(t, tokens.accessToken)).toMatchObject({ email: EMAIL, name: "Alice", origin: PROTOTYPE });

    const device = await approvalPage(t, true);
    await configure(t, org, { domains: ["acme.com", "eu.acme.com"], enforced: true });
    const approval = await decide(t, device.browser, device.page, "approve", "/auth/device/decision");
    expect(await approval.text()).toContain("Access approved");
    await t.run(async ({ db }) => {
      for (const grant of await db.query("deviceGrants").collect()) await db.patch(grant._id, { lastPolledAt: 0 });
    });
    const redeemed = await device.poll();
    expect(redeemed.status).toBe(200);
    expect(await verifiedClaims(t, (await redeemed.json()).accessToken)).toMatchObject({ email: EMAIL, origin: ISSUER });
  });
});

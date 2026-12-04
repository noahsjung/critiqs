import assert from "node:assert/strict";
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { api, internal } from "../convex/_generated/api";
import { hashSecret } from "../convex/lib/tokens";
import { reviewer, setup } from "./harness";

const ISSUER = "https://critiqs-auth.example";
const PROTOTYPE = "https://proto.example";
const CLIENT_STATE = "prototype-state";
const EMAIL = "alice@acme.com";
const API_BASE = "https://workos.example";
const API_KEY = "sk_test_critiqs";
const CLIENT_ID = "client_critiqs";
const AUTHORIZATION_CODE = "workos-authorization-code";
const WORKOS_ACCESS_TOKEN = "workos-access-token";
const RESEND = "https://api.resend.com/emails";

const providers = [
  ["google", "GoogleOAuth", "Continue with Google"],
  ["microsoft", "MicrosoftOAuth", "Continue with Microsoft"],
  ["apple", "AppleOAuth", "Continue with Apple"],
] as const;
const providerNames = { google: "Google", microsoft: "Microsoft", apple: "Apple" } as const;
const connectionTypes = { google: "GoogleOAuth", microsoft: "MicrosoftOAuth", apple: "AppleOAuth" } as const;
/** The provider's own ID for Alice: what a social account is known by. */
const ALICE_IDP_ID = "google-oauth2|108234719";

type Provider = (typeof providers)[number][0];
type Deployment = ReturnType<typeof setup>;

const consentTitle = "Allow this site to use Critiqs?";
const nameTitle = "Choose your display name";

let signingKey: string;
let profile: Record<string, unknown>;
let exchange: () => Response | Promise<Response>;
let outbound: Request[];
let realFetch: typeof fetch;
let previousEnv: Record<string, string | undefined>;

function tokenResponse() {
  return Response.json({ profile, access_token: WORKOS_ACCESS_TOKEN, token_type: "Bearer", expires_in: 300 });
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
    WORKOS_SOCIAL_PROVIDERS: "google,microsoft,apple",
    CRITIQS_AUTH_ISSUER: ISSUER,
    CRITIQS_AUTH_PRIVATE_KEY: signingKey,
    CRITIQS_WEB_ORIGINS: "https://critiqs.example",
    RESEND_API_KEY: "re_test_critiqs",
    CRITIQS_EMAIL_FROM: "Critiqs <sign-in@critiqs.example>",
  };
  previousEnv = Object.fromEntries([...Object.keys(settings), "CRITIQS_DEV_SIGN_IN"].map((name) => [name, process.env[name]]));
  Object.assign(process.env, settings);
  profile = {
    object: "profile",
    id: "prof_alice",
    email: EMAIL,
    first_name: "Alice",
    last_name: "Ng",
    connection_type: "GoogleOAuth",
    connection_id: "conn_google",
    organization_id: null,
    idp_id: ALICE_IDP_ID,
  };
  exchange = tokenResponse;
  outbound = [];
  realFetch = globalThis.fetch;
  const standIn = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const request = new Request(input, init);
    outbound.push(request);
    if (request.url === RESEND) return Response.json({ id: "email_1" });
    if (request.url === `${API_BASE}/sso/token`) return await exchange();
    const url = new URL(request.url);
    throw new Error(`Unexpected outbound request: ${request.method} ${url.origin}${url.pathname}`);
  };
  globalThis.fetch = Object.assign(standIn, { preconnect: realFetch.preconnect });
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const [name, value] of Object.entries(previousEnv)) setEnv(name, value);
});

function setEnv(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function form(t: Deployment, path: string, fields: Record<string, string>, cookie = "") {
  return t.fetch(path, { method: "POST", headers: { Cookie: cookie }, body: new URLSearchParams(fields).toString() });
}

function postJson(t: Deployment, path: string, body: object, origin = ISSUER) {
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
  const page = await response.text();
  return { key: field(page, "attempt"), cookie, page };
}

type Browser = Awaited<ReturnType<typeof browserAttempt>>;

function popupPage(t: Deployment) {
  return t.fetch(`/auth/start?${new URLSearchParams({ origin: PROTOTYPE, state: CLIENT_STATE })}`);
}

async function popup(t: Deployment) {
  return browserAttempt(await popupPage(t));
}

async function device(t: Deployment, keepSignedIn: boolean) {
  const started = await postJson(t, "/auth/device/start", { keepSignedIn });
  expect(started.status).toBe(200);
  const { userCode, deviceCode } = await started.json();
  assert.ok(typeof userCode === "string" && typeof deviceCode === "string");
  const page = await form(t, "/auth/device", { user_code: userCode });
  return { page, poll: () => postJson(t, "/auth/device/token", { deviceCode }) };
}

function enterEmail(t: Deployment, browser: Browser, email = EMAIL) {
  return form(t, "/auth/email", { attempt: browser.key, email }, browser.cookie);
}

function startSocial(t: Deployment, browser: Browser, provider: string, cookie = browser.cookie) {
  return form(t, "/auth/social", { attempt: browser.key, provider }, cookie);
}

function unescapeHtml(text: string) {
  return text.replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));
}

/**
 * The WorkOS address a same-origin continuation page sends the window on to,
 * as workos-sso.test.ts reads it. Not a redirect: browsers apply
 * `form-action 'self'` to each hop of a form's redirects.
 */
async function authorize(response: Response, title = "Continuing to your organization&#39;s sign-in") {
  expect(response.status).toBe(200);
  expect(response.headers.get("Location")).toBeNull();
  expect(response.headers.get("Content-Type")).toContain("text/html");
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
  const policy = (response.headers.get("Content-Security-Policy") ?? "").split(";").map((directive) => directive.trim());
  expect(policy).toEqual(expect.arrayContaining(["default-src 'none'", "script-src 'none'", "form-action 'self'", "frame-ancestors 'none'"]));
  const page = await response.text();
  expect(page).not.toMatch(/<script/i);
  expect(page).toContain(title);
  const refresh = /<meta http-equiv="refresh" content="0;url=([^"]+)">/.exec(page)?.[1];
  const link = /<a class="button primary" href="([^"]+)">Continue<\/a>/.exec(page)?.[1];
  assert.ok(refresh, "Expected a meta refresh");
  assert.ok(link, "Expected a fallback link");
  expect(link).toBe(refresh);
  // Escaped for an attribute: no bare ampersand, quote or angle bracket.
  expect(refresh).not.toMatch(/&(?!#\d+;)|[<>"']/);
  const url = new URL(unescapeHtml(refresh));
  const state = url.searchParams.get("state");
  assert.ok(state, "Expected an OAuth state");
  return { url, state };
}

async function beginSocial(t: Deployment, browser: Browser, provider: Provider = "google") {
  return authorize(await startSocial(t, browser, provider), `Continuing to ${providerNames[provider]}`);
}

function callback(t: Deployment, state: string | undefined, cookie?: string, fields: Record<string, string> = { code: AUTHORIZATION_CODE }) {
  const params = new URLSearchParams(fields);
  if (state !== undefined) params.set("state", state);
  return t.fetch(`/auth/sso/callback?${params}`, cookie === undefined ? undefined : { headers: { Cookie: cookie } });
}

async function completedPage(response: Response, title: string) {
  expect(response.status).toBe(200);
  const page = await response.text();
  expect(page).toContain(title);
  expect(page).not.toContain("window.opener.postMessage");
  return page;
}

function chooseName(t: Deployment, browser: Browser, name: string) {
  return form(t, "/auth/name", { attempt: browser.key, name }, browser.cookie);
}

function decide(t: Deployment, browser: Browser, page: string, decision: "allow" | "cancel" | "approve") {
  return form(t, decision === "approve" ? "/auth/device/decision" : "/auth/consent", {
    attempt: browser.key,
    consent: field(page, "consent"),
    decision,
  }, browser.cookie);
}

function popupMessage(page: string) {
  const json = /const \{ message, origin \} = (.*);/.exec(page)?.[1];
  assert.ok(json, "Expected the popup's sign-in message");
  const { origin, message } = JSON.parse(json);
  expect(origin).toBe(PROTOTYPE);
  expect({ ...message }).toMatchObject({ type: "critiqs:sign-in", state: CLIENT_STATE });
  return message;
}

function tokens(body: { accessToken?: unknown; refreshToken?: unknown }) {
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
  expect({ ...claims }).toMatchObject({ iss: ISSUER, aud: "critiqs", email_verified: true, sub: expect.any(String) });
  return claims;
}

async function attempt(t: Deployment, browser: Browser) {
  const row = await t.run(({ db }) => db.query("signInAttempts").withIndex("by_key", (q) => q.eq("key", browser.key)).unique());
  assert.ok(row, "Expected a sign-in attempt");
  return row;
}

async function expire(t: Deployment, browser: Browser) {
  const row = await attempt(t, browser);
  await t.run(({ db }) => db.patch(row._id, { createdAt: Date.now() - 60 * 60 * 1000 }));
}

function sessions(t: Deployment) {
  return t.run(({ db }) => db.query("sessions").collect());
}

function reviewers(t: Deployment) {
  return t.run(({ db }) => db.query("reviewers").collect());
}

function siteGrants(t: Deployment) {
  return t.run(({ db }) => db.query("siteGrants").collect());
}

async function expectNoIdentity(t: Deployment) {
  expect(await sessions(t)).toEqual([]);
  expect(await reviewers(t)).toEqual([]);
  expect(await siteGrants(t)).toEqual([]);
}

function expectStrictCsp(response: Response) {
  const csp = response.headers.get("Content-Security-Policy")?.split(";").map((directive) => directive.trim());
  expect(csp).toEqual(expect.arrayContaining(["default-src 'none'", "form-action 'self'", "frame-ancestors 'none'"]));
}

async function refused(response: Response) {
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(response.status).toBeLessThan(500);
  expect(response.headers.get("Content-Type")).toContain("text/html");
  expect(response.headers.get("Location")).toBeNull();
  const page = await response.text();
  expect(page).not.toContain("window.opener.postMessage");
  expect(page).not.toContain(nameTitle);
  expect(page).not.toContain(consentTitle);
  return page;
}

async function expectSsoRequired(response: Response) {
  expect(response.status).toBe(403);
  expect(await refused(response)).toContain("Sign in with your organization");
}

async function sentCode(t: Deployment, browser: Browser, email = EMAIL) {
  const page = await enterEmail(t, browser, email);
  expect(page.status).toBe(200);
  expect(await page.text()).toContain("a 6-digit code is on its way");
  return await emailedCode(email);
}

function emails() {
  return outbound.filter((request) => request.url === RESEND);
}

/** The code in the latest sign-in email, which must have gone to `email`. */
async function emailedCode(email = EMAIL) {
  const request = emails().at(-1);
  assert.ok(request, "Expected a sign-in email");
  const { subject, to } = await request.clone().json();
  expect(to).toEqual([email]);
  assert.ok(typeof subject === "string");
  const code = /^(\d{6}) is your Critiqs sign-in code/.exec(subject)?.[1];
  assert.ok(code, "Expected a six-digit email code");
  return code;
}

/**
 * A social account seen for the first time: the callback grants nothing, and
 * asks for a code sent to the address the provider reported.
 */
async function mailboxCheck(response: Response, provider: Provider = "google", email = EMAIL) {
  expect(response.status).toBe(200);
  const page = await response.text();
  expect(page).toContain("Check your email");
  expect(page).toContain(
    `Enter the 6-digit code we sent to <strong>${email}</strong> to connect ${providerNames[provider]} to Critiqs. You'll only do this once.`,
  );
  expect(page).not.toContain("window.opener.postMessage");
  expect(page).not.toContain(consentTitle);
  expect(page).not.toContain(nameTitle);
  return page;
}

/** Finishes a first social sign-in: the callback's code page, then the code from the email. */
async function connectAccount(t: Deployment, browser: Browser, state: string, provider: Provider = "google", email = EMAIL) {
  await mailboxCheck(await callback(t, state, browser.cookie), provider, email);
  return await submitCode(t, browser, await emailedCode(email));
}

function socialIdentities(t: Deployment) {
  return t.run(({ db }) => db.query("socialIdentities").collect());
}

function submitCode(t: Deployment, browser: Browser, code: string) {
  return form(t, "/auth/code", { attempt: browser.key, code }, browser.cookie);
}

async function enterprise(t: Deployment, enforced = false) {
  const owner = reviewer("AcmeOwner");
  const organizationId = await t.run(async ({ db }) => {
    const { tokenIdentifier, email, name } = owner;
    const userId = await db.insert("users", { tokenIdentifier, email, name, imageUrl: null });
    const organizationId = await db.insert("organizations", { name: "Acme", createdBy: userId, createdAt: Date.now() });
    await db.insert("memberships", { organizationId, userId, role: "admin", createdAt: Date.now() });
    return organizationId;
  });
  await t.mutation(internal.sso.configure, {
    organizationId, domains: ["acme.com"], workosOrganizationId: "org_acme", workosConnectionId: "conn_okta_acme",
    enabled: true, enforced,
  });
  return {
    enforce: () => t.withIdentity(owner).mutation(api.sso.setEnabled, { organizationId, enabled: true, enforced: true }),
  };
}

function attribute(tag: string, name: string) {
  const match = new RegExp(`\\s${name}=(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return match?.[1] ?? match?.[2] ?? match?.[3];
}

function expectSocialChoices(browser: Browser, enabled: readonly Provider[]) {
  const socialButtons = [];
  for (const [, formTag = "", formBody = ""] of browser.page.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const inputs = Array.from(formBody.matchAll(/<input\b[^>]*>/gi), ([tag]) => tag);
    const value = (name: string) => attribute(inputs.find((tag) => attribute(tag, "name") === name) ?? "", "value");
    for (const [, buttonTag = "", label = ""] of formBody.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)) {
      if ((attribute(buttonTag, "formaction") ?? attribute(formTag, "action")) !== "/auth/social") continue;
      expect((attribute(buttonTag, "formmethod") ?? attribute(formTag, "method"))?.toLowerCase()).toBe("post");
      expect(attribute(buttonTag, "type") ?? "submit").toBe("submit");
      expect(value("attempt")).toBe(browser.key);
      socialButtons.push({
        provider: attribute(buttonTag, "name") === "provider" ? attribute(buttonTag, "value") : value("provider"),
        label: label.replace(/<[^>]*>/g, "").trim(),
      });
    }
  }
  expect(socialButtons.sort((a, b) => (a.provider ?? "").localeCompare(b.provider ?? ""))).toEqual(
    providers.filter(([provider]) => enabled.includes(provider)).map(([provider, , label]) => ({ provider, label }))
      .sort((a, b) => a.provider.localeCompare(b.provider)),
  );
  for (const [provider, , label] of providers) {
    if (!enabled.includes(provider)) expect(browser.page).not.toContain(label);
  }
}

describe("WorkOS social configuration", () => {
  const activeSettings = [
    ["google,microsoft,apple", ["google", "microsoft", "apple"]],
    ["google,apple", ["google", "apple"]],
    [" APPLE , GOOGLE , Google , MiCrOsOfT , apple ", ["google", "microsoft", "apple"]],
  ] as const;

  test.each(activeSettings)("advertises enabled providers in canonical order for %p", async (configured, enabled) => {
    process.env.WORKOS_SOCIAL_PROVIDERS = configured;
    const config = await setup().fetch("/critiqs/config");
    expect(config.status).toBe(200);
    const body = await config.text();
    expect(JSON.parse(body).socialSignIn).toEqual(enabled);
    expect(body).not.toContain(API_KEY);
    expect(outbound).toEqual([]);
  });

  test.each(activeSettings)("renders only enabled provider forms on popup and device pages for %p", async (configured, enabled) => {
    process.env.WORKOS_SOCIAL_PROVIDERS = configured;
    const t = setup();
    const start = await popupPage(t);
    expectStrictCsp(start);
    expectSocialChoices(await browserAttempt(start), enabled);
    const { page } = await device(t, false);
    expectStrictCsp(page);
    expectSocialChoices(await browserAttempt(page), enabled);
    expect(outbound).toEqual([]);
  });

  test("unknown entries in a mixed list are ignored or disable social sign-in cleanly", async () => {
    process.env.WORKOS_SOCIAL_PROVIDERS = "apple,github,google";
    const t = setup();
    const response = await t.fetch("/critiqs/config");
    expect(response.status).toBe(200);
    const { socialSignIn } = await response.json();
    const browser = await popup(t);
    if (socialSignIn === undefined) {
      expectSocialChoices(browser, []);
      expect((await startSocial(t, browser, "google")).status).toBe(503);
    } else {
      expect(socialSignIn).toEqual(["google", "apple"]);
      expectSocialChoices(browser, ["google", "apple"]);
      await refused(await startSocial(t, browser, "github"));
    }
    expect(outbound).toEqual([]);
  });

  const inactiveSettings = [
    ["WORKOS_SOCIAL_PROVIDERS", undefined],
    ["WORKOS_SOCIAL_PROVIDERS", ""],
    ["WORKOS_SOCIAL_PROVIDERS", " ,  "],
    ["WORKOS_SOCIAL_PROVIDERS", "github,OktaSAML"],
    ["WORKOS_API_KEY", undefined],
    ["WORKOS_API_KEY", ""],
    ["WORKOS_CLIENT_ID", undefined],
    ["WORKOS_CLIENT_ID", ""],
  ] as const;

  test.each(inactiveSettings)("hides social sign-in when %s is %p", async (name, value) => {
    setEnv(name, value);
    const t = setup();
    const config = await t.fetch("/critiqs/config");
    expect(config.status).toBe(200);
    const body = await config.json();
    expect(body.socialSignIn).toBeUndefined();
    if (name === "WORKOS_SOCIAL_PROVIDERS") expect(body.sso).toBe(true);
    expectSocialChoices(await popup(t), []);
    expectSocialChoices(await browserAttempt((await device(t, true)).page), []);
    expect(outbound).toEqual([]);
  });

  test.each(inactiveSettings)("refuses a social POST when %s is %p", async (name, value) => {
    setEnv(name, value);
    const t = setup();
    const browser = await popup(t);
    const response = await startSocial(t, browser, "google");
    expect(response.status).toBe(503);
    expect(response.headers.get("Location")).toBeNull();
    expect((await attempt(t, browser)).ssoStateHash).toBeUndefined();
    expect(outbound).toEqual([]);
    await expectNoIdentity(t);
  });
});

describe("Starting social sign-in", () => {
  test.each(providers)("redirects %s with a fresh opaque state and the correct WorkOS provider", async (provider, connectionType) => {
    const t = setup();
    const browser = await popup(t);
    const { url, state } = await beginSocial(t, browser, provider);
    expect(url.origin + url.pathname).toBe(`${API_BASE}/sso/authorize`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: CLIENT_ID, redirect_uri: `${ISSUER}/auth/sso/callback`, response_type: "code", state, provider: connectionType,
    });
    const cookieSecret = browser.cookie.slice("critiqs_sign_in=".length);
    for (const secret of [browser.key, cookieSecret, EMAIL, CLIENT_STATE, API_KEY]) {
      expect(decodeURIComponent(url.href)).not.toContain(secret);
    }
    const pending = await attempt(t, browser);
    expect(pending).toMatchObject({ socialProvider: provider, ssoStateHash: await hashSecret(state) });
    expect(JSON.stringify(pending)).not.toContain(state);
    expect((await beginSocial(t, browser, provider)).state).not.toBe(state);
    expect(outbound).toEqual([]);
  });

  test.each(["apple", "microsoft", "OktaSAML", ""])("refuses the disabled or unsupported provider %p", async (provider) => {
    process.env.WORKOS_SOCIAL_PROVIDERS = "google";
    const t = setup();
    const browser = await popup(t);
    await refused(await startSocial(t, browser, provider));
    expect((await attempt(t, browser)).ssoStateHash).toBeUndefined();
    expect(outbound).toEqual([]);
    await expectNoIdentity(t);
  });

  test("requires the attempt's browser cookie before starting social sign-in", async () => {
    const t = setup();
    const browser = await popup(t);
    const other = await popup(t);
    for (const cookie of ["", other.cookie]) {
      expect(await refused(await startSocial(t, browser, "google", cookie))).toContain("Sign-in expired");
    }
    expect((await attempt(t, browser)).ssoStateHash).toBeUndefined();
    expect(outbound).toEqual([]);
    await beginSocial(t, browser);
  });

  test("an expired attempt cannot start social sign-in", async () => {
    const t = setup();
    const browser = await popup(t);
    await expire(t, browser);
    expect(await refused(await startSocial(t, browser, "google"))).toContain("Sign-in expired");
    expect(outbound).toEqual([]);
    await expectNoIdentity(t);
  });

  test("an attempt that already verified an email cannot switch to social sign-in", async () => {
    const t = setup();
    const browser = await popup(t);
    const code = await sentCode(t, browser);
    await completedPage(await submitCode(t, browser, code), nameTitle);
    expect(await refused(await startSocial(t, browser, "google"))).toContain("Sign-in expired");
    expect((await attempt(t, browser)).ssoStateHash).toBeUndefined();
    expect(workosCalls()).toEqual([]);
    await expectNoIdentity(t);
  });

  test("switching to social sign-in invalidates a previously emailed code and omits the prior address from the redirect", async () => {
    const t = setup();
    const browser = await popup(t);
    const code = await sentCode(t, browser);
    expect((await attempt(t, browser)).codeDigest).toBeDefined();
    const { state, url } = await beginSocial(t, browser);
    expect(decodeURIComponent(url.href)).not.toContain(EMAIL);
    const pending = await attempt(t, browser);
    expect(pending.codeDigest).toBeUndefined();
    expect(pending.codeExpiresAt).toBeUndefined();
    const staleCode = await (await submitCode(t, browser, code)).text();
    expect(staleCode).toMatch(/expired/i);
    expect(staleCode).not.toContain(nameTitle);
    expect(workosCalls()).toEqual([]);
    await expectNoIdentity(t);
    await mailboxCheck(await callback(t, state, browser.cookie));
  });

  test("switching to social sign-in clears enterprise SSO state and invalidates its callback", async () => {
    const t = setup();
    await enterprise(t);
    const browser = await popup(t);
    const old = await authorize(await enterEmail(t, browser));
    expect((await attempt(t, browser)).ssoExpectedDomain).toBe("acme.com");
    const { state } = await beginSocial(t, browser);
    const pending = await attempt(t, browser);
    expect(pending.ssoExpectedDomain).toBeUndefined();
    expect(pending.ssoOrganizationId).toBeUndefined();
    expect(pending.ssoVerified).not.toBe(true);
    await refused(await callback(t, old.state, browser.cookie));
    expect(outbound).toEqual([]);
    await mailboxCheck(await callback(t, state, browser.cookie));
  });
});

describe("Completing social sign-in", () => {
  test.each(providers)("signs in with %s on an optional SSO domain and issues refreshable Critiqs tokens", async (provider, connectionType) => {
    const t = setup();
    await enterprise(t);
    profile.connection_type = connectionType;
    profile.email = " Alice@ACME.com ";
    const browser = await popup(t);
    const { state } = await beginSocial(t, browser, provider);
    const consent = await completedPage(await connectAccount(t, browser, state, provider), consentTitle);
    expect(consent).toContain(PROTOTYPE);
    expect(consent).toContain("Alice Ng");
    const verified = await attempt(t, browser);
    expect(verified.verifiedEmail).toBe(EMAIL);
    expect(verified.ssoVerified).not.toBe(true);
    expect(await sessions(t)).toEqual([]);

    expect(emails()).toHaveLength(1);
    expect(workosCalls()).toHaveLength(1);
    const [request] = workosCalls();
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

    const signedIn = tokens(popupMessage(await (await decide(t, browser, consent, "allow")).text()));
    const claims = await verifiedClaims(t, signedIn.accessToken);
    expect(claims).toMatchObject({ email: EMAIL, name: "Alice Ng", origin: PROTOTYPE });
    expect(await socialIdentities(t)).toEqual([
      expect.objectContaining({ provider, subject: ALICE_IDP_ID, reviewerId: claims.sub, email: EMAIL }),
    ]);
    expect(signedIn.refreshToken).not.toBe(WORKOS_ACCESS_TOKEN);
    expect(await sessions(t)).toHaveLength(1);
    const refresh = (origin: string) => postJson(t, "/auth/refresh", { refreshToken: signedIn.refreshToken }, origin);
    expect((await refresh("https://other.example")).status).toBe(401);
    const renewed = await refresh(PROTOTYPE);
    expect(renewed.status).toBe(200);
    const next = tokens(await renewed.json());
    expect(next.refreshToken).not.toBe(signedIn.refreshToken);
    expect(await verifiedClaims(t, next.accessToken)).toMatchObject({ sub: claims.sub, email: EMAIL, origin: PROTOTYPE });
    expect(workosCalls()).toHaveLength(1);
    expect(emails()).toHaveLength(1);
  });

  test.each([
    ["missing", undefined, undefined],
    ["too long", "x".repeat(61), "Ng"],
  ] as const)("Apple asks for a display name when its profile name is %s", async (_reason, firstName, lastName) => {
    const t = setup();
    profile = { ...profile, connection_type: "AppleOAuth", first_name: firstName, last_name: lastName };
    const browser = await popup(t);
    const { state } = await beginSocial(t, browser, "apple");
    await completedPage(await connectAccount(t, browser, state, "apple"), nameTitle);
    await expectNoIdentity(t);
    expect(await socialIdentities(t)).toEqual([]);
    expect(await attempt(t, browser)).toMatchObject({ verifiedSocialProvider: "apple", verifiedSocialSubject: ALICE_IDP_ID });

    const consent = await completedPage(await chooseName(t, browser, "Alice N."), consentTitle);
    const signedIn = tokens(popupMessage(await (await decide(t, browser, consent, "allow")).text()));
    const claims = await verifiedClaims(t, signedIn.accessToken);
    expect(claims).toMatchObject({ email: EMAIL, name: "Alice N." });
    expect(await socialIdentities(t)).toEqual([
      expect.objectContaining({ provider: "apple", subject: ALICE_IDP_ID, reviewerId: claims.sub, email: EMAIL }),
    ]);
    expect(workosCalls()).toHaveLength(1);
  });

  test("declining consent creates no session or remembered site", async () => {
    const t = setup();
    const browser = await popup(t);
    const { state } = await beginSocial(t, browser);
    const consent = await completedPage(await connectAccount(t, browser, state), consentTitle);
    const message = popupMessage(await (await decide(t, browser, consent, "cancel")).text());
    expect(message).toEqual({ type: "critiqs:sign-in", state: CLIENT_STATE, error: "cancelled" });
    expect(await sessions(t)).toEqual([]);
    expect(await siteGrants(t)).toEqual([]);
  });

  test.each(["email code", "enterprise SSO"])("Google keeps the reviewer's identity, organization, project and allowed site after %s", async (method) => {
    const t = setup();
    const email = "dana@acme.com";
    const firstBrowser = await popup(t);
    let consent: string;
    if (method === "email code") {
      const code = await sentCode(t, firstBrowser, email);
      await completedPage(await submitCode(t, firstBrowser, code), nameTitle);
      consent = await completedPage(await chooseName(t, firstBrowser, "Dana From Critiqs"), consentTitle);
    } else {
      await enterprise(t);
      profile = {
        ...profile, email, first_name: "Dana", last_name: "From Critiqs",
        connection_type: "OktaSAML", connection_id: "conn_okta_acme", organization_id: "org_acme",
      };
      const { state } = await authorize(await enterEmail(t, firstBrowser, email));
      consent = await completedPage(await callback(t, state, firstBrowser.cookie), consentTitle);
    }
    const first = tokens(popupMessage(await (await decide(t, firstBrowser, consent, "allow")).text()));
    const original = await verifiedClaims(t, first.accessToken);
    expect(original).toMatchObject({ email, name: "Dana From Critiqs" });
    const signedIn = ({ sub, name, email }: { sub: string; name: string; email: string }) =>
      t.withIdentity({ subject: sub, tokenIdentifier: `${ISSUER}|${sub}`, name, email, email_verified: true });
    const dana = signedIn(original);
    const projectId = await dana.mutation(api.projects.create, { name: "Pilot" });
    const organizations = await dana.query(api.organizations.mine, {});
    expect(organizations).toHaveLength(1);
    expect(organizations[0]?.role).toBe("admin");
    const grants = await siteGrants(t);
    expect(grants).toEqual([expect.objectContaining({ subject: original.sub, origin: PROTOTYPE })]);

    profile = {
      ...profile, email: " DANA@ACME.COM ", first_name: "Different", last_name: "Provider Name",
      connection_type: "GoogleOAuth", connection_id: "conn_google", organization_id: null, idp_id: "google-oauth2|dana",
    };
    // Once: Google's address is proved with a code before Google is connected to Dana.
    const sentBefore = emails().length;
    const browser = await popup(t);
    const { state } = await beginSocial(t, browser);
    const response = await connectAccount(t, browser, state, "google", email);
    expect(response.status).toBe(200);
    expect(emails()).toHaveLength(sentBefore + 1);
    const next = tokens(popupMessage(await response.text()));
    const claims = await verifiedClaims(t, next.accessToken);
    expect(claims).toMatchObject({ sub: original.sub, email, name: original.name, profile_version: original.profile_version });
    expect(await socialIdentities(t)).toEqual([
      expect.objectContaining({ provider: "google", subject: "google-oauth2|dana", reviewerId: original.sub, email }),
    ]);

    // From then on: one click, no code.
    const again = await popup(t);
    const { state: returningState } = await beginSocial(t, again);
    const direct = await callback(t, returningState, again.cookie);
    expect(direct.status).toBe(200);
    const returned = await verifiedClaims(t, tokens(popupMessage(await direct.text())).accessToken);
    expect(returned).toMatchObject({ sub: original.sub, email, name: original.name });
    expect(emails()).toHaveLength(sentBefore + 1);

    expect(await reviewers(t)).toEqual([expect.objectContaining({ _id: original.sub, email, name: original.name })]);
    expect(await siteGrants(t)).toEqual(grants);
    for (const returning of [signedIn(claims), signedIn(returned)]) {
      expect(await returning.query(api.organizations.mine, {})).toEqual(organizations);
      expect(await returning.query(api.projects.get, { projectId })).toMatchObject({ name: "Pilot", isOwner: true });
    }
    expect(workosCalls()).toHaveLength(method === "email code" ? 2 : 3);
  });
});

describe("Social callback validation", () => {
  test.each(providers)("refuses %s for a normalized email on an enforced Okta domain", async (provider, connectionType) => {
    const t = setup();
    await enterprise(t, true);
    profile.connection_type = connectionType;
    profile.email = " Alice@ACME.com ";
    const browser = await popup(t);
    const { state } = await beginSocial(t, browser, provider);
    await expectSsoRequired(await callback(t, state, browser.cookie));
    expect(outbound).toHaveLength(1);
    await expectNoIdentity(t);
  });

  test.each(["MicrosoftOAuth", "OktaSAML", "googleoauth", null, undefined])(
    "refuses a Google sign-in when WorkOS returns connection_type %p",
    async (connectionType) => {
      const t = setup();
      profile.connection_type = connectionType;
      const browser = await popup(t);
      const { state } = await beginSocial(t, browser);
      await refused(await callback(t, state, browser.cookie));
      expect(outbound).toHaveLength(1);
      await expectNoIdentity(t);
    },
  );

  test("refuses a social profile returned for an enterprise SSO attempt", async () => {
    const t = setup();
    await enterprise(t, true);
    const browser = await popup(t);
    const { state, url } = await authorize(await enterEmail(t, browser));
    expect(url.searchParams.get("connection")).toBe("conn_okta_acme");
    delete profile.organization_id;
    await refused(await callback(t, state, browser.cookie));
    expect(outbound).toHaveLength(1);
    await expectNoIdentity(t);
  });

  test("requires the original browser cookie and valid state before exchanging the code", async () => {
    const t = setup();
    const browser = await popup(t);
    const { state } = await beginSocial(t, browser);
    const other = await popup(t);
    await beginSocial(t, other);
    for (const cookie of [undefined, other.cookie]) {
      await refused(await callback(t, state, cookie));
    }
    for (const invalidState of [undefined, "unknown-state", CLIENT_STATE]) {
      await refused(await callback(t, invalidState, browser.cookie));
    }
    expect(outbound).toEqual([]);
    await expectNoIdentity(t);
    await mailboxCheck(await callback(t, state, browser.cookie));
    expect(workosCalls()).toHaveLength(1);
  });

  test("an expired attempt cannot exchange the code even in its original browser", async () => {
    const t = setup();
    const browser = await popup(t);
    const { state } = await beginSocial(t, browser);
    await expire(t, browser);
    await refused(await callback(t, state, browser.cookie));
    expect(outbound).toEqual([]);
    await expectNoIdentity(t);
  });

  test("consumes state before exchange, and rejects replay before and after consent", async () => {
    const t = setup();
    const browser = await popup(t);
    const { state } = await beginSocial(t, browser);
    const complete = () => callback(t, state, browser.cookie);
    let replayDuringExchange: Response | undefined;
    exchange = async () => {
      if (workosCalls().length === 1) replayDuringExchange = await complete();
      return tokenResponse();
    };

    await mailboxCheck(await complete());
    assert.ok(replayDuringExchange, "Expected a replay while the first exchange was still in progress");
    const consent = await completedPage(await submitCode(t, browser, await emailedCode()), consentTitle);
    await refused(replayDuringExchange);
    await refused(await complete());
    expect(await sessions(t)).toEqual([]);
    expect(workosCalls()).toHaveLength(1);
    tokens(popupMessage(await (await decide(t, browser, consent, "allow")).text()));
    await refused(await complete());
    expect(workosCalls()).toHaveLength(1);
    expect(await sessions(t)).toHaveLength(1);
  });

  test.each(["alice ng@acme.com", undefined])("refuses an invalid or missing email %p from WorkOS", async (email) => {
    const t = setup();
    profile.email = email;
    const browser = await popup(t);
    const { state } = await beginSocial(t, browser);
    await refused(await callback(t, state, browser.cookie));
    expect(outbound).toHaveLength(1);
    await expectNoIdentity(t);
  });

  test("consumes state even if WorkOS refuses the token exchange", async () => {
    const t = setup();
    const browser = await popup(t);
    const { state } = await beginSocial(t, browser);
    exchange = () => Response.json({ error: "invalid_grant" }, { status: 400 });
    await refused(await callback(t, state, browser.cookie));
    exchange = tokenResponse;
    await refused(await callback(t, state, browser.cookie));
    expect(workosCalls()).toHaveLength(1);
    await expectNoIdentity(t);
  });

  test("WorkOS error query fields cannot add markup or script to the callback page", async () => {
    const t = setup();
    const browser = await popup(t);
    const { state } = await beginSocial(t, browser);
    const response = await callback(t, state, browser.cookie, {
      error: "<script>alert(1)</script>",
      error_description: "<b>bad</b>",
    });
    expectStrictCsp(response);
    const page = await refused(response);
    expect(page).not.toMatch(/<script(?:\s|>)/i);
    expect(page).not.toContain("<b>bad</b>");
    await refused(await callback(t, state, browser.cookie));
    expect(outbound).toEqual([]);
    await expectNoIdentity(t);
  });

  test("enforcement enabled during the WorkOS exchange is checked before creating a reviewer", async () => {
    const t = setup();
    const { enforce } = await enterprise(t);
    const browser = await popup(t);
    const { state } = await beginSocial(t, browser);
    exchange = async () => {
      await enforce();
      return tokenResponse();
    };
    await expectSsoRequired(await callback(t, state, browser.cookie));
    expect(outbound).toHaveLength(1);
    await expectNoIdentity(t);
  });
});

describe("Social device sign-in", () => {
  test.each(providers.flatMap(([provider, connectionType]) =>
    [false, true].map((keepSignedIn) => [provider, connectionType, keepSignedIn] as const),
  ))("%s (%s) issues the device token only after approval, with keepSignedIn=%p", async (provider, connectionType, keepSignedIn) => {
    const t = setup();
    profile.connection_type = connectionType;
    const { page, poll } = await device(t, keepSignedIn);
    const browser = await browserAttempt(page);
    const { state } = await beginSocial(t, browser, provider);
    const consent = await completedPage(
      await connectAccount(t, browser, state, provider),
      keepSignedIn ? "Approve Critiqs access?" : "Approve Critiqs setup?",
    );
    expect(consent).toContain(EMAIL);
    expect((await attempt(t, browser)).ssoVerified).not.toBe(true);
    expect(await (await poll()).json()).toMatchObject({ error: "authorization_pending" });
    expect(await sessions(t)).toEqual([]);

    const approved = await completedPage(await decide(t, browser, consent, "approve"), keepSignedIn ? "Access approved" : "Setup approved");
    expect(approved).not.toContain("accessToken");
    expect(await sessions(t)).toEqual([]);
    const redeemed = await poll();
    expect(redeemed.status).toBe(200);
    const body = await redeemed.json();
    expect(body.reviewer).toEqual({ name: "Alice Ng", email: EMAIL });
    assert.ok(typeof body.accessToken === "string");
    expect(await verifiedClaims(t, body.accessToken)).toMatchObject({ email: EMAIL, name: "Alice Ng", origin: ISSUER });
    if (keepSignedIn) {
      const { refreshToken } = tokens(body);
      expect(refreshToken).not.toBe(WORKOS_ACCESS_TOKEN);
      expect(await sessions(t)).toHaveLength(1);
      const renewed = await postJson(t, "/auth/refresh", { refreshToken });
      expect(renewed.status).toBe(200);
      expect(await verifiedClaims(t, tokens(await renewed.json()).accessToken)).toMatchObject({ email: EMAIL, origin: ISSUER });
    } else {
      expect(body.refreshToken).toBeUndefined();
      expect(await sessions(t)).toEqual([]);
    }
    expect(await (await poll()).json()).toMatchObject({ error: "invalid_grant" });
    expect(await siteGrants(t)).toEqual([]);
    expect(await socialIdentities(t)).toEqual([expect.objectContaining({ provider, subject: ALICE_IDP_ID, email: EMAIL })]);
    expect(workosCalls()).toHaveLength(1);
    expect(emails()).toHaveLength(1);
  });
});

describe("Enforcing enterprise SSO after social verification", () => {
  test("enforcement before name registration prevents a new reviewer from being created", async () => {
    const t = setup();
    const { enforce } = await enterprise(t);
    profile.first_name = undefined;
    profile.last_name = undefined;
    const browser = await popup(t);
    const { state } = await beginSocial(t, browser);
    await completedPage(await connectAccount(t, browser, state), nameTitle);
    expect((await attempt(t, browser)).verifiedEmail).toBe(EMAIL);

    await enforce();
    await expectSsoRequired(await chooseName(t, browser, "Alice"));
    await expectNoIdentity(t);
    expect(await socialIdentities(t)).toEqual([]);
  });

  test("enforcement before site consent prevents a session and a remembered grant", async () => {
    const t = setup();
    const { enforce } = await enterprise(t);
    const browser = await popup(t);
    const { state } = await beginSocial(t, browser);
    const consent = await completedPage(await connectAccount(t, browser, state), consentTitle);

    await enforce();
    expect(await refused(await decide(t, browser, consent, "allow"))).toMatch(/expired|Sign in with your organization/i);
    expect(await sessions(t)).toEqual([]);
    expect(await siteGrants(t)).toEqual([]);
  });

  test("enforcement before device approval prevents the browser from approving access", async () => {
    const t = setup();
    const { enforce } = await enterprise(t);
    const { page, poll } = await device(t, true);
    const browser = await browserAttempt(page);
    const { state } = await beginSocial(t, browser);
    const consent = await completedPage(await connectAccount(t, browser, state), "Approve Critiqs access?");

    await enforce();
    const problem = await refused(await decide(t, browser, consent, "approve"));
    expect(problem).not.toContain("Access approved");
    const result = await poll();
    expect(result.status).toBe(400);
    const body = await result.json();
    expect(body.accessToken).toBeUndefined();
    expect(body.refreshToken).toBeUndefined();
    expect(["authorization_pending", "access_denied", "invalid_grant"]).toContain(body.error);
    expect(await sessions(t)).toEqual([]);
  });

  test.each([false, true])("enforcement after approval and before polling prevents tokens with keepSignedIn=%p", async (keepSignedIn) => {
    const t = setup();
    const { enforce } = await enterprise(t);
    const { page, poll } = await device(t, keepSignedIn);
    const browser = await browserAttempt(page);
    const { state } = await beginSocial(t, browser);
    const consent = await completedPage(
      await connectAccount(t, browser, state),
      keepSignedIn ? "Approve Critiqs access?" : "Approve Critiqs setup?",
    );
    await completedPage(await decide(t, browser, consent, "approve"), keepSignedIn ? "Access approved" : "Setup approved");
    expect(await sessions(t)).toEqual([]);

    await enforce();
    const result = await poll();
    expect(result.status).toBe(400);
    const body = await result.json();
    expect(body.error).toBe("access_denied");
    expect(body.accessToken).toBeUndefined();
    expect(body.refreshToken).toBeUndefined();
    expect(await sessions(t)).toEqual([]);
    expect(await (await poll()).json()).toMatchObject({ error: "invalid_grant" });
  });
});

/** Signs a reviewer up with an email code and allows the prototype; their claims. */
async function emailReviewer(t: Deployment, email: string, name: string) {
  const browser = await popup(t);
  await completedPage(await submitCode(t, browser, await sentCode(t, browser, email)), nameTitle);
  const consent = await completedPage(await chooseName(t, browser, name), consentTitle);
  return await verifiedClaims(t, tokens(popupMessage(await (await decide(t, browser, consent, "allow")).text())).accessToken);
}

/** Connects a social account for the first time (with its code) and allows the prototype; the reviewer's claims. */
async function connectedReviewer(t: Deployment, provider: Provider = "google", email = EMAIL) {
  profile.connection_type = connectionTypes[provider];
  const browser = await popup(t);
  const { state } = await beginSocial(t, browser, provider);
  const consent = await completedPage(await connectAccount(t, browser, state, provider, email), consentTitle);
  return await verifiedClaims(t, tokens(popupMessage(await (await decide(t, browser, consent, "allow")).text())).accessToken);
}

/** A social sign-in through to the callback's answer. */
async function socialCallback(t: Deployment, provider: Provider = "google", browser?: Browser) {
  const window = browser ?? (await popup(t));
  const { state } = await beginSocial(t, window, provider);
  return { browser: window, response: await callback(t, state, window.cookie) };
}

/** Any six digits but the code that was sent. */
function wrongCode(code: string) {
  return String((Number(code) + 1) % 1_000_000).padStart(6, "0");
}

describe("A first social sign-in proves the mailbox", () => {
  test.each(providers)("a first %s sign-in sends a code and grants nothing before it is entered", async (provider, connectionType) => {
    const t = setup();
    profile.connection_type = connectionType;
    const { browser, response } = await socialCallback(t, provider);
    await mailboxCheck(response, provider);
    expect(emails()).toHaveLength(1);
    await emailedCode();
    const pending = await attempt(t, browser);
    expect(pending).toMatchObject({ pendingSocialProvider: provider, pendingSocialSubject: ALICE_IDP_ID, pendingSocialEmail: EMAIL });
    expect(pending.verifiedEmail).toBeUndefined();
    expect(pending.profile).toBeUndefined();
    expect(await socialIdentities(t)).toEqual([]);
    await expectNoIdentity(t);
    // Nothing past the code page works without the code.
    expect(await refused(await chooseName(t, browser, "Alice"))).toContain("Sign-in expired");
    const consent = await form(t, "/auth/consent", { attempt: browser.key, consent: "guessed", decision: "allow" }, browser.cookie);
    expect(await refused(consent)).toContain("Sign-in expired");
    await expectNoIdentity(t);
    expect(await socialIdentities(t)).toEqual([]);
  });

  test("a Microsoft account claiming an org admin's address can't take over the account, its organization or pending invites", async () => {
    const t = setup();
    const victim = "dana@victim-startup.com";
    const invitee = "erin@victim-startup.com";
    const dana = await emailReviewer(t, victim, "Dana");
    const danaClient = t.withIdentity({ subject: dana.sub, tokenIdentifier: `${ISSUER}|${dana.sub}`, name: dana.name, email: victim, email_verified: true });
    const projectId = await danaClient.mutation(api.projects.create, { name: "Launch" });
    const organizations = await danaClient.query(api.organizations.mine, {});
    expect(organizations).toEqual([expect.objectContaining({ role: "admin" })]);
    await t.run(async ({ db }) => {
      const user = (await db.query("users").collect()).find((row) => row.email === victim);
      assert.ok(user);
      const membership = (await db.query("memberships").collect()).find((row) => row.userId === user._id);
      assert.ok(membership?.role === "admin");
      await db.insert("invites", { organizationId: membership.organizationId, email: invitee, role: "admin", invitedBy: user._id, createdAt: Date.now() });
    });
    const snapshot = async () => ({
      reviewers: await reviewers(t),
      sessions: await sessions(t),
      grants: await siteGrants(t),
      invites: await t.run(({ db }) => db.query("invites").collect()),
      memberships: await t.run(({ db }) => db.query("memberships").collect()),
      users: await t.run(({ db }) => db.query("users").collect()),
    });
    const before = await snapshot();

    for (const target of [victim, invitee, victim]) {
      // A multi-tenant Microsoft account (nOAuth) whose address claim nobody verified.
      profile = {
        ...profile,
        email: target,
        first_name: "Mallory",
        last_name: null,
        connection_type: "MicrosoftOAuth",
        connection_id: "conn_microsoft",
        idp_id: "attacker-tenant-oid-6f1c",
        raw_attributes: { email: target, email_verified: false, xms_edov: false },
      };
      const sent = emails().length;
      const { browser: attacker, response } = await socialCallback(t, "microsoft");
      await mailboxCheck(response, "microsoft", target);
      // The code went to the victim's inbox, never to the attacker's window.
      expect(emails()).toHaveLength(sent + 1);
      const code = await emailedCode(target);
      expect(await (await callback(t, "x".repeat(43), attacker.cookie)).text()).not.toContain(code);
      // Guessing runs out, and nothing past the code page opens meanwhile.
      let answer = await submitCode(t, attacker, wrongCode(code));
      for (let guess = 0; guess < 20 && answer.status !== 429; guess++) answer = await submitCode(t, attacker, wrongCode(code));
      expect(answer.status).toBe(429);
      expect(await answer.text()).toContain("Too many wrong codes");
      expect(await refused(await submitCode(t, attacker, code))).toContain("Too many wrong codes");
      expect(await refused(await chooseName(t, attacker, "Mallory"))).toContain("Sign-in expired");
      const consent = await form(t, "/auth/consent", { attempt: attacker.key, consent: "guessed", decision: "allow" }, attacker.cookie);
      expect(await refused(consent)).toContain("Sign-in expired");
      expect(await socialIdentities(t)).toEqual([]);
    }
    expect(await snapshot()).toEqual(before);
    const [invite, ...others] = (await snapshot()).invites;
    expect(others).toEqual([]);
    expect(invite?.email).toBe(invitee);
    expect(invite?.acceptedAt).toBeUndefined();
    expect(await danaClient.query(api.projects.get, { projectId })).toMatchObject({ name: "Launch", isOwner: true });
  });

  test("a new code for the same address keeps connecting the account, even on a domain with optional SSO", async () => {
    const t = setup();
    await enterprise(t);
    const { browser, response } = await socialCallback(t);
    const page = await mailboxCheck(response);
    expect(page).toContain('name="connect" value="1"');
    const first = await emailedCode();
    // "Send a new code" stays on the code page instead of leaving for the organization's sign-in.
    await mailboxCheck(await form(t, "/auth/email", { attempt: browser.key, email: EMAIL, connect: "1" }, browser.cookie));
    expect(emails()).toHaveLength(2);
    const latest = await emailedCode();
    // Only the latest code works.
    if (latest !== first) expect(await (await submitCode(t, browser, first)).text()).toContain("That code doesn&#39;t match");
    const consent = await completedPage(await submitCode(t, browser, latest), consentTitle);
    tokens(popupMessage(await (await decide(t, browser, consent, "allow")).text()));
    expect(await socialIdentities(t)).toEqual([expect.objectContaining({ provider: "google", subject: ALICE_IDP_ID, email: EMAIL })]);
  });

  test("after a mail failure on the callback, a fresh email submission drops the waiting social account", async () => {
    const t = setup();
    const baseFetch = globalThis.fetch;
    let failFirstMail = true;
    const withMailFailure = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const request = new Request(input, init);
      if (request.url === RESEND && failFirstMail) {
        failFirstMail = false;
        return new Response("service unavailable", { status: 503 });
      }
      return await baseFetch(request);
    };
    globalThis.fetch = Object.assign(withMailFailure, { preconnect: realFetch.preconnect });

    const { browser, response } = await socialCallback(t);
    expect(response.status).toBe(200);
    const failedPage = await response.text();
    expect(failedPage).toContain("The code couldn&#39;t be sent");
    expect(failedPage).not.toContain('name="connect"');

    // Submitting the returned email form (without connect=1) is a plain email sign-in, not a social connect.
    const sent = await enterEmail(t, browser, EMAIL);
    expect(sent.status).toBe(200);
    const codeHtml = await sent.text();
    expect(codeHtml).toContain("Check your email");
    expect(codeHtml).not.toContain("connect Google");
    expect((await attempt(t, browser)).pendingSocialProvider).toBeUndefined();

    const code = await emailedCode();
    await completedPage(await submitCode(t, browser, code), nameTitle);
    const consent = await completedPage(await chooseName(t, browser, "Alice"), consentTitle);
    tokens(popupMessage(await (await decide(t, browser, consent, "allow")).text()));
    expect(await socialIdentities(t)).toEqual([]);
  });

  test("asking for a code to another address drops the waiting account", async () => {
    const t = setup();
    const { browser, response } = await socialCallback(t);
    await mailboxCheck(response);
    const other = "alice@personal.example";
    const code = await sentCode(t, browser, other);
    const row = await attempt(t, browser);
    for (const name of ["pendingSocialProvider", "pendingSocialSubject", "pendingSocialEmail", "pendingSocialName"] as const) {
      expect(row[name]).toBeUndefined();
    }
    // A plain email sign-in for the other address: it chooses a name, and connects nothing.
    await completedPage(await submitCode(t, browser, code), nameTitle);
    const consent = await completedPage(await chooseName(t, browser, "Alice P."), consentTitle);
    const claims = await verifiedClaims(t, tokens(popupMessage(await (await decide(t, browser, consent, "allow")).text())).accessToken);
    expect(claims).toMatchObject({ email: other, name: "Alice P." });
    expect(await socialIdentities(t)).toEqual([]);
  });

  test.each(["another provider", "enterprise SSO"])("switching to %s drops the waiting account and its code", async (other) => {
    const t = setup();
    await enterprise(t);
    const { browser, response } = await socialCallback(t);
    await mailboxCheck(response);
    const code = await emailedCode();
    if (other === "enterprise SSO") await authorize(await form(t, "/auth/email", { attempt: browser.key, email: "bob@acme.com" }, browser.cookie));
    else await beginSocial(t, browser, "apple");
    const row = await attempt(t, browser);
    for (const name of ["pendingSocialProvider", "pendingSocialSubject", "pendingSocialEmail", "pendingSocialName", "verifiedSocialProvider", "verifiedSocialSubject"] as const) {
      expect(row[name]).toBeUndefined();
    }
    const stale = await (await submitCode(t, browser, code)).text();
    expect(stale).toMatch(/expired/i);
    expect(stale).not.toContain(consentTitle);
    expect(stale).not.toContain(nameTitle);
    await expectNoIdentity(t);
    expect(await socialIdentities(t)).toEqual([]);
  });

  test("an account connected to another reviewer meanwhile is refused, not moved", async () => {
    const t = setup();
    const bob = await emailReviewer(t, "bob@acme.com", "Bob");
    const { browser, response } = await socialCallback(t);
    await mailboxCheck(response);
    const code = await emailedCode();
    await t.run(async ({ db }) => {
      const reviewerId = db.normalizeId("reviewers", bob.sub);
      assert.ok(reviewerId);
      await db.insert("socialIdentities", { provider: "google", subject: ALICE_IDP_ID, reviewerId, email: "bob@acme.com", createdAt: Date.now() });
    });
    const answer = await submitCode(t, browser, code);
    expect(answer.status).toBe(409);
    expect(await refused(answer)).toContain("already connected");
    expect(await reviewers(t)).toEqual([expect.objectContaining({ _id: bob.sub })]);
    expect(await sessions(t)).toHaveLength(1);
    expect(await socialIdentities(t)).toEqual([expect.objectContaining({ subject: ALICE_IDP_ID, reviewerId: bob.sub })]);
  });

  test("development sign-in shows the connecting code on the page and sends no email", async () => {
    setEnv("RESEND_API_KEY", undefined);
    process.env.CRITIQS_DEV_SIGN_IN = "enabled";
    process.env.CRITIQS_AUTH_ISSUER = "http://127.0.0.1:3210";
    const t = setup();
    const { browser, response } = await socialCallback(t);
    const page = await mailboxCheck(response);
    expect(page).toContain("Development sign-in");
    const code = /<strong id="development-code">(\d{6})<\/strong>/.exec(page)?.[1];
    assert.ok(code, "Expected the development code on the page");
    expect(emails()).toEqual([]);
    await completedPage(await submitCode(t, browser, code), consentTitle);
    expect(await socialIdentities(t)).toEqual([expect.objectContaining({ provider: "google", subject: ALICE_IDP_ID })]);
  });
});

describe("Social account identity", () => {
  test.each([
    ["missing", undefined],
    ["null", null],
    ["empty", ""],
    ["blank", "   "],
    ["not a string", 42],
    ["longer than 512 characters", "x".repeat(513)],
  ] as const)("refuses a profile whose idp_id is %s, sending no code", async (_reason, idpId) => {
    const t = setup();
    profile.idp_id = idpId;
    const { browser, response } = await socialCallback(t);
    expect(await refused(response)).toContain("didn&#39;t finish");
    expect(emails()).toEqual([]);
    expect(workosCalls()).toHaveLength(1);
    await expectNoIdentity(t);
    expect(await socialIdentities(t)).toEqual([]);
    expect(await t.run(({ db }) => db.query("signInAttempts").withIndex("by_key", (q) => q.eq("key", browser.key)).unique())).toBeNull();
  });

  test("the provider's ID is trimmed, and keys the account rather than its address", async () => {
    const t = setup();
    profile.idp_id = `  ${ALICE_IDP_ID}\n`;
    const alice = await connectedReviewer(t);
    expect(await socialIdentities(t)).toEqual([expect.objectContaining({ subject: ALICE_IDP_ID, reviewerId: alice.sub })]);
    // The same address from another Google account is a different account: it proves the mailbox again.
    profile.idp_id = "google-oauth2|someone-else";
    await mailboxCheck((await socialCallback(t)).response);
  });
});

describe("Returning with a connected social account", () => {
  test.each(providers)("%s signs straight in with one click and no email code", async (provider) => {
    const t = setup();
    const first = await connectedReviewer(t, provider);
    const sent = emails().length;
    for (let visit = 0; visit < 2; visit++) {
      const { response } = await socialCallback(t, provider);
      expect(response.status).toBe(200);
      const claims = await verifiedClaims(t, tokens(popupMessage(await response.text())).accessToken);
      expect(claims).toMatchObject({ sub: first.sub, email: EMAIL, name: "Alice Ng", origin: PROTOTYPE });
    }
    expect(emails()).toHaveLength(sent);
    expect(await socialIdentities(t)).toEqual([expect.objectContaining({ provider, subject: ALICE_IDP_ID, reviewerId: first.sub })]);
    expect(await reviewers(t)).toHaveLength(1);
  });

  test("a returning account still asks a site it was never allowed on for consent", async () => {
    const t = setup();
    const first = await connectedReviewer(t);
    const browser = await browserAttempt(await t.fetch(`/auth/start?${new URLSearchParams({ origin: "https://other-proto.example", state: CLIENT_STATE })}`));
    const { response } = await socialCallback(t, "google", browser);
    const consent = await completedPage(response, consentTitle);
    expect(consent).toContain("https://other-proto.example");
    expect(await sessions(t)).toHaveLength(1);
    expect((await attempt(t, browser)).profile?.subject).toBe(first.sub);
  });

  test("a different address reported for the same account still signs in the reviewer it was connected to", async () => {
    const t = setup();
    const alice = await connectedReviewer(t);
    const bob = await emailReviewer(t, "bob@acme.com", "Bob");
    const sent = emails().length;
    profile.email = "bob@acme.com";
    const { response } = await socialCallback(t);
    const claims = await verifiedClaims(t, tokens(popupMessage(await response.text())).accessToken);
    expect(claims).toMatchObject({ sub: alice.sub, email: EMAIL, name: "Alice Ng" });
    expect(claims.sub).not.toBe(bob.sub);
    expect(emails()).toHaveLength(sent);
    expect(await reviewers(t)).toEqual(expect.arrayContaining([
      expect.objectContaining({ _id: alice.sub, email: EMAIL }),
      expect.objectContaining({ _id: bob.sub, email: "bob@acme.com", name: "Bob" }),
    ]));
    expect(await socialIdentities(t)).toEqual([expect.objectContaining({ reviewerId: alice.sub, email: EMAIL })]);
  });

  test.each([EMAIL, "alice@personal.example"])(
    "is refused once the reviewer's organization requires SSO, whatever address the provider reports (%s)",
    async (reported) => {
      const t = setup();
      const { enforce } = await enterprise(t);
      await connectedReviewer(t);
      await enforce();
      profile.email = reported;
      const sent = emails().length;
      await expectSsoRequired((await socialCallback(t)).response);
      expect(emails()).toHaveLength(sent);
      expect(await sessions(t)).toHaveLength(1);
    },
  );

  test("is refused when the address the provider reports now is on a domain that requires SSO", async () => {
    const t = setup();
    profile.email = "alice@personal.example";
    await connectedReviewer(t, "google", "alice@personal.example");
    await enterprise(t, true);
    profile.email = EMAIL;
    await expectSsoRequired((await socialCallback(t)).response);
    expect(await sessions(t)).toHaveLength(1);
  });

  test("a connection whose reviewer is gone is removed, and the account proves its mailbox again", async () => {
    const t = setup();
    const gone = await connectedReviewer(t);
    await t.run(async ({ db }) => {
      const id = db.normalizeId("reviewers", gone.sub);
      assert.ok(id);
      await db.delete(id);
    });
    const { browser, response } = await socialCallback(t);
    await mailboxCheck(response);
    expect(await socialIdentities(t)).toEqual([]);
    const consent = await completedPage(await submitCode(t, browser, await emailedCode()), consentTitle);
    const claims = await verifiedClaims(t, tokens(popupMessage(await (await decide(t, browser, consent, "allow")).text())).accessToken);
    expect(claims.sub).not.toBe(gone.sub);
    expect(await socialIdentities(t)).toEqual([expect.objectContaining({ subject: ALICE_IDP_ID, reviewerId: claims.sub })]);
  });

  test.each([false, true])("device sign-in connects once with a code, then approves with none (keepSignedIn=%p)", async (keepSignedIn) => {
    const t = setup();
    const title = keepSignedIn ? "Approve Critiqs access?" : "Approve Critiqs setup?";
    const approve = async (connecting: boolean) => {
      const { page, poll } = await device(t, keepSignedIn);
      const browser = await browserAttempt(page);
      const { state } = await beginSocial(t, browser);
      const answer = connecting ? await connectAccount(t, browser, state) : await callback(t, state, browser.cookie);
      const consent = await completedPage(answer, title);
      await completedPage(await decide(t, browser, consent, "approve"), keepSignedIn ? "Access approved" : "Setup approved");
      const body = await (await poll()).json();
      assert.ok(typeof body.accessToken === "string");
      return await verifiedClaims(t, body.accessToken);
    };
    const first = await approve(true);
    expect(emails()).toHaveLength(1);
    const again = await approve(false);
    expect(emails()).toHaveLength(1);
    expect(again).toMatchObject({ sub: first.sub, email: EMAIL, origin: ISSUER });
    expect(await socialIdentities(t)).toEqual([expect.objectContaining({ subject: ALICE_IDP_ID, reviewerId: first.sub })]);
  });
});

/** The binding hash the server derives from a browser's sign-in cookie. */
function bindingOf(browser: Browser) {
  return hashSecret(browser.cookie.slice("critiqs_sign_in=".length));
}

function socialProfileArg(provider: Provider = "google") {
  return {
    email: EMAIL, firstName: "Alice", lastName: "Ng", organizationId: null, connectionId: "conn_google",
    connectionType: connectionTypes[provider], idpId: ALICE_IDP_ID,
  };
}

describe("Sign-in steps that race each other", () => {
  test("a name chosen for an account connected elsewhere meanwhile creates no reviewer", async () => {
    const t = setup();
    const bob = await emailReviewer(t, "bob@acme.com", "Bob");
    profile.first_name = undefined;
    profile.last_name = undefined;
    const browser = await popup(t);
    const { state } = await beginSocial(t, browser);
    await completedPage(await connectAccount(t, browser, state), nameTitle);
    await t.run(async ({ db }) => {
      const reviewerId = db.normalizeId("reviewers", bob.sub);
      assert.ok(reviewerId);
      await db.insert("socialIdentities", { provider: "google", subject: ALICE_IDP_ID, reviewerId, email: "bob@acme.com", createdAt: Date.now() });
    });
    const before = await reviewers(t);
    const answer = await chooseName(t, browser, "Alice");
    expect(answer.status).toBe(409);
    expect(await refused(answer)).toContain("already connected");
    expect(await reviewers(t)).toEqual(before);
    expect(await socialIdentities(t)).toEqual([expect.objectContaining({ subject: ALICE_IDP_ID, reviewerId: bob.sub })]);
  });

  test.each(["social sign-in", "enterprise SSO"])("a code reserved before switching to %s can't be stored", async (method) => {
    const t = setup();
    await enterprise(t);
    const browser = await popup(t);
    const bindingHash = await bindingOf(browser);
    const prepared = await t.mutation(internal.signIn.prepareCode, { key: browser.key, bindingHash, email: EMAIL });
    assert.ok(prepared.status === "ready");
    if (method === "social sign-in") await beginSocial(t, browser);
    else await authorize(await enterEmail(t, browser));
    const stored = await t.mutation(internal.signIn.storeCode, {
      key: browser.key, bindingHash, generation: prepared.generation, digest: "digest", expiresAt: Date.now() + 600_000,
    });
    expect(stored).toBe(false);
    expect((await attempt(t, browser)).codeDigest).toBeUndefined();
  });

  test("an earlier social answer still being exchanged can't act once the window went to the provider again", async () => {
    const t = setup();
    const browser = await popup(t);
    const bindingHash = await bindingOf(browser);
    const { state: first } = await beginSocial(t, browser);
    let newer: { key: string; generation: number } | null = null;
    exchange = async () => {
      // Meanwhile the window started over, and the newer answer came back and is being exchanged too.
      const { state: second } = await beginSocial(t, browser);
      newer = await t.mutation(internal.signIn.claimSso, { stateHash: await hashSecret(second), bindingHash });
      return tokenResponse();
    };
    expect(await refused(await callback(t, first, browser.cookie))).toContain("Sign-in expired");
    expect(emails()).toEqual([]);
    const pending = await attempt(t, browser);
    expect(pending.pendingSocialProvider).toBeUndefined();
    expect(pending.socialProvider).toBe("google");
    // The newer answer still finishes.
    assert.ok(newer !== null);
    const { generation } = newer;
    const completed = await t.mutation(internal.signIn.completeSocial, {
      key: browser.key, bindingHash, generation, consentHash: await hashSecret("consent"), profile: socialProfileArg(),
    });
    expect(completed).toMatchObject({ status: "code", email: EMAIL, provider: "google" });
    await expectNoIdentity(t);
  });

  test("an earlier enterprise SSO answer still being exchanged can't act once the window went to the identity provider again", async () => {
    const t = setup();
    await enterprise(t);
    profile = { ...profile, connection_type: "OktaSAML", connection_id: "conn_okta_acme", organization_id: "org_acme", idp_id: "okta|alice" };
    const browser = await popup(t);
    const bindingHash = await bindingOf(browser);
    const { state: first } = await authorize(await enterEmail(t, browser));
    exchange = async () => {
      const { state: second } = await authorize(await enterEmail(t, browser));
      await t.mutation(internal.signIn.claimSso, { stateHash: await hashSecret(second), bindingHash });
      return tokenResponse();
    };
    expect(await refused(await callback(t, first, browser.cookie))).toContain("Sign-in expired");
    const row = await attempt(t, browser);
    expect(row.verifiedEmail).toBeUndefined();
    expect(row.profile).toBeUndefined();
    await expectNoIdentity(t);
  });

  test("a code first sent from the email page, after the callback couldn't send one, connects no account", async () => {
    const t = setup();
    // The address can't receive another code just now.
    const limit = await t.run(({ db }) => db.insert("signInLimits", { key: `send:${EMAIL}`, count: 1000, expiresAt: Date.now() + 60 * 60 * 1000 }));
    const { browser, response } = await socialCallback(t);
    expect(response.status).toBe(429);
    expect(emails()).toEqual([]);
    expect((await attempt(t, browser)).pendingSocialProvider).toBe("google");
    await t.run(({ db }) => db.delete(limit));
    // Back on the email page, the same address: an ordinary code, as the page says.
    const page = await enterEmail(t, browser);
    expect(page.status).toBe(200);
    const text = await page.text();
    expect(text).toContain("a 6-digit code is on its way");
    expect(text).not.toContain("to connect Google");
    const row = await attempt(t, browser);
    for (const name of ["pendingSocialProvider", "pendingSocialSubject", "pendingSocialEmail", "pendingSocialName"] as const) {
      expect(row[name]).toBeUndefined();
    }
    await completedPage(await submitCode(t, browser, await emailedCode()), nameTitle);
    await completedPage(await chooseName(t, browser, "Alice"), consentTitle);
    expect(await socialIdentities(t)).toEqual([]);
  });
});

describe("Enforcing SSO for the other address a connected account reports", () => {
  const PERSONAL = "alice@personal.example";

  /** Alice's Google account, connected to her personal address, now reporting her work address on Acme's optional SSO domain. */
  async function reportingWorkAddress(t: Deployment) {
    profile.email = PERSONAL;
    await connectedReviewer(t, "google", PERSONAL);
    const acme = await enterprise(t);
    profile.email = EMAIL;
    return acme;
  }

  test("before site consent: no session and no remembered site", async () => {
    const t = setup();
    const { enforce } = await reportingWorkAddress(t);
    const browser = await browserAttempt(await t.fetch(`/auth/start?${new URLSearchParams({ origin: "https://other-proto.example", state: CLIENT_STATE })}`));
    const consent = await completedPage((await socialCallback(t, "google", browser)).response, consentTitle);
    expect(consent).toContain(PERSONAL);
    const sessionsBefore = await sessions(t);
    const grantsBefore = await siteGrants(t);

    await enforce();
    expect(await refused(await decide(t, browser, consent, "allow"))).toMatch(/expired|Sign in with your organization/i);
    expect(await sessions(t)).toEqual(sessionsBefore);
    expect(await siteGrants(t)).toEqual(grantsBefore);
  });

  test("before device approval: the browser can't approve", async () => {
    const t = setup();
    const { enforce } = await reportingWorkAddress(t);
    const { page, poll } = await device(t, true);
    const browser = await browserAttempt(page);
    const { state } = await beginSocial(t, browser);
    const consent = await completedPage(await callback(t, state, browser.cookie), "Approve Critiqs access?");
    const sessionsBefore = await sessions(t);

    await enforce();
    expect(await refused(await decide(t, browser, consent, "approve"))).not.toContain("Access approved");
    expect(await t.run(({ db }) => db.query("deviceGrants").collect())).toEqual([expect.objectContaining({ status: "pending" })]);
    const body = await (await poll()).json();
    expect(body.accessToken).toBeUndefined();
    expect(await sessions(t)).toEqual(sessionsBefore);
  });

  test.each([false, true])("between approval and the poll: no tokens (keepSignedIn=%p)", async (keepSignedIn) => {
    const t = setup();
    const { enforce } = await reportingWorkAddress(t);
    const { page, poll } = await device(t, keepSignedIn);
    const browser = await browserAttempt(page);
    const { state } = await beginSocial(t, browser);
    const consent = await completedPage(await callback(t, state, browser.cookie), keepSignedIn ? "Approve Critiqs access?" : "Approve Critiqs setup?");
    await completedPage(await decide(t, browser, consent, "approve"), keepSignedIn ? "Access approved" : "Setup approved");
    const sessionsBefore = await sessions(t);

    await enforce();
    const result = await poll();
    expect(result.status).toBe(400);
    const body = await result.json();
    expect(body.error).toBe("access_denied");
    expect(body.accessToken).toBeUndefined();
    expect(body.refreshToken).toBeUndefined();
    expect(await sessions(t)).toEqual(sessionsBefore);
  });

  test("the same address reported again is not recorded, and signs in as before", async () => {
    const t = setup();
    await connectedReviewer(t);
    const { response } = await socialCallback(t);
    tokens(popupMessage(await response.text()));
    expect(await sessions(t)).toHaveLength(2);
  });
});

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
  previousEnv = Object.fromEntries(Object.keys(settings).map((name) => [name, process.env[name]]));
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

async function authorize(response: Response) {
  expect(response.status).toBe(302);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
  const location = response.headers.get("Location");
  assert.ok(location, "Expected a WorkOS authorization URL");
  const url = new URL(location);
  const state = url.searchParams.get("state");
  assert.ok(state, "Expected an OAuth state");
  return { url, state };
}

async function beginSocial(t: Deployment, browser: Browser, provider: Provider = "google") {
  return authorize(await startSocial(t, browser, provider));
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
  const request = outbound.filter((request) => request.url === RESEND).at(-1);
  assert.ok(request, "Expected a sign-in email");
  const { subject, to } = await request.json();
  expect(to).toEqual([email]);
  assert.ok(typeof subject === "string");
  const code = /^(\d{6}) is your Critiqs sign-in code/.exec(subject)?.[1];
  assert.ok(code, "Expected a six-digit email code");
  return code;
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
    await completedPage(await callback(t, state, browser.cookie), consentTitle);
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
    await completedPage(await callback(t, state, browser.cookie), consentTitle);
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
    const consent = await completedPage(await callback(t, state, browser.cookie), consentTitle);
    expect(consent).toContain(PROTOTYPE);
    expect(consent).toContain("Alice Ng");
    const verified = await attempt(t, browser);
    expect(verified.verifiedEmail).toBe(EMAIL);
    expect(verified.ssoVerified).not.toBe(true);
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

    const signedIn = tokens(popupMessage(await (await decide(t, browser, consent, "allow")).text()));
    const claims = await verifiedClaims(t, signedIn.accessToken);
    expect(claims).toMatchObject({ email: EMAIL, name: "Alice Ng", origin: PROTOTYPE });
    expect(signedIn.refreshToken).not.toBe(WORKOS_ACCESS_TOKEN);
    expect(await sessions(t)).toHaveLength(1);
    const refresh = (origin: string) => postJson(t, "/auth/refresh", { refreshToken: signedIn.refreshToken }, origin);
    expect((await refresh("https://other.example")).status).toBe(401);
    const renewed = await refresh(PROTOTYPE);
    expect(renewed.status).toBe(200);
    const next = tokens(await renewed.json());
    expect(next.refreshToken).not.toBe(signedIn.refreshToken);
    expect(await verifiedClaims(t, next.accessToken)).toMatchObject({ sub: claims.sub, email: EMAIL, origin: PROTOTYPE });
    expect(outbound).toHaveLength(1);
  });

  test.each([
    ["missing", undefined, undefined],
    ["too long", "x".repeat(61), "Ng"],
  ] as const)("Apple asks for a display name when its profile name is %s", async (_reason, firstName, lastName) => {
    const t = setup();
    profile = { ...profile, connection_type: "AppleOAuth", first_name: firstName, last_name: lastName };
    const browser = await popup(t);
    const { state } = await beginSocial(t, browser, "apple");
    await completedPage(await callback(t, state, browser.cookie), nameTitle);
    await expectNoIdentity(t);

    const consent = await completedPage(await chooseName(t, browser, "Alice N."), consentTitle);
    const signedIn = tokens(popupMessage(await (await decide(t, browser, consent, "allow")).text()));
    expect(await verifiedClaims(t, signedIn.accessToken)).toMatchObject({ email: EMAIL, name: "Alice N." });
    expect(workosCalls()).toHaveLength(1);
  });

  test("declining consent creates no session or remembered site", async () => {
    const t = setup();
    const browser = await popup(t);
    const { state } = await beginSocial(t, browser);
    const consent = await completedPage(await callback(t, state, browser.cookie), consentTitle);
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
      connection_type: "GoogleOAuth", connection_id: "conn_google", organization_id: null,
    };
    const browser = await popup(t);
    const { state } = await beginSocial(t, browser);
    const response = await callback(t, state, browser.cookie);
    expect(response.status).toBe(200);
    const next = tokens(popupMessage(await response.text()));
    const claims = await verifiedClaims(t, next.accessToken);
    expect(claims).toMatchObject({ sub: original.sub, email, name: original.name, profile_version: original.profile_version });
    expect(await reviewers(t)).toEqual([expect.objectContaining({ _id: original.sub, email, name: original.name })]);
    expect(await siteGrants(t)).toEqual(grants);
    const returning = signedIn(claims);
    expect(await returning.query(api.organizations.mine, {})).toEqual(organizations);
    expect(await returning.query(api.projects.get, { projectId })).toMatchObject({ name: "Pilot", isOwner: true });
    expect(outbound).toHaveLength(2);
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
    await completedPage(await callback(t, state, browser.cookie), consentTitle);
    expect(outbound).toHaveLength(1);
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

    const consent = await completedPage(await complete(), consentTitle);
    assert.ok(replayDuringExchange, "Expected a replay while the first exchange was still in progress");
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
      await callback(t, state, browser.cookie),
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
    expect(outbound).toHaveLength(1);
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
    await completedPage(await callback(t, state, browser.cookie), nameTitle);
    expect((await attempt(t, browser)).verifiedEmail).toBe(EMAIL);

    await enforce();
    await expectSsoRequired(await chooseName(t, browser, "Alice"));
    await expectNoIdentity(t);
  });

  test("enforcement before site consent prevents a session and a remembered grant", async () => {
    const t = setup();
    const { enforce } = await enterprise(t);
    const browser = await popup(t);
    const { state } = await beginSocial(t, browser);
    const consent = await completedPage(await callback(t, state, browser.cookie), consentTitle);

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
    const consent = await completedPage(await callback(t, state, browser.cookie), "Approve Critiqs access?");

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
      await callback(t, state, browser.cookie),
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

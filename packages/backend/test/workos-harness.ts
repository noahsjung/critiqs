import assert from "node:assert/strict";
import { afterEach, beforeEach, expect } from "bun:test";
import type { FunctionArgs } from "convex/server";
import { internal } from "../convex/_generated/api";
import { reviewer, type setup } from "./harness";
import { useSignIn } from "./sign-in-harness";

export const ISSUER = "https://critiqs-auth.example";
export const PROTOTYPE = "https://proto.example";
export const PANEL = "https://critiqs.example";
export const CLIENT_STATE = "prototype-state";
export const EMAIL = "alice@acme.com";
export const API_BASE = "https://workos.example";
export const API_KEY = "sk_test_critiqs";
export const CLIENT_ID = "client_critiqs";
export const WORKOS_ORG = "org_acme";
export const AUTHORIZATION_CODE = "workos-authorization-code";
export const WORKOS_TOKEN = "workos-access-token";
export const RESEND = "https://api.resend.com/emails";

type Deployment = ReturnType<typeof setup>;

export function useWorkos(reply: (url: URL) => Response | Promise<Response> | undefined, settings: Record<string, string> = {}) {
  useSignIn({
    WORKOS_API_KEY: API_KEY,
    WORKOS_CLIENT_ID: CLIENT_ID,
    WORKOS_API_BASE: API_BASE,
    CRITIQS_AUTH_ISSUER: ISSUER,
    CRITIQS_WEB_ORIGINS: PANEL,
    RESEND_API_KEY: "re_test_critiqs",
    CRITIQS_EMAIL_FROM: "Critiqs <sign-in@critiqs.example>",
    ...settings,
  });
  const outbound: Request[] = [];
  let realFetch: typeof fetch;
  beforeEach(() => {
    realFetch = globalThis.fetch;
    const standIn = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const request = new Request(input, init);
      outbound.push(request);
      if (request.url === RESEND) return Response.json({ id: "email_1" });
      const url = new URL(request.url);
      const response = reply(url);
      if (response === undefined) throw new Error(`Unexpected outbound request: ${request.method} ${url.origin}${url.pathname}`);
      return response;
    };
    globalThis.fetch = Object.assign(standIn, { preconnect: realFetch.preconnect });
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    outbound.length = 0;
  });
  return { outbound, workosCalls: () => outbound.filter((request) => request.url !== RESEND) };
}

export function tokenResponse(profile: Record<string, unknown>) {
  return Response.json({ profile, access_token: WORKOS_TOKEN, token_type: "Bearer", expires_in: 300 });
}

export type SsoSettings = Partial<Omit<FunctionArgs<typeof internal.sso.configure>, "organizationId">>;

export async function organization(t: Deployment, admin = reviewer("Owner"), name = "Acme") {
  const organizationId = await t.run(async ({ db }) => {
    const { tokenIdentifier, name: adminName, email } = admin;
    const userId = await db.insert("users", { tokenIdentifier, name: adminName, email, imageUrl: null });
    const organizationId = await db.insert("organizations", { name, createdBy: userId, createdAt: Date.now() });
    await db.insert("memberships", { organizationId, userId, role: "admin", createdAt: Date.now() });
    return organizationId;
  });
  return { organizationId };
}

export function configure(t: Deployment, org: Awaited<ReturnType<typeof organization>>, settings: SsoSettings = {}) {
  return t.mutation(internal.sso.configure, {
    ...org,
    domains: ["acme.com"],
    workosOrganizationId: WORKOS_ORG,
    enabled: true,
    ...settings,
  });
}

export function form(t: Deployment, path: string, fields: Record<string, string>, cookie = "") {
  return t.fetch(path, { method: "POST", headers: { Cookie: cookie }, body: new URLSearchParams(fields).toString() });
}

export function postJson(t: Deployment, path: string, body: object, origin = PANEL) {
  return t.fetch(path, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

export function field(page: string, name: "attempt" | "consent") {
  const value = new RegExp(`name="${name}" value="([^"]+)"`).exec(page)?.[1];
  assert.ok(value, `Expected the ${name} form field`);
  return value;
}

export async function browserAttempt(response: Response) {
  expect(response.status).toBe(200);
  const cookie = response.headers.get("Set-Cookie")?.split(";")[0] ?? "";
  assert.ok(cookie.startsWith("critiqs_sign_in="), "Expected the sign-in cookie");
  const page = await response.text();
  return { key: field(page, "attempt"), cookie, page };
}

export type Browser = Awaited<ReturnType<typeof browserAttempt>>;

export function enterEmail(t: Deployment, browser: Browser, email = EMAIL) {
  return form(t, "/auth/email", { attempt: browser.key, email }, browser.cookie);
}

function unescapeHtml(text: string) {
  return text.replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));
}

/**
 * The address a same-origin continuation page sends the window on to. Not a
 * redirect: browsers apply `form-action 'self'` to each hop of a form's redirects.
 */
export async function continuation(response: Response, title = "Continuing to your organization&#39;s sign-in") {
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
  return unescapeHtml(refresh);
}

export async function authorize(response: Response, title?: string) {
  const url = new URL(await continuation(response, title));
  const state = url.searchParams.get("state");
  assert.ok(state, "Expected an OAuth state");
  return { url, state };
}

export function delivery(page: string) {
  const json = /const \{ message, origin \} = (.*);/.exec(page)?.[1];
  assert.ok(json, "Expected the popup's sign-in message");
  return JSON.parse(json);
}

export function readTokens(body: { accessToken?: unknown; refreshToken?: unknown }) {
  const { accessToken, refreshToken } = body;
  assert.ok(typeof accessToken === "string" && accessToken.length > 0, "Expected a Critiqs access token");
  assert.ok(typeof refreshToken === "string" && refreshToken.length > 0, "Expected a Critiqs refresh token");
  return { accessToken, refreshToken };
}

export async function verifiedClaims(t: Deployment, token: string) {
  const [header, payload, signature, extra] = token.split(".");
  assert.ok(header && payload && signature && extra === undefined, "Expected a signed JWT");
  const { keys } = await (await t.fetch("/.well-known/jwks.json")).json();
  expect(JSON.parse(Buffer.from(header, "base64url").toString())).toMatchObject({ alg: "ES256", kid: keys[0].kid });
  const key = await crypto.subtle.importKey("jwk", keys[0], { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  expect(await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" }, key, Buffer.from(signature, "base64url"), new TextEncoder().encode(`${header}.${payload}`),
  )).toBe(true);
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
  // Bun writes asymmetric matchers into the checked object. Keep the original subject.
  expect({ ...claims }).toMatchObject({ iss: new URL(ISSUER).origin, aud: "critiqs", email_verified: true, sub: expect.any(String) });
  return claims;
}

export async function readCode(request: Request) {
  const { to, subject } = await request.json();
  assert.ok(typeof subject === "string");
  const code = /^(\d{6}) is your Critiqs sign-in code/.exec(subject)?.[1];
  assert.ok(code, "Expected a six-digit code in the sign-in email");
  return { code, to };
}

import { expect, test } from "bun:test";
import { ACCESS_TOKEN_SECONDS, accessTokenSeconds, issueAccessToken } from "../convex/lib/tokens";

// T9.8: CRITIQS_TEST_ACCESS_TOKEN_SECONDS, for test deployments only, can only shorten an access token's life.

test("T9.8 unset, an access token lasts what it always has: 15 minutes", () => {
  expect(ACCESS_TOKEN_SECONDS).toBe(900);
  expect(accessTokenSeconds({})).toBe(900);
  expect(accessTokenSeconds({ CRITIQS_TEST_ACCESS_TOKEN_SECONDS: "" })).toBe(900);
});

test("T9.8 from 30 seconds up to 15 minutes, it lasts what the setting says", () => {
  for (const seconds of [30, 31, 120, 899, 900]) expect(accessTokenSeconds({ CRITIQS_TEST_ACCESS_TOKEN_SECONDS: String(seconds) })).toBe(seconds);
  expect(accessTokenSeconds({ CRITIQS_TEST_ACCESS_TOKEN_SECONDS: " 45 " })).toBe(45);
});

test("T9.8 below 30 seconds, longer than today's, or not a whole number: the 15 minutes, never longer", () => {
  for (const asked of ["29", "0", "-30", "901", "86400", "30.5", "1e3", "abc", "30s"]) expect(accessTokenSeconds({ CRITIQS_TEST_ACCESS_TOKEN_SECONDS: asked })).toBe(900);
});

test("T9.8 the tokens issued follow the setting", async () => {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const before = { key: process.env.CRITIQS_AUTH_PRIVATE_KEY, life: process.env.CRITIQS_TEST_ACCESS_TOKEN_SECONDS };
  process.env.CRITIQS_AUTH_PRIVATE_KEY = JSON.stringify(jwk);
  try {
    const profile = { subject: "dana", name: "Dana", email: "dana@example.com", pictureUrl: null };
    const now = 1_800_000_000_000;
    delete process.env.CRITIQS_TEST_ACCESS_TOKEN_SECONDS;
    expect((await issueAccessToken("https://issuer", profile, "https://acme.dev", now)).expiresAt).toBe(now + 900_000);
    process.env.CRITIQS_TEST_ACCESS_TOKEN_SECONDS = "30";
    expect((await issueAccessToken("https://issuer", profile, "https://acme.dev", now)).expiresAt).toBe(now + 30_000);
    process.env.CRITIQS_TEST_ACCESS_TOKEN_SECONDS = "3600";
    expect((await issueAccessToken("https://issuer", profile, "https://acme.dev", now)).expiresAt).toBe(now + 900_000);
  } finally {
    if (before.key === undefined) delete process.env.CRITIQS_AUTH_PRIVATE_KEY;
    else process.env.CRITIQS_AUTH_PRIVATE_KEY = before.key;
    if (before.life === undefined) delete process.env.CRITIQS_TEST_ACCESS_TOKEN_SECONDS;
    else process.env.CRITIQS_TEST_ACCESS_TOKEN_SECONDS = before.life;
  }
});

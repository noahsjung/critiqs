import { afterEach, beforeAll, beforeEach } from "bun:test";
import { setup } from "./harness";
import { applyTestEnv } from "./review-harness";

export const LOCAL = "http://127.0.0.1:3211";

export function useSignIn(settings: Record<string, string> = {}) {
  let signingKey: string;
  let restore: () => void;

  beforeAll(async () => {
    const { privateKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
    signingKey = JSON.stringify(await crypto.subtle.exportKey("jwk", privateKey));
  });
  beforeEach(() => {
    restore = applyTestEnv(
      { CRITIQS_AUTH_PRIVATE_KEY: signingKey, ...settings },
      ["CRITIQS_AUTH_ISSUER", "CRITIQS_DEV_SIGN_IN", "RESEND_API_KEY", "CRITIQS_EMAIL_FROM"].filter((name) => !(name in settings)),
    );
  });
  afterEach(() => restore());
}

export function local() {
  process.env.CRITIQS_AUTH_ISSUER = LOCAL;
  process.env.CRITIQS_DEV_SIGN_IN = "enabled";
  return setup();
}

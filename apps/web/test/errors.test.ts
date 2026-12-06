import { afterEach, describe, expect, test } from "bun:test";
import * as Sentry from "@sentry/react";
import { errorReportingOptions, scrubBreadcrumb, scrubText, scrubUrl, startErrorReporting } from "../src/errors.ts";

// Error reporting on the website: off without a DSN, and what it sends
// carries no page keys, tokens in addresses, or what people typed or read.

const DSN = "https://public@o1.ingest.us.sentry.io/2";
const REVIEW_KEY = "abcdefghijklmnopqrstuvwxyz";
const THREAD_KEY = "thr3adK3y_secret";

afterEach(async () => {
  await Sentry.close();
  history.replaceState(null, "", "/");
});

/** Starts reporting with a transport that keeps what Sentry would send. */
function reportInto(sent: string[]) {
  const options = errorReportingOptions({ VITE_SENTRY_DSN: DSN, MODE: "test" })!;
  Sentry.init({
    ...options,
    transport: () => ({
      send: async (envelope) => {
        sent.push(JSON.stringify(envelope));
        return {};
      },
      flush: async () => true,
    }),
  });
}

describe("error reporting", () => {
  test("without a DSN nothing starts", () => {
    expect(startErrorReporting({ MODE: "production" })).toBe(false);
    expect(startErrorReporting({ VITE_SENTRY_DSN: "  ", MODE: "production" })).toBe(false);
    expect(Sentry.getClient()).toBeUndefined();
  });

  test("the environment falls back to the build's mode, and the release is the commit", () => {
    expect(errorReportingOptions({ VITE_SENTRY_DSN: DSN, MODE: "production" })).toMatchObject({ environment: "production", release: undefined, tracesSampleRate: 0 });
    expect(errorReportingOptions({ VITE_SENTRY_DSN: DSN, VITE_SENTRY_ENVIRONMENT: "preview", VITE_SENTRY_RELEASE: "4b3f5f57", MODE: "production" })).toMatchObject({ environment: "preview", release: "4b3f5f57" });
  });

  test("an error on a review page reaches Sentry without the key, query, hash, typed text, or personal details", async () => {
    const sent: string[] = [];
    // Silenced before Sentry wraps the console, so the call below still goes through Sentry.
    const realError = console.error;
    console.error = () => {};
    reportInto(sent);
    history.replaceState(null, "", `/r/${REVIEW_KEY}?code=sign-in-123&state=sso-state#/pricing`);
    Sentry.setUser({ id: "user_1", email: "sam@example.com", username: "Sam Lee", ip_address: "203.0.113.9" });
    console.error("My private comment text");
    Sentry.addBreadcrumb({ category: "console", message: "My private comment text" });
    Sentry.addBreadcrumb({ category: "ui.click", message: "button.send > My private comment text" });
    Sentry.addBreadcrumb({ category: "navigation", data: { from: `/t#${THREAD_KEY}`, to: `/r/${REVIEW_KEY}?code=sign-in-123` } });
    Sentry.addBreadcrumb({ category: "fetch", data: { url: `https://backend.example/capture?threadPage=${THREAD_KEY}`, method: "GET" } });
    Sentry.captureException(new Error(`Failed to load https://critiqs.app/t/${THREAD_KEY}?token=abc`));
    await Sentry.flush(1000);
    console.error = realError;

    const payload = sent.join("\n");
    expect(payload).toContain("Failed to load https://critiqs.app/t/:key");
    expect(payload).toContain("/r/:key");
    expect(payload).toContain('"id":"user_1"');
    for (const secret of [REVIEW_KEY, THREAD_KEY, "sign-in-123", "sso-state", "/pricing", "token=abc", "My private comment text", "sam@example.com", "Sam Lee", "203.0.113.9"]) {
      expect(payload).not.toContain(secret);
    }
  });
});

describe("scrubbing addresses", () => {
  test("page keys become :key, and queries and hashes are dropped", () => {
    expect(scrubUrl(`https://critiqs.app/r/${REVIEW_KEY}?code=1#/checkout`)).toBe("https://critiqs.app/r/:key");
    expect(scrubUrl(`/t/${THREAD_KEY}/`)).toBe("/t/:key/");
    expect(scrubUrl(`https://critiqs.app/t#${THREAD_KEY}`)).toBe("https://critiqs.app/t/:key");
    expect(scrubUrl("https://critiqs.app/projects?code=sso-code&state=sso-state")).toBe("https://critiqs.app/projects");
    expect(scrubUrl("https://critiqs.app/setup/p1")).toBe("https://critiqs.app/setup/p1");
  });

  test("addresses inside text are scrubbed and the rest is kept", () => {
    expect(scrubText(`TypeError at https://critiqs.app/r/${REVIEW_KEY}?x=1 while opening /t/${THREAD_KEY}`)).toBe("TypeError at https://critiqs.app/r/:key while opening /t/:key");
  });

  test("console and click breadcrumbs are dropped; navigation keeps scrubbed addresses", () => {
    expect(scrubBreadcrumb({ category: "console", message: "hello" })).toBeNull();
    expect(scrubBreadcrumb({ category: "ui.input", message: "typed" })).toBeNull();
    expect(scrubBreadcrumb({ category: "navigation", data: { from: `/r/${REVIEW_KEY}#/a`, to: "/projects?code=1" } })).toEqual({ category: "navigation", data: { from: "/r/:key", to: "/projects" } });
  });
});

import { afterEach, describe, expect, test } from "bun:test";
import * as Sentry from "@sentry/react";
import { errorReportingOptions, scrubBreadcrumb, scrubText, scrubUrl, startErrorReporting } from "../src/errors.ts";

// Error reporting on the website: off without a DSN, and what it sends
// carries no page keys, tokens in addresses, or what people typed or read.

const DSN = "https://public@o1.ingest.us.sentry.io/2";
const REVIEW_KEY = "abcdefghijklmnopqrstuvwxyz";
const THREAD_KEY = "thr3adK3y_secret";
const PREVIEW_ORIGIN = "https://critiqs-pr-156.vercel.app";
const QA_REPRO = "Failed to fetch https://staging.customer.com/dashboard?token=123";

function setLocationUrl(url: string) {
  (window as unknown as { happyDOM?: { setURL(next: string): void } }).happyDOM?.setURL(url);
}

afterEach(async () => {
  await Sentry.close();
  setLocationUrl("about:blank");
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
    Sentry.addBreadcrumb({ category: "navigation", data: { from: "/projects/project_secret_id", to: "/setup/send_secret_id" } });
    Sentry.addBreadcrumb({ category: "http", message: QA_REPRO, data: { url: "https://staging.customer.com/dashboard?token=123" } });
    Sentry.captureException(new Error(`Failed to load https://critiqs.app/t/${THREAD_KEY}?token=abc`));
    Sentry.captureException(new Error(QA_REPRO));
    Sentry.captureMessage(QA_REPRO);
    Sentry.captureException({ key: REVIEW_KEY, note: "My private comment text" });
    await Sentry.flush(1000);
    console.error = realError;

    const payload = sent.join("\n");
    expect(payload).toContain("Failed to load https://critiqs.app/t/:key");
    expect(payload).toContain("Failed to fetch [address]");
    expect(payload).toContain('"[address]"');
    expect(payload).toContain("/r/:key");
    expect(payload).toContain('"id":"user_1"');
    // The event includes no IP address (`infer_ip: "never"`), and nothing reports page loads, console output or clicks.
    expect(payload).toContain('"infer_ip":"never"');
    const integrations = (JSON.parse(sent[0]!)[1][0][1] as { sdk: { integrations: string[] } }).sdk.integrations;
    expect(integrations).toContain("GlobalHandlers");
    for (const name of ["BrowserSession", "Console", "CultureContext", "Replay", "Feedback", "BrowserTracing"]) expect(integrations).not.toContain(name);
    for (const secret of [
      REVIEW_KEY,
      THREAD_KEY,
      "sign-in-123",
      "sso-state",
      "project_secret_id",
      "send_secret_id",
      "/pricing",
      "token=abc",
      "My private comment text",
      "sam@example.com",
      "Sam Lee",
      "203.0.113.9",
      '"timezone"',
      "backend.example",
      "/capture",
      "staging.customer.com",
      "/dashboard",
      "token=123",
    ]) {
      expect(payload).not.toContain(secret);
    }
  });

  test("a preview deployment keeps its own origin scrubbed while replacing third-party addresses", async () => {
    const sent: string[] = [];
    setLocationUrl(`${PREVIEW_ORIGIN}/r/${REVIEW_KEY}?code=sign-in-123#/pricing`);
    reportInto(sent);
    Sentry.addBreadcrumb({
      category: "navigation",
      data: {
        from: `${PREVIEW_ORIGIN}/projects/proj_secret_1?tab=open`,
        to: "https://other-preview.vercel.app/projects/other_secret",
      },
    });
    Sentry.captureException(new Error(`Failed to fetch ${PREVIEW_ORIGIN}/setup/send_99?code=abc and https://staging.customer.com/dashboard?token=123`));
    await Sentry.flush(1000);

    const payload = sent.join("\n");
    expect(payload).toContain(`${PREVIEW_ORIGIN}/r/:key`);
    expect(payload).toContain(`${PREVIEW_ORIGIN}/projects/:id`);
    expect(payload).toContain(`Failed to fetch ${PREVIEW_ORIGIN}/setup/:id and [address]`);
    for (const secret of [REVIEW_KEY, "proj_secret_1", "send_99", "sign-in-123", "/pricing", "tab=open", "other-preview.vercel.app", "other_secret", "staging.customer.com", "/dashboard", "token=123"]) {
      expect(payload).not.toContain(secret);
    }
  });
});

describe("scrubbing addresses", () => {
  test("critiqs.app, own-origin, and relative addresses keep their path with keys, IDs, query and fragment removed", () => {
    expect(scrubUrl(`https://critiqs.app/r/${REVIEW_KEY}?code=1#/checkout`)).toBe("https://critiqs.app/r/:key");
    expect(scrubUrl(`https://www.critiqs.app/r/${REVIEW_KEY}?code=1`)).toBe("https://www.critiqs.app/r/:key");
    expect(scrubUrl(`/t/${THREAD_KEY}/`)).toBe("/t/:key/");
    expect(scrubUrl(`https://critiqs.app/t#${THREAD_KEY}`)).toBe("https://critiqs.app/t/:key");
    expect(scrubUrl("https://critiqs.app/projects?code=sso-code&state=sso-state")).toBe("https://critiqs.app/projects");
    expect(scrubUrl("https://critiqs.app/setup/send_123")).toBe("https://critiqs.app/setup/:id");
    expect(scrubUrl("https://user:secret@critiqs.app/projects/p1?token=1")).toBe("https://critiqs.app/projects/:id");
    expect(scrubUrl("/projects/p1/mockups/m2?x=1")).toBe("/projects/:id/mockups/:id");
    expect(scrubUrl("/sites/p1")).toBe("/sites/:id");
    expect(scrubUrl("/review-links/p1/")).toBe("/review-links/:id/");
    expect(scrubUrl("https://critiqs.app/projects")).toBe("https://critiqs.app/projects");
    expect(scrubUrl(`${PREVIEW_ORIGIN}/r/${REVIEW_KEY}?x=1#frag`, PREVIEW_ORIGIN)).toBe(`${PREVIEW_ORIGIN}/r/:key`);
    expect(scrubUrl(`${PREVIEW_ORIGIN}/projects/p1/mockups/m2?x=1`, PREVIEW_ORIGIN)).toBe(`${PREVIEW_ORIGIN}/projects/:id/mockups/:id`);
  });

  test("third-party addresses are replaced with [address] with no host or path left behind", () => {
    expect(scrubUrl("https://staging.customer.com/dashboard?token=123")).toBe("[address]");
    expect(scrubUrl("https://staging.customer.com/projects/secret-id?code=1")).toBe("[address]");
    expect(scrubUrl("https://staging.customer.com/r/secret-key")).toBe("[address]");
    expect(scrubUrl("HTTPS://STAGING.CUSTOMER.COM/dashboard?token=123")).toBe("[address]");
    expect(scrubUrl("wss://staging.customer.com/socket?token=123")).toBe("[address]");
    expect(scrubUrl("blob:https://staging.customer.com/550e8400-e29b-41d4-a716-446655440000")).toBe("[address]");
    expect(scrubUrl("//staging.customer.com/dashboard?token=123")).toBe("[address]");
    expect(scrubUrl("https://evilcritiqs.app/projects/p1")).toBe("[address]");
    expect(scrubUrl("https://critiqs.app.evil.com/projects/p1")).toBe("[address]");
    expect(scrubUrl("https://[invalid/secret")).toBe("[address]");
    expect(scrubUrl(`${PREVIEW_ORIGIN}/projects/p1`, "https://critiqs.app")).toBe("[address]");
  });

  test("addresses inside text keep scrubbed own addresses and replace third-party addresses with [address]", () => {
    expect(scrubText(QA_REPRO)).toBe("Failed to fetch [address]");
    expect(scrubText("Failed to fetch https://staging.customer.com/projects/secret?token=123")).toBe("Failed to fetch [address]");
    expect(scrubText("WebSocket wss://staging.customer.com/ws?token=123 closed")).toBe("WebSocket [address] closed");
    expect(scrubText(`TypeError at https://critiqs.app/r/${REVIEW_KEY}?x=1 while opening /t/${THREAD_KEY}`)).toBe("TypeError at https://critiqs.app/r/:key while opening /t/:key");
    expect(scrubText(`Preview ${PREVIEW_ORIGIN}/setup/send_1?code=1 called https://staging.customer.com/api`, PREVIEW_ORIGIN)).toBe(`Preview ${PREVIEW_ORIGIN}/setup/:id called [address]`);
    expect(scrubText("GET /projects?code=SSO-CODE&state=SSO-STATE failed")).toBe("GET /projects failed");
    expect(scrubText(`url:/r/${REVIEW_KEY}?code=C1`)).toBe("url:/r/:key");
    expect(scrubText("at app:///assets/index.js:1:2")).toBe("at app:///assets/index.js:1:2");
  });

  test("console and click breadcrumbs are dropped; remaining breadcrumbs scrub own paths and replace third-party addresses", () => {
    expect(scrubBreadcrumb({ category: "console", message: "hello" })).toBeNull();
    expect(scrubBreadcrumb({ category: "ui.input", message: "typed" })).toBeNull();
    expect(scrubBreadcrumb({ category: "navigation", data: { from: `/r/${REVIEW_KEY}#/a`, to: "/projects?code=1" } })).toEqual({ category: "navigation", data: { from: "/r/:key", to: "/projects" } });
    expect(
      scrubBreadcrumb({
        category: "fetch",
        message: QA_REPRO,
        data: {
          url: "https://staging.customer.com/dashboard?token=123",
          from: "https://staging.customer.com/login?next=/dashboard",
          to: `https://critiqs.app/r/${REVIEW_KEY}?code=1#frag`,
        },
      }),
    ).toEqual({
      category: "fetch",
      message: "Failed to fetch [address]",
      data: {
        url: "[address]",
        from: "[address]",
        to: "https://critiqs.app/r/:key",
      },
    });
  });
});

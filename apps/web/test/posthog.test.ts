import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { CaptureResult } from "posthog-js";

// posthog-js caches globalThis.fetch when first imported, so install a local
// stub before loading posthog-js so tests never make real network requests.
const originalFetch = globalThis.fetch;
globalThis.fetch = (async () =>
  new Response(JSON.stringify({ autocapture_opt_out: false }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })) as unknown as typeof fetch;

const { default: posthog } = await import("posthog-js");
const { DEFAULT_POSTHOG_HOST, productAnalyticsOptions, scrubPostHogEvent, startProductAnalytics } = await import("../src/posthog.ts");

// Product analytics on the website: off without VITE_POSTHOG_KEY, no cookies
// or browser storage, no session recording or input values, and before_send
// scrubs Critiqs keys/IDs, outside addresses, emails, and tokens before any
// event leaves the browser.

const FAKE_KEY = "phc_test_key_00000000000000000000000000";
const REVIEW_KEY = "abcdefghijklmnopqrstuvwxyz";
const THREAD_KEY = "thr3adK3y_secret123456";
const PREVIEW_ORIGIN = "https://critiqs-pr-160.vercel.app";
const FAKE_JWT = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyXzEyMyJ9.dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const FAKE_HEX_TOKEN = "9f8e7d6c5b4a32109f8e7d6c5b4a3210";

function setLocationUrl(url: string) {
  (window as unknown as { happyDOM?: { setURL(next: string): void } }).happyDOM?.setURL(url);
}

function makeEvent(properties: Record<string, unknown>, overrides: Partial<CaptureResult> = {}): CaptureResult {
  return {
    uuid: "01a24ebb-93f7-7bb3-a139-eab80cc8eeba",
    event: "$pageview",
    properties: {
      token: FAKE_KEY,
      distinct_id: "01a24ebb-93e7-7995-b670-11bc64161769",
      $device_id: "01a24ebb-93e7-7995-b670-11bc64161769",
      $session_id: "01a24ebb-941d-7ecd-a6e8-f63f358dbbcd",
      $window_id: "01a24ebb-941d-7ecd-a6e8-f6409f96c98f",
      $pageview_id: "01a24ebb-93f7-7bb3-a139-eab80cc8eeba",
      $insert_id: "4sozghk9uo3yjzra",
      $lib_rate_limit_remaining_tokens: 99,
      ...properties,
    },
    ...overrides,
  };
}

afterEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
  sessionStorage.clear();
  setLocationUrl("about:blank");
  Object.defineProperty(document, "referrer", { value: "", configurable: true });
});

afterAll(() => {
  globalThis.fetch = originalFetch;
});

describe("product analytics initialization", () => {
  test("without VITE_POSTHOG_KEY nothing starts", () => {
    expect(productAnalyticsOptions({})).toBeNull();
    expect(productAnalyticsOptions({ VITE_POSTHOG_KEY: "   " })).toBeNull();
    expect(startProductAnalytics({})).toBe(false);
    expect(startProductAnalytics({ VITE_POSTHOG_KEY: "  " })).toBe(false);
    expect(posthog.__loaded).toBeFalsy();
  });

  test("defaults api_host to US Cloud and allows overriding VITE_POSTHOG_HOST", () => {
    const defaultInit = productAnalyticsOptions({ VITE_POSTHOG_KEY: FAKE_KEY })!;
    expect(defaultInit.key).toBe(FAKE_KEY);
    expect(defaultInit.config.api_host).toBe(DEFAULT_POSTHOG_HOST);
    expect(defaultInit.config.persistence).toBe("memory");
    expect(defaultInit.config.disable_session_recording).toBe(true);
    expect(defaultInit.config.mask_all_text).toBe(true);
    expect(defaultInit.config.person_profiles).toBe("identified_only");

    const customInit = productAnalyticsOptions({
      VITE_POSTHOG_KEY: FAKE_KEY,
      VITE_POSTHOG_HOST: "https://analytics.example.com",
    })!;
    expect(customInit.config.api_host).toBe("https://analytics.example.com");
  });

  test("real posthog-js captures scrubbed pageviews and button clicks without cookies, storage, element text, or input values", async () => {
    setLocationUrl(`https://critiqs.app/r/${REVIEW_KEY}?code=sign-in-123&email=sam@example.com#/checkout`);
    Object.defineProperty(document, "referrer", {
      value: "https://staging.customer.com/dashboard?token=secret-123",
      configurable: true,
    });

    const init = productAnalyticsOptions({ VITE_POSTHOG_KEY: FAKE_KEY })!;
    const sent: CaptureResult[] = [];
    const baseBeforeSend = init.config.before_send as (event: CaptureResult) => CaptureResult | null;

    posthog.init(init.key, {
      ...init.config,
      opt_out_useragent_filter: true,
      before_send: (event) => {
        const scrubbed = baseBeforeSend(event);
        if (scrubbed !== null) sent.push(structuredClone(scrubbed));
        return null;
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 40));

    const host = document.createElement("div");
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: "open" });

    // Clicking a button whose text holds a customer hostname or display name
    // counts the click without sending any element text.
    const siteButton = document.createElement("button");
    siteButton.textContent = "Open staging.acme-internal.com in a new tab";
    shadow.appendChild(siteButton);
    siteButton.click();

    const accountButton = document.createElement("button");
    accountButton.className = "account-button";
    accountButton.textContent = "JD Jane Q Doe";
    shadow.appendChild(accountButton);
    accountButton.click();

    const input = document.createElement("input");
    input.type = "text";
    input.value = "MySecretTypedInput99";
    shadow.appendChild(input);
    input.click();
    input.dispatchEvent(new Event("change", { bubbles: true, composed: true }));

    await new Promise((resolve) => setTimeout(resolve, 40));

    expect(sent.map((e) => e.event)).toContain("$pageview");
    expect(sent.map((e) => e.event)).toContain("$autocapture");

    const autocapture = sent.find((e) => e.event === "$autocapture")!;
    expect(autocapture.properties.$el_text).toBeUndefined();

    const pageview = sent.find((e) => e.event === "$pageview")!;
    expect(pageview.properties.$current_url).toBe("https://critiqs.app/r/:key");
    expect(pageview.properties.$pathname).toBe("/r/:key");
    expect(pageview.properties.$session_entry_url).toBe("https://critiqs.app/r/:key");
    expect(pageview.properties.$session_entry_pathname).toBe("/r/:key");
    expect(pageview.properties.$referrer).toBe("[address]");
    expect(pageview.properties.$referring_domain).toBe("[address]");
    expect(pageview.properties.$session_entry_referrer).toBe("[address]");
    expect(pageview.properties.$session_entry_referring_domain).toBe("[address]");
    expect(pageview.properties.$is_identified).toBe(false);
    expect(pageview.properties.$process_person_profile).toBe(false);
    expect(pageview.properties.$recording_status).toBe("disabled");
    expect(pageview.properties.$ip).toBeUndefined();
    expect(pageview.properties.token).toBe(FAKE_KEY);

    // No cookies or web storage written.
    expect(document.cookie).toBe("");
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);

    const payload = JSON.stringify(sent);
    for (const secret of [
      REVIEW_KEY,
      "sign-in-123",
      "sam@example.com",
      "/checkout",
      "staging.customer.com",
      "/dashboard",
      "secret-123",
      "staging.acme-internal.com",
      "Jane Q Doe",
      "MySecretTypedInput99",
    ]) {
      expect(payload).not.toContain(secret);
    }
  });
});

describe("before_send redaction", () => {
  test("scrubs Critiqs paths (/r/, /t/, /t#, /setup/, /projects/, /mockups/, /sites/, /review-links/) and drops query and fragment", () => {
    const cases: Array<[string, string, string, string]> = [
      [`https://critiqs.app/r/${REVIEW_KEY}?code=1#/checkout`, "https://critiqs.app/r/:key", `/r/${REVIEW_KEY}`, "/r/:key"],
      [`https://critiqs.app/t/${THREAD_KEY}?x=1`, "https://critiqs.app/t/:key", `/t/${THREAD_KEY}/`, "/t/:key/"],
      [`https://critiqs.app/t#${THREAD_KEY}`, "https://critiqs.app/t/:key", "/t", "/t"],
      ["https://critiqs.app/setup/send_123?email=sam@example.com", "https://critiqs.app/setup/:id", "/setup/send_123", "/setup/:id"],
      ["https://critiqs.app/projects/proj_123?tab=open", "https://critiqs.app/projects/:id", "/projects/proj_123", "/projects/:id"],
      [
        "https://critiqs.app/projects/proj_123/mockups/m_456?v=2#top",
        "https://critiqs.app/projects/:id/mockups/:id",
        "/projects/proj_123/mockups/m_456",
        "/projects/:id/mockups/:id",
      ],
      ["https://critiqs.app/sites/proj_123", "https://critiqs.app/sites/:id", "/sites/proj_123", "/sites/:id"],
      ["https://critiqs.app/review-links/proj_123?x=1", "https://critiqs.app/review-links/:id", "/review-links/proj_123", "/review-links/:id"],
      ["https://critiqs.app/allow-critiqs?project=p1&origin=https%3A%2F%2Fstaging.acme.dev", "https://critiqs.app/allow-critiqs", "/allow-critiqs", "/allow-critiqs"],
    ];

    for (const [url, expectedUrl, pathname, expectedPath] of cases) {
      const result = scrubPostHogEvent(
        makeEvent({
          $current_url: url,
          $pathname: pathname,
          $host: "critiqs.app",
          $referrer: "$direct",
          $initial_referrer: "$direct",
          $referring_domain: "$direct",
          $initial_referring_domain: "$direct",
        }),
        { projectKey: FAKE_KEY },
      );
      expect(result).not.toBeNull();
      expect(result!.properties.$current_url).toBe(expectedUrl);
      expect(result!.properties.$pathname).toBe(expectedPath);
      expect(result!.properties.$host).toBe("critiqs.app");
      expect(result!.properties.$referrer).toBe("$direct");
      expect(result!.properties.$initial_referrer).toBe("$direct");
    }
  });

  test("keeps own preview origin scrubbed while replacing outside addresses and domains with [address]", () => {
    const result = scrubPostHogEvent(
      makeEvent({
        $current_url: `${PREVIEW_ORIGIN}/projects/proj_secret?code=abc`,
        $pathname: "/projects/proj_secret",
        $host: "critiqs-pr-160.vercel.app",
        $referrer: "https://staging.customer.com/dashboard?token=123",
        $initial_referrer: "https://other-preview.vercel.app/projects/other_secret",
        $referring_domain: "staging.customer.com",
        $initial_referring_domain: "other-preview.vercel.app",
        $session_entry_referrer: "https://evilcritiqs.app/login?next=/app",
        $session_entry_referring_domain: "evilcritiqs.app",
        custom_link: "wss://staging.customer.com/socket?token=123",
        protocol_relative: "see //staging.customer.com/secret?x=1",
        bare_outside_url: "staging.customer.com/dashboard?token=123",
        bare_in_note: "open staging.customer.com/secret?x=1 now",
        bare_host_only: "Open staging.acme-internal.com in a new tab",
        bare_host_port: "Open acme-corp.com:8080",
        bare_host_period: "Visit acme.com.",
        local_host_port: "Open localhost:5173",
        lan_address_note: "Open 192.168.1.20:3000",
        own_host_text: "Back to critiqs.app",
        filename_text: "Loaded index.js cleanly",
      }),
      { ownOrigin: PREVIEW_ORIGIN, projectKey: FAKE_KEY },
    );

    expect(result).not.toBeNull();
    expect(result!.properties.$current_url).toBe(`${PREVIEW_ORIGIN}/projects/:id`);
    expect(result!.properties.$pathname).toBe("/projects/:id");
    expect(result!.properties.$host).toBe("critiqs-pr-160.vercel.app");
    expect(result!.properties.$referrer).toBe("[address]");

    // Local http:// origin keeps its own $host when ownOrigin is derived from location.
    setLocationUrl("http://127.0.0.1:5173/start");
    const localResult = scrubPostHogEvent(
      makeEvent({
        $current_url: "http://127.0.0.1:5173/start",
        $pathname: "/start",
        $host: "127.0.0.1:5173",
        $session_entry_host: "127.0.0.1:5173",
        $referring_domain: "staging.customer.com",
      }),
      { projectKey: FAKE_KEY },
    );
    expect(localResult!.properties.$host).toBe("127.0.0.1:5173");
    expect(localResult!.properties.$session_entry_host).toBe("127.0.0.1:5173");
    expect(localResult!.properties.$referring_domain).toBe("[address]");
    expect(result!.properties.$initial_referrer).toBe("[address]");
    expect(result!.properties.$referring_domain).toBe("[address]");
    expect(result!.properties.$initial_referring_domain).toBe("[address]");
    expect(result!.properties.$session_entry_referrer).toBe("[address]");
    expect(result!.properties.$session_entry_referring_domain).toBe("[address]");
    expect(result!.properties.custom_link).toBe("[address]");
    expect(result!.properties.protocol_relative).toBe("see [address]");
    expect(result!.properties.bare_outside_url).toBe("[address]");
    expect(result!.properties.bare_in_note).toBe("open [address] now");
    expect(result!.properties.bare_host_only).toBe("Open [address] in a new tab");
    expect(result!.properties.bare_host_port).toBe("Open [address]");
    expect(result!.properties.bare_host_period).toBe("Visit [address].");
    expect(result!.properties.local_host_port).toBe("Open [address]");
    expect(result!.properties.lan_address_note).toBe("Open [address]");
    expect(result!.properties.own_host_text).toBe("Back to critiqs.app");
    expect(result!.properties.filename_text).toBe("Loaded index.js cleanly");

    const serialized = JSON.stringify(result);
    for (const leak of ["proj_secret", "other_secret", "staging.customer.com", "other-preview.vercel.app", "evilcritiqs.app", "staging.acme-internal.com", "acme-corp.com", "acme.com", "localhost:5173", "192.168.1.20", "token=123"]) {
      expect(serialized).not.toContain(leak);
    }
  });

  test("scrubs own-origin referrers without leaking keys or query strings", () => {
    const result = scrubPostHogEvent(
      makeEvent({
        $current_url: "https://critiqs.app/projects",
        $pathname: "/projects",
        $referrer: `https://critiqs.app/r/${REVIEW_KEY}?code=sso-123#frag`,
        $initial_referrer: `https://www.critiqs.app/setup/send_99?token=abc`,
        $referring_domain: "critiqs.app",
        $initial_referring_domain: "www.critiqs.app",
      }),
      { projectKey: FAKE_KEY },
    );

    expect(result).not.toBeNull();
    expect(result!.properties.$referrer).toBe("https://critiqs.app/r/:key");
    expect(result!.properties.$initial_referrer).toBe("https://www.critiqs.app/setup/:id");
    expect(result!.properties.$referring_domain).toBe("critiqs.app");
    expect(result!.properties.$initial_referring_domain).toBe("www.critiqs.app");
  });

  test("drops email-bearing properties and drops the event when core identity or path carries an email", () => {
    const withEmailProps = scrubPostHogEvent(
      makeEvent(
        {
          $current_url: "https://critiqs.app/start",
          $pathname: "/start",
          email: "sam@example.com",
          note: "Invited sam@example.com to org",
          encoded_note: "sam%40example.com",
          mailto_link: "mailto:sam@example.com",
          $el_text: "Sign out (sam@example.com)",
          $elements_chain: 'button:nth-child="1"text="sam@example.com"',
          $elements: [{ tag_name: "a", attr__href: "mailto:sam@example.com", $el_text: "sam@example.com" }],
          safe_label: "Get started",
        },
        {
          $set: { email: "sam@example.com", role: "designer" },
          $set_once: { $initial_referrer: "https://staging.customer.com/app", contact: "sam@example.com" },
        },
      ),
      { projectKey: FAKE_KEY },
    );

    expect(withEmailProps).not.toBeNull();
    expect(withEmailProps!.properties.email).toBeUndefined();
    expect(withEmailProps!.properties.note).toBeUndefined();
    expect(withEmailProps!.properties.encoded_note).toBeUndefined();
    expect(withEmailProps!.properties.mailto_link).toBeUndefined();
    expect(withEmailProps!.properties.$el_text).toBeUndefined();
    expect(withEmailProps!.properties.$elements_chain).toBeUndefined();
    expect(withEmailProps!.properties.safe_label).toBe("Get started");
    expect(withEmailProps!.$set).toEqual({ role: "designer" });
    expect(withEmailProps!.$set_once).toEqual({ $initial_referrer: "[address]" });
    expect(JSON.stringify(withEmailProps)).not.toContain("sam@example.com");
    expect(JSON.stringify(withEmailProps)).not.toContain("sam%40example.com");

    // Events with an email in distinct_id, event name, or unscrubbable path are dropped completely.
    expect(scrubPostHogEvent(makeEvent({ distinct_id: "sam@example.com", $current_url: "https://critiqs.app/start" }), { projectKey: FAKE_KEY })).toBeNull();
    expect(scrubPostHogEvent(makeEvent({ $current_url: "https://critiqs.app/users/sam@example.com" }), { projectKey: FAKE_KEY })).toBeNull();
    expect(scrubPostHogEvent(makeEvent({ $current_url: "https://critiqs.app/users/sam%40example.com" }), { projectKey: FAKE_KEY })).toBeNull();
    expect(scrubPostHogEvent(makeEvent({ $pathname: "/users/sam@example.com" }), { projectKey: FAKE_KEY })).toBeNull();
    expect(scrubPostHogEvent(makeEvent({ $current_url: "https://critiqs.app/start" }, { event: "signed_in:sam@example.com" }), { projectKey: FAKE_KEY })).toBeNull();
  });

  test("drops token-bearing properties and strips input values and IP properties", () => {
    const result = scrubPostHogEvent(
      makeEvent({
        $current_url: "https://critiqs.app/projects",
        $pathname: "/projects",
        $ip: "203.0.113.9",
        $input_value: "typed comment draft",
        jwt_prop: FAKE_JWT,
        bearer_prop: "Bearer secret_bearer_token_12345",
        api_key_prop: "sk_live_1234567890abcdef",
        other_phc: "phc_other_secret_key_12345",
        inline_secret: "failed with access_token=tok_99999",
        hex_prop: FAKE_HEX_TOKEN,
        review_key_prop: REVIEW_KEY,
        thread_key_prop: THREAD_KEY,
        csrf_token: "short-token",
        $elements: [
          {
            tag_name: "a",
            attr__href: "https://staging.customer.com/dashboard?token=123",
            attr__value: "typed-input-value",
            value: "typed-input-value-2",
            attr__placeholder: "Enter email",
            attr__alt: "Secret Project's thumbnail",
            $el_text: "Open on https://staging.customer.com/dashboard",
          },
        ],
        $elements_chain: 'input:attr__value="typed-input-value";body:nth-child="1"',
        keep_count: 3,
      }),
      { projectKey: FAKE_KEY },
    );

    expect(result).not.toBeNull();
    expect(result!.properties.token).toBe(FAKE_KEY);
    expect(result!.properties.keep_count).toBe(3);
    expect(result!.properties.$lib_rate_limit_remaining_tokens).toBe(99);
    expect(result!.properties.$ip).toBeUndefined();
    expect(result!.properties.$input_value).toBeUndefined();
    expect(result!.properties.jwt_prop).toBeUndefined();
    expect(result!.properties.bearer_prop).toBeUndefined();
    expect(result!.properties.api_key_prop).toBeUndefined();
    expect(result!.properties.other_phc).toBeUndefined();
    expect(result!.properties.inline_secret).toBeUndefined();
    expect(result!.properties.hex_prop).toBeUndefined();
    expect(result!.properties.review_key_prop).toBeUndefined();
    expect(result!.properties.thread_key_prop).toBeUndefined();
    expect(result!.properties.csrf_token).toBeUndefined();
    expect(result!.properties.$elements_chain).toBeUndefined();
    expect(result!.properties.$elements).toEqual([
      {
        tag_name: "a",
        attr__href: "[address]",
        $el_text: "Open on [address]",
      },
    ]);

    const serialized = JSON.stringify(result);
    for (const secret of [
      "203.0.113.9",
      "typed comment draft",
      FAKE_JWT,
      "secret_bearer_token_12345",
      "sk_live_1234567890abcdef",
      "phc_other_secret_key_12345",
      "tok_99999",
      FAKE_HEX_TOKEN,
      REVIEW_KEY,
      THREAD_KEY,
      "short-token",
      "typed-input-value",
      "Enter email",
      "Secret Project's thumbnail",
      "staging.customer.com",
    ]) {
      expect(serialized).not.toContain(secret);
    }

    // Events with tokens in event name, distinct_id, or unscrubbable path are dropped completely.
    expect(scrubPostHogEvent(makeEvent({ $current_url: `https://critiqs.app/invite/${FAKE_HEX_TOKEN}` }), { projectKey: FAKE_KEY })).toBeNull();
    expect(scrubPostHogEvent(makeEvent({ $pathname: `/invite/${FAKE_JWT}` }), { projectKey: FAKE_KEY })).toBeNull();
    expect(scrubPostHogEvent(makeEvent({ distinct_id: `Bearer ${FAKE_HEX_TOKEN}` }), { projectKey: FAKE_KEY })).toBeNull();
    expect(scrubPostHogEvent(makeEvent({ $current_url: "https://critiqs.app/start" }, { event: FAKE_JWT }), { projectKey: FAKE_KEY })).toBeNull();
  });

  test("scrubs outside URLs (including non-HTTP schemes) inside $elements_chain and drops chains carrying tokens", () => {
    const result = scrubPostHogEvent(
      makeEvent(
        {
          $current_url: "https://critiqs.app/projects/proj_123",
          $pathname: "/projects/proj_123",
          $elements_chain:
            'a:attr__href="https://staging.customer.com/dashboard?token=123"nth-child="1"text="Open";div:nth-child="2"',
        },
        { event: "$autocapture" },
      ),
      { projectKey: FAKE_KEY },
    );

    expect(result).not.toBeNull();
    expect(result!.properties.$elements_chain).toBe('a:attr__href="[address]"nth-child="1"text="Open";div:nth-child="2"');

    const ftpResult = scrubPostHogEvent(
      makeEvent(
        {
          $current_url: "https://critiqs.app/projects/proj_123",
          $pathname: "/projects/proj_123",
          $elements_chain: 'a.btn.primary:attr__href="ftp://acme.com/file"nth-child="1"',
        },
        { event: "$autocapture" },
      ),
      { projectKey: FAKE_KEY },
    );
    expect(ftpResult!.properties.$elements_chain).toBe('a.btn.primary:attr__href="[address]"nth-child="1"');

    const keyChainResult = scrubPostHogEvent(
      makeEvent(
        {
          $current_url: "https://critiqs.app/projects/proj_123",
          $pathname: "/projects/proj_123",
          $elements_chain: `button:attr__data-key="${REVIEW_KEY}"nth-child="1"`,
        },
        { event: "$autocapture" },
      ),
      { projectKey: FAKE_KEY },
    );
    expect(keyChainResult!.properties.$elements_chain).toBeUndefined();

    const escapedQuoteChain = scrubPostHogEvent(
      makeEvent(
        {
          $current_url: "https://critiqs.app/projects/proj_123",
          $pathname: "/projects/proj_123",
          $elements_chain: 'div:attr__data-x="foo \\"staging.acme.com\\" bar"nth-child="1"',
        },
        { event: "$autocapture" },
      ),
      { projectKey: FAKE_KEY },
    );
    expect(escapedQuoteChain!.properties.$elements_chain).toBe('div:attr__data-x="foo \\"[address]\\" bar"nth-child="1"');
  });
});

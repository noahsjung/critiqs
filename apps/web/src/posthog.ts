import type { CaptureResult, PostHogConfig } from "posthog-js";
import { scrubText, scrubUrl } from "./errors.ts";

/** Default US Cloud PostHog ingest host when only `VITE_POSTHOG_KEY` is set. */
export const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com";

/** The build's settings for product analytics, from `import.meta.env`. */
export type ProductAnalyticsEnv = {
  VITE_POSTHOG_KEY?: string;
  VITE_POSTHOG_HOST?: string;
};

export type ProductAnalyticsInit = {
  key: string;
  config: Partial<PostHogConfig>;
};

export type ScrubPostHogOptions = {
  ownOrigin?: string;
  /** The configured PostHog project key, allowed only on top-level `properties.token`. */
  projectKey?: string;
};

const ADDRESS_PLACEHOLDER = "[address]";

const URL_PROPERTIES = new Set([
  "$current_url",
  "$referrer",
  "$initial_referrer",
  "$initial_current_url",
  "$prev_pageview_url",
  "url",
  "href",
  "src",
  "attr__href",
  "attr__src",
  "attr__action",
  "attr__formaction",
]);

const PATH_PROPERTIES = new Set([
  "$pathname",
  "$initial_pathname",
  "$prev_pageview_pathname",
  "pathname",
  "path",
]);

const DOMAIN_PROPERTIES = new Set([
  "$referring_domain",
  "$initial_referring_domain",
  "$host",
  "$initial_host",
]);

/** Only `$initial_*` URL, path, and domain properties survive (each is scrubbed above); all other `$initial_*` and all `$session_entry_*` properties are dropped. */
const ALLOWED_INITIAL_PROPERTIES = new Set([
  "$initial_current_url",
  "$initial_pathname",
  "$initial_referrer",
  "$initial_referring_domain",
  "$initial_host",
]);

const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"] as const;

const CLICK_ID_KEYS = [
  "gclid",
  "gad_source",
  "gclsrc",
  "dclid",
  "gbraid",
  "wbraid",
  "fbclid",
  "msclkid",
  "twclid",
  "li_fat_id",
  "mc_cid",
  "mc_eid",
  "igshid",
  "ttclid",
  "rdt_cid",
  "epik",
  "qclid",
  "sccid",
  "sscid",
  "oppref",
  "bfcid",
  "irclid",
  "_kx",
] as const;

const SEARCH_REFERRER_KEYS = ["search_engine", "ph_keyword"] as const;

const DROPPED_TRACKING_KEYS = new Set<string>([...CLICK_ID_KEYS, ...SEARCH_REFERRER_KEYS]);

const PROPERTY_DENYLIST: string[] = [
  "$ip",
  "$input_value",
  "$search_engine",
  "ph_keyword",
  "$session_entry_search_engine",
  "$session_entry_ph_keyword",
  "$initial_search_engine",
  "$initial_ph_keyword",
  "$session_entry_url",
  "$session_entry_pathname",
  "$session_entry_referrer",
  "$session_entry_referring_domain",
  "$session_entry_host",
  ...UTM_KEYS,
  ...UTM_KEYS.map((key) => `$session_entry_${key}`),
  ...UTM_KEYS.map((key) => `$initial_${key}`),
  ...CLICK_ID_KEYS,
  ...CLICK_ID_KEYS.map((key) => `$session_entry_${key}`),
  ...CLICK_ID_KEYS.map((key) => `$initial_${key}`),
];

/** PostHog's own opaque random IDs that should not be flagged as arbitrary secrets. */
const POSTHOG_ID_PROPERTIES = new Set([
  "distinct_id",
  "$anon_distinct_id",
  "$device_id",
  "$session_id",
  "$window_id",
  "$pageview_id",
  "$prev_pageview_id",
  "$insert_id",
]);

/** Keys that carry IP addresses, input values, credentials, or personal contact info. */
const SENSITIVE_KEY =
  /(?:^|[_\-.$])(?:ip|input_value|password|passwd|pwd|secret|email|cookie|cookies|authorization|token|auth_token|access_token|refresh_token|id_token|api_key|apikey|private_key|client_secret|session_token)(?:$|[_\-.])/i;

const ELEMENT_DROPPED_KEYS = new Set(["value", "attr__value", "attr__placeholder", "attr__aria-label", "attr__title", "attr__alt"]);

const URL_KEY_PATTERN = /(?:^|_)(?:url|href|src|referrer|origin|link)$/i;
const PATH_KEY_PATTERN = /(?:^|_)(?:pathname|path)$/i;
const DOMAIN_KEY_PATTERN = /(?:^|_)(?:domain|host)$/i;

const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const SENSITIVE_SCHEME = /^(?:mailto|tel|javascript|data):/i;
const NETWORK_URL = /^(?:(?:blob:)?(?:https?|wss?):\/\/|\/\/[^/])/i;
const OTHER_SCHEME_URL = /\b(?:ftp|ftps|sftp|file|ssh|git):\/\/[^\s"'<>)]+/gi;
const RELATIVE_PATH = /^\/(?!\/)/;
const PROTOCOL_RELATIVE_IN_TEXT = /(?<![\w:/])\/\/[^\s"'<>)]+/g;
const BARE_HOST_URL_IN_TEXT = /(?<![\w@./:-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}(?::\d{2,5})?\/[^\s"'<>)]*/gi;
const BARE_HOST_IN_TEXT = /(?<![\w@.%:/-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,})(?::\d{2,5})?(?![\w/-]|\.[a-z0-9])/gi;
const LOCAL_OR_IP_HOST_IN_TEXT = /(?<![\w@.%:/-])(?:localhost:\d{2,5}|(?:\d{1,3}\.){3}\d{1,3}(?::\d{2,5})?)(?![\w/-]|\.[a-z0-9])/gi;
const NON_HOST_EXTENSIONS = new Set([
  "js",
  "mjs",
  "cjs",
  "ts",
  "tsx",
  "jsx",
  "css",
  "html",
  "htm",
  "json",
  "md",
  "svg",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "ico",
  "map",
  "txt",
  "xml",
  "yml",
  "yaml",
  "toml",
  "lock",
  "pdf",
  "zip",
  "wasm",
]);
const ELEMENTS_CHAIN_VALUE = /\battr__value\s*=/i;
const ELEMENTS_CHAIN_QUOTED = /="((?:[^"\\]|\\.)*)"/g;

const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/;
const AUTH_HEADER_PATTERN = /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/i;
const KEY_PREFIX_PATTERN = /\b(?:phc|phx|phs|sk|pk|rk|ghp|gho|ghu|ghs|ghr|github_pat|glpat|xox[baprs]|re|whsec)_[A-Za-z0-9_-]{8,}/;
const CLOUD_KEY_PATTERN = /\b(?:AIza[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16})\b/;
const INLINE_SECRET_PATTERN =
  /\b(?:token|access_token|refresh_token|id_token|auth_token|api_key|apikey|secret|password|passwd|session_token|threadPage|client_secret)\s*[:=]\s*[^\s&"';,]+/i;
const HEX_TOKEN_PATTERN = /^[a-f0-9]{32,}$/i;
const REVIEW_KEY_PATTERN = /^[a-z2-7]{26}$/;
const OPAQUE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{22,}$/;

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function containsEmail(value: string): boolean {
  const decoded = safeDecode(value);
  return SENSITIVE_SCHEME.test(value.trim()) || EMAIL_PATTERN.test(value) || EMAIL_PATTERN.test(decoded);
}

function containsExplicitSecret(value: string): boolean {
  const decoded = safeDecode(value);
  for (const candidate of value === decoded ? [value] : [value, decoded]) {
    if (
      JWT_PATTERN.test(candidate) ||
      AUTH_HEADER_PATTERN.test(candidate) ||
      KEY_PREFIX_PATTERN.test(candidate) ||
      CLOUD_KEY_PATTERN.test(candidate) ||
      INLINE_SECRET_PATTERN.test(candidate)
    ) {
      return true;
    }
  }
  return false;
}

function isStandaloneOpaqueToken(value: string): boolean {
  const trimmed = value.trim();
  if (HEX_TOKEN_PATTERN.test(trimmed) || REVIEW_KEY_PATTERN.test(trimmed)) return true;
  if (!OPAQUE_TOKEN_PATTERN.test(trimmed)) return false;
  let classes = 0;
  if (/[a-z]/.test(trimmed)) classes++;
  if (/[A-Z]/.test(trimmed)) classes++;
  if (/[0-9]/.test(trimmed)) classes++;
  if (/[_-]/.test(trimmed)) classes++;
  return classes >= 2;
}

function looksLikeToken(value: string): boolean {
  return containsExplicitSecret(value) || isStandaloneOpaqueToken(value);
}

function pathHasUnscrubbedToken(urlOrPath: string): boolean {
  if (urlOrPath === ADDRESS_PLACEHOLDER) return false;
  let pathname = urlOrPath;
  if (NETWORK_URL.test(urlOrPath)) {
    try {
      pathname = new URL(urlOrPath.startsWith("//") ? `https:${urlOrPath}` : urlOrPath).pathname;
    } catch {
      return true;
    }
  }
  for (const rawSegment of pathname.split("/")) {
    const segment = safeDecode(rawSegment);
    if (!segment || segment === ":key" || segment === ":id") continue;
    if (looksLikeToken(segment)) return true;
  }
  return false;
}

function currentOrigin(): string | undefined {
  if (typeof location !== "object" || location === null) return undefined;
  const origin = location.origin;
  return typeof origin === "string" && /^https?:\/\//i.test(origin) ? origin : undefined;
}

function scrubDomain(domain: string, ownOrigin: string | undefined): string {
  const trimmed = domain.trim();
  if (trimmed === "" || trimmed === "$direct") return trimmed;
  if (containsEmail(trimmed) || containsExplicitSecret(trimmed)) return ADDRESS_PLACEHOLDER;
  const effectiveOrigin = ownOrigin ?? currentOrigin();
  let scrubbed = scrubUrl(`https://${trimmed}`, effectiveOrigin);
  if (scrubbed === ADDRESS_PLACEHOLDER && effectiveOrigin?.startsWith("http://")) {
    scrubbed = scrubUrl(`http://${trimmed}`, effectiveOrigin);
  }
  if (scrubbed === ADDRESS_PLACEHOLDER) return ADDRESS_PLACEHOLDER;
  try {
    return new URL(scrubbed).host;
  } catch {
    return ADDRESS_PLACEHOLDER;
  }
}

function scrubUrlValue(value: string, ownOrigin: string | undefined): string | undefined {
  const trimmed = value.trim();
  if (trimmed === "" || trimmed === "$direct") return trimmed;
  if (SENSITIVE_SCHEME.test(trimmed)) return undefined;
  const candidate = NETWORK_URL.test(trimmed) || RELATIVE_PATH.test(trimmed) ? trimmed : `https://${trimmed}`;
  const scrubbed = scrubUrl(candidate, ownOrigin);
  if (containsEmail(scrubbed) || containsExplicitSecret(scrubbed) || pathHasUnscrubbedToken(scrubbed)) return undefined;
  return scrubbed;
}

function scrubPathValue(value: string, ownOrigin: string | undefined): string | undefined {
  const trimmed = value.trim();
  if (trimmed === "") return trimmed;
  if (SENSITIVE_SCHEME.test(trimmed)) return undefined;
  const scrubbed = scrubUrl(trimmed, ownOrigin);
  if (containsEmail(scrubbed) || containsExplicitSecret(scrubbed) || pathHasUnscrubbedToken(scrubbed)) return undefined;
  return scrubbed;
}

function scrubFreeText(value: string, ownOrigin: string | undefined): string | undefined {
  const urlsScrubbed = scrubText(value, ownOrigin)
    .replace(OTHER_SCHEME_URL, ADDRESS_PLACEHOLDER)
    .replace(PROTOCOL_RELATIVE_IN_TEXT, (match) => scrubUrl(match, ownOrigin))
    .replace(BARE_HOST_URL_IN_TEXT, (match) => scrubUrl(`https://${match}`, ownOrigin));
  if (containsEmail(urlsScrubbed) || looksLikeToken(urlsScrubbed)) return undefined;
  return urlsScrubbed
    .replace(BARE_HOST_IN_TEXT, (match, tld: string) => {
      if (NON_HOST_EXTENSIONS.has(tld.toLowerCase())) return match;
      return scrubDomain(match, ownOrigin);
    })
    .replace(LOCAL_OR_IP_HOST_IN_TEXT, (match) => scrubDomain(match, ownOrigin));
}

function scrubStringValue(value: string, ownOrigin: string | undefined): string | undefined {
  const trimmed = value.trim();
  if (trimmed === "") return value;
  if (SENSITIVE_SCHEME.test(trimmed)) return undefined;
  const scrubbed =
    NETWORK_URL.test(trimmed) || RELATIVE_PATH.test(trimmed)
      ? scrubUrl(trimmed, ownOrigin)
      : scrubFreeText(value, ownOrigin);
  if (scrubbed === undefined || containsEmail(scrubbed) || looksLikeToken(scrubbed)) return undefined;
  if ((NETWORK_URL.test(trimmed) || RELATIVE_PATH.test(trimmed)) && pathHasUnscrubbedToken(scrubbed)) return undefined;
  return scrubbed;
}

function scrubElementsChain(chain: string, ownOrigin: string | undefined): string | undefined {
  if (ELEMENTS_CHAIN_VALUE.test(chain)) return undefined;
  let dropped = false;
  const scrubbed = chain.replace(ELEMENTS_CHAIN_QUOTED, (_full, rawVal: string) => {
    const clean = scrubStringValue(rawVal, ownOrigin);
    if (clean === undefined) {
      dropped = true;
      return '=""';
    }
    return `="${clean}"`;
  });
  if (dropped || containsEmail(scrubbed) || containsExplicitSecret(scrubbed)) return undefined;
  return scrubbed;
}

function isDroppedKey(key: string, insideElements: boolean): boolean {
  if (insideElements && ELEMENT_DROPPED_KEYS.has(key)) return true;
  const lower = key.toLowerCase();
  const bare = lower.startsWith("$") ? lower.slice(1) : lower;
  if (bare.startsWith("session_entry_")) return true;
  if (lower.startsWith("$initial_") && !ALLOWED_INITIAL_PROPERTIES.has(lower)) return true;
  if (bare.startsWith("utm_") || DROPPED_TRACKING_KEYS.has(bare)) return true;
  return SENSITIVE_KEY.test(key);
}

function scrubRecord(
  record: Record<string, unknown>,
  options: ScrubPostHogOptions,
  depth = 0,
  insideElements = false,
): Record<string, unknown> {
  if (depth > 8) return {};
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (value === undefined) continue;

    // Preserve PostHog's own project key on top-level `properties.token` only.
    if (depth === 0 && !insideElements && key === "token" && typeof value === "string" && options.projectKey !== undefined && value === options.projectKey) {
      result[key] = value;
      continue;
    }

    if (isDroppedKey(key, insideElements)) continue;

    if (POSTHOG_ID_PROPERTIES.has(key) && typeof value === "string") {
      if (containsEmail(value) || containsExplicitSecret(value) || NETWORK_URL.test(value.trim())) continue;
      result[key] = value;
      continue;
    }

    if (key === "$elements" && Array.isArray(value)) {
      result[key] = value
        .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null && !Array.isArray(item))
        .map((item) => scrubRecord(item, options, depth + 1, true));
      continue;
    }

    if (key === "$elements_chain" && typeof value === "string") {
      const scrubbed = scrubElementsChain(value, options.ownOrigin);
      if (scrubbed !== undefined) result[key] = scrubbed;
      continue;
    }

    if (typeof value === "string") {
      let scrubbed: string | undefined;
      if (URL_PROPERTIES.has(key) || URL_KEY_PATTERN.test(key)) {
        scrubbed = scrubUrlValue(value, options.ownOrigin);
      } else if (PATH_PROPERTIES.has(key) || PATH_KEY_PATTERN.test(key)) {
        scrubbed = scrubPathValue(value, options.ownOrigin);
      } else if (DOMAIN_PROPERTIES.has(key) || DOMAIN_KEY_PATTERN.test(key)) {
        scrubbed = scrubDomain(value, options.ownOrigin);
      } else {
        scrubbed = scrubStringValue(value, options.ownOrigin);
      }
      if (scrubbed !== undefined) result[key] = scrubbed;
      continue;
    }

    if (Array.isArray(value)) {
      const items: unknown[] = [];
      for (const item of value) {
        if (typeof item === "string") {
          const scrubbed = scrubStringValue(item, options.ownOrigin);
          if (scrubbed !== undefined) items.push(scrubbed);
        } else if (typeof item === "object" && item !== null && !Array.isArray(item)) {
          items.push(scrubRecord(item as Record<string, unknown>, options, depth + 1, insideElements));
        } else if (typeof item === "number" || typeof item === "boolean" || item === null) {
          items.push(item);
        }
      }
      result[key] = items;
      continue;
    }

    if (typeof value === "object" && value !== null) {
      result[key] = scrubRecord(value as Record<string, unknown>, options, depth + 1, insideElements);
      continue;
    }

    result[key] = value;
  }
  return result;
}

/**
 * PostHog `before_send` hook: applies Critiqs's address redaction helpers to
 * URLs, paths, referrers, domains, and free-text properties; strips input
 * values and IP properties; drops properties containing emails or tokens; and
 * drops the entire event when the event name, identity, or page URL carries an
 * email or un-scrubbable token.
 */
export function scrubPostHogEvent(event: CaptureResult | null, options: ScrubPostHogOptions = {}): CaptureResult | null {
  if (event === null) return null;
  if (typeof event.event !== "string" || containsEmail(event.event) || looksLikeToken(event.event)) return null;

  const props = event.properties ?? {};
  for (const idKey of ["distinct_id", "$anon_distinct_id"] as const) {
    const idValue = props[idKey];
    if (typeof idValue === "string" && (containsEmail(idValue) || containsExplicitSecret(idValue))) return null;
  }

  if (typeof props.$current_url === "string" && scrubUrlValue(props.$current_url, options.ownOrigin) === undefined) {
    return null;
  }
  if (typeof props.$pathname === "string" && scrubPathValue(props.$pathname, options.ownOrigin) === undefined) {
    return null;
  }

  const scrubbed: CaptureResult = {
    ...event,
    properties: scrubRecord(props, options, 0, false),
  };
  if (event.$set !== undefined) scrubbed.$set = scrubRecord(event.$set, options, 0, false);
  if (event.$set_once !== undefined) scrubbed.$set_once = scrubRecord(event.$set_once, options, 0, false);
  return scrubbed;
}

/**
 * PostHog's settings for the website, or null when the build names no project
 * key, so development, tests, and forks send nothing. Memory-only persistence
 * (no cookies or browser storage), no session recording, no input values,
 * person profiles only if ever identified (this app never calls `identify`),
 * and `before_send` redaction on every event.
 */
export function productAnalyticsOptions(env: ProductAnalyticsEnv): ProductAnalyticsInit | null {
  const key = env.VITE_POSTHOG_KEY?.trim();
  if (!key) return null;
  const apiHost = env.VITE_POSTHOG_HOST?.trim() || DEFAULT_POSTHOG_HOST;
  return {
    key,
    config: {
      api_host: apiHost,
      persistence: "memory",
      disable_session_recording: true,
      disable_surveys: true,
      disable_conversations: true,
      disable_product_tours: true,
      disable_external_dependency_loading: true,
      advanced_disable_feature_flags: true,
      capture_pageview: "history_change",
      capture_pageleave: false,
      capture_heatmaps: false,
      capture_dead_clicks: false,
      capture_performance: false,
      capture_exceptions: false,
      rageclick: false,
      save_campaign_params: false,
      disable_capture_url_hashes: true,
      person_profiles: "identified_only",
      internal_or_test_user_hostname: null,
      mask_all_text: true,
      // posthog-js's legacy `ip: false` option is a deprecated no-op; IP
      // discarding is enforced by the PostHog project's "Discard client IP
      // data" setting alongside stripping `$ip` here.
      property_denylist: PROPERTY_DENYLIST,
      autocapture: {
        dom_event_allowlist: ["click"],
        css_selector_ignorelist: [".ph-no-autocapture", "[data-ph-no-autocapture]", "input", "textarea", "select", "[contenteditable]"],
        element_attribute_ignorelist: ["value", "placeholder", "aria-label", "title", "alt"],
        capture_copied_text: false,
        capture_value_css_selector_allowlist: [],
      },
      before_send: (event) => scrubPostHogEvent(event, { projectKey: key }),
    },
  };
}

/** Starts product analytics when the build names a PostHog key; returns whether it started. */
export async function startProductAnalytics(env: ProductAnalyticsEnv = import.meta.env as ProductAnalyticsEnv): Promise<boolean> {
  const init = productAnalyticsOptions(env);
  if (init === null) return false;
  const { default: posthog } = await import("posthog-js");
  posthog.init(init.key, init.config);
  return true;
}

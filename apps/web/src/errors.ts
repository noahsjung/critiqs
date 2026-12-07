import * as Sentry from "@sentry/react";
import type { Breadcrumb, BrowserOptions, ErrorEvent } from "@sentry/react";

/** The build's settings for error reporting, from `import.meta.env`. */
export type ErrorReportingEnv = {
  VITE_SENTRY_DSN?: string;
  VITE_SENTRY_ENVIRONMENT?: string;
  /** The commit the build is from, which vite.config.ts sets from `VERCEL_GIT_COMMIT_SHA`. */
  VITE_SENTRY_RELEASE?: string;
  MODE: string;
};

/**
 * A key or ID in a website path. Review links (`/r/<key>`) and thread pages
 * (`/t/<key>`, `/t#<key>`) open for whoever holds the key; setup pages,
 * projects, their mockups and sites name someone's work.
 */
const PAGE_ID = /\/(r|t|setup|projects|mockups|sites|review-links)(?:\/|#)[^\s/?#"'<>)]+/g;
const OWN_ORIGINS = new Set(["https://critiqs.app", "https://www.critiqs.app"]);
const ADDRESS_PLACEHOLDER = "[address]";
const ABSOLUTE_URL = /(?:blob:)?(?:https?|wss?):\/\/[^\s"'<>)]+/gi;
const NETWORK_URL = /^(?:(?:blob:)?(?:https?|wss?):\/\/|\/\/[^/])/i;
/** A path in free text, such as `/projects?code=…`, that isn't part of an absolute address. */
const RELATIVE_URL = /(?<![\w./])\/(?!\/)[^\s"'<>)]*/g;

const placeholder = (_match: string, page: string) => `/${page}/${page === "r" || page === "t" ? ":key" : ":id"}`;

function currentOrigin(): string | undefined {
  if (typeof location !== "object" || location === null) return undefined;
  const origin = location.origin;
  return typeof origin === "string" && /^https?:\/\//i.test(origin) ? origin : undefined;
}

function isOwnOrigin(parsed: URL, ownOrigin: string | undefined): boolean {
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  if (OWN_ORIGINS.has(parsed.origin)) return true;
  return ownOrigin !== undefined && parsed.origin === ownOrigin;
}

function scrubOwnPath(path: string): string {
  return path.replace(PAGE_ID, placeholder).replace(/[?#].*$/s, "");
}

/**
 * Scrubs an address before it leaves the browser. Any third-party address
 * (outside critiqs.app and the web app's own origin) becomes `[address]`.
 * Addresses on critiqs.app, on the web app's own origin, and relative paths
 * keep their path with keys and IDs replaced by `:key` or `:id` and their
 * query and fragment dropped.
 */
export function scrubUrl(url: string, ownOrigin: string | undefined = currentOrigin()): string {
  if (NETWORK_URL.test(url)) {
    let parsed: URL;
    try {
      parsed = new URL(url.startsWith("//") ? `https:${url}` : url);
    } catch {
      return ADDRESS_PLACEHOLDER;
    }
    if (!isOwnOrigin(parsed, ownOrigin)) return ADDRESS_PLACEHOLDER;
    return scrubOwnPath(`${parsed.origin}${parsed.pathname}${parsed.search}${parsed.hash}`);
  }
  return scrubOwnPath(url);
}

/** Free text, such as an error's message, with every address in it scrubbed. */
export function scrubText(text: string, ownOrigin: string | undefined = currentOrigin()): string {
  return text.replace(ABSOLUTE_URL, (match) => scrubUrl(match, ownOrigin)).replace(RELATIVE_URL, scrubOwnPath);
}

const URL_FIELDS = ["url", "from", "to"] as const;

/**
 * A breadcrumb without what people typed or read: console messages and
 * clicks (which carry an element's text) are dropped, and addresses are
 * scrubbed.
 */
export function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb | null {
  const category = breadcrumb.category ?? "";
  if (category === "console" || category.startsWith("ui.")) return null;
  const data = breadcrumb.data === undefined ? undefined : { ...breadcrumb.data };
  for (const field of URL_FIELDS) if (typeof data?.[field] === "string") data[field] = scrubUrl(data[field]);
  return { ...breadcrumb, ...(breadcrumb.message === undefined ? {} : { message: scrubText(breadcrumb.message) }), ...(data === undefined ? {} : { data }) };
}

/**
 * An event with only what's needed to find the bug: the page's scrubbed
 * address and no headers, cookies, body or query; at most the person's
 * internal ID; and addresses scrubbed from its message, exceptions, stack
 * frames, transaction, tags and breadcrumbs.
 */
export function scrubEvent(event: ErrorEvent): ErrorEvent {
  const scrubbed: ErrorEvent = { ...event };
  if (event.request !== undefined) scrubbed.request = event.request.url === undefined ? {} : { url: scrubUrl(event.request.url) };
  if (event.user !== undefined) {
    if (event.user.id === undefined) delete scrubbed.user;
    else scrubbed.user = { id: event.user.id };
  }
  // Where Sentry puts a thrown value that isn't an Error, whatever it holds.
  delete scrubbed.extra;
  if (event.message !== undefined) scrubbed.message = scrubText(event.message);
  if (event.transaction !== undefined) scrubbed.transaction = scrubText(event.transaction);
  if (event.tags !== undefined) scrubbed.tags = Object.fromEntries(Object.entries(event.tags).map(([name, value]) => [name, typeof value === "string" ? scrubText(value) : value]));
  if (event.exception?.values !== undefined) {
    scrubbed.exception = {
      ...event.exception,
      values: event.exception.values.map((exception) => ({
        ...exception,
        ...(exception.value === undefined ? {} : { value: scrubText(exception.value) }),
        ...(exception.stacktrace?.frames === undefined
          ? {}
          : {
              stacktrace: {
                ...exception.stacktrace,
                frames: exception.stacktrace.frames.map((frame) => ({
                  ...frame,
                  ...(frame.filename === undefined ? {} : { filename: scrubUrl(frame.filename) }),
                  ...(frame.abs_path === undefined ? {} : { abs_path: scrubUrl(frame.abs_path) }),
                })),
              },
            }),
      })),
    };
  }
  if (event.breadcrumbs !== undefined) scrubbed.breadcrumbs = event.breadcrumbs.flatMap((breadcrumb) => scrubBreadcrumb(breadcrumb) ?? []);
  return scrubbed;
}

/**
 * Sentry's settings for the website, or null when the build names no DSN,
 * so development, tests and other people's builds report nothing. Errors
 * only: no tracing, no page-load sessions, no Session Replay, no feedback or
 * screenshots, and no console or click breadcrumbs.
 */
export function errorReportingOptions(env: ErrorReportingEnv): BrowserOptions | null {
  const dsn = env.VITE_SENTRY_DSN?.trim();
  if (!dsn) return null;
  return {
    dsn,
    environment: env.VITE_SENTRY_ENVIRONMENT?.trim() || env.MODE,
    release: env.VITE_SENTRY_RELEASE?.trim() || undefined,
    // Sentry 11's form of `sendDefaultPii: false`: no user details, cookies,
    // headers, bodies or query parameters.
    dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false },
    tracesSampleRate: 0,
    sendClientReports: false,
    integrations: (defaults) => [
      // BrowserSession reports every page load for release health, and
      // CultureContext adds the browser's language and time zone; reports
      // leave the browser only when an error happens, without either.
      ...defaults.filter((integration) => !["Console", "Breadcrumbs", "BrowserSession", "CultureContext"].includes(integration.name)),
      Sentry.breadcrumbsIntegration({ dom: false }),
    ],
    beforeSend: scrubEvent,
    beforeBreadcrumb: scrubBreadcrumb,
  };
}

/** Starts error reporting when the build names a DSN; returns whether it started. */
export function startErrorReporting(env: ErrorReportingEnv = import.meta.env as ErrorReportingEnv): boolean {
  const options = errorReportingOptions(env);
  if (options === null) return false;
  Sentry.init(options);
  return true;
}

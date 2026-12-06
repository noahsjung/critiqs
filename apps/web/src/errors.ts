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
 * A review link's or thread page's key in a path (`/r/<key>`, `/t/<key>`,
 * `/t#<key>`). Either opens the page for whoever holds it.
 */
const PAGE_KEY = /\/(r|t)(?:\/|#)[^\s/?#"'<>)]+/g;
const ABSOLUTE_URL = /https?:\/\/[^\s"'<>)]+/g;

/**
 * An address with its page keys replaced by `:key` and its query and hash
 * dropped: sign-in codes, SSO `code` and `state`, a review page's path, and
 * any other token an address carries.
 */
export function scrubUrl(url: string): string {
  return url.replace(PAGE_KEY, "/$1/:key").replace(/[?#].*$/s, "");
}

/** Free text, such as an error's message, with every address in it scrubbed. */
export function scrubText(text: string): string {
  return text.replace(ABSOLUTE_URL, scrubUrl).replace(PAGE_KEY, "/$1/:key");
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
 * only: no tracing, no Session Replay, no feedback or screenshots, and no
 * console or click breadcrumbs.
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
    integrations: (defaults) => [
      ...defaults.filter((integration) => integration.name !== "Console" && integration.name !== "Breadcrumbs"),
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

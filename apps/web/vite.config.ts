import { sentryVitePlugin } from "@sentry/vite-plugin";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin, type PluginOption } from "vite";

/**
 * The headers a review link's page (/r/<key>) and a project's Sites page
 * (/sites/<id>, also at /review-links/<id>) need from whatever serves the
 * website: never framed by another site, no referrer, kept out of search
 * engines, and frames only from the review proxy's lease hosts when
 * CRITIQS_REVIEW_FRAMES (such as
 * `https://*.critiqs-review.net`) names them. Set here for `vite` and
 * `vite preview`; the website's host sets the same (site/vercel.json, which
 * serves the app on the landing site's origin, checked against this function
 * by test/review-page-details.test.tsx).
 */
export function reviewPageHeaders(frames: string | undefined): Record<string, string> {
  const policy = ["frame-ancestors 'none'", ...(frames ? [`frame-src ${frames}`] : [])].join("; ");
  return { "Content-Security-Policy": policy, "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow" };
}

/** The paths those headers cover. */
export const REVIEW_PATHS = ["/r/", "/review-links/", "/sites/"] as const;

/** The review headers for a request's path, or null for the website's other pages. */
export function reviewHeadersFor(url: string | undefined, frames: string | undefined): Record<string, string> | null {
  return REVIEW_PATHS.some((prefix) => url?.startsWith(prefix)) ? reviewPageHeaders(frames) : null;
}

/**
 * A mockup's page, /projects/<project ID>/mockups/<mockup ID> (`routeOf` in
 * src/route.ts), with or without a trailing slash or a query: the one page
 * that shows other people's HTML, a mockup's page copy, on the website's own
 * origin.
 */
export const MOCKUP_PATH = /^\/projects\/[^/?#]+\/mockups\/[^/?#]+\/?(?:[?#]|$)/;

/**
 * The mockup page's Content-Security-Policy. The page copy shows in a
 * `srcdoc` frame, which takes this policy too, sandboxed without scripts
 * (ui/MockupPage.tsx). Scripts come only from the website itself (`dev`, the
 * Vite dev server, also runs its inline React refresh preamble); the copy's
 * images, fonts and styles from any web address, with its base address there;
 * the app's backend is any web address, as the build names it; no plugins, no
 * form posts, no framing by anyone; anything else only from the website.
 */
export function mockupPagePolicy(dev = false): string {
  const web = "http: https:";
  return [
    "default-src 'self'",
    `script-src 'self'${dev ? " 'unsafe-inline'" : ""}`,
    `style-src 'self' 'unsafe-inline' ${web}`,
    `img-src 'self' ${web} data: blob:`,
    `font-src 'self' ${web} data:`,
    `connect-src 'self' ${web} ws: wss:`,
    `base-uri 'self' ${web}`,
    "object-src 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** The headers for a request's path when it is a mockup's page, or null. */
export function mockupHeadersFor(url: string | undefined, dev = false): Record<string, string> | null {
  return url !== undefined && MOCKUP_PATH.test(url) ? { "Content-Security-Policy": mockupPagePolicy(dev) } : null;
}

type Server = { middlewares: { use(handler: (req: { url?: string }, res: { setHeader(name: string, value: string): void }, next: () => void) => void): unknown } };

function reviewHeaders(): Plugin {
  const frames = process.env.CRITIQS_REVIEW_FRAMES;
  // Returns nothing: a function returned from these hooks would run after Vite's own middleware.
  const apply =
    (dev: boolean) =>
    (server: Server): void => {
      server.middlewares.use((req, res, next) => {
        for (const [name, value] of Object.entries(reviewHeadersFor(req.url, frames) ?? mockupHeadersFor(req.url, dev) ?? {})) res.setHeader(name, value);
        next();
      });
    };
  return { name: "critiqs-review-headers", configureServer: apply(true), configurePreviewServer: apply(false) };
}

/** The commit Vercel builds, which names the release in error reports and their uploaded source maps. */
const RELEASE = process.env.VERCEL_GIT_COMMIT_SHA?.trim() || undefined;

/**
 * Source maps for error reports, only when `SENTRY_AUTH_TOKEN` is set (in the
 * host's build settings, never in the repository): built without a
 * `sourceMappingURL`, uploaded to Sentry, then deleted from both output
 * folders (`build` and `build:site`), so the website never serves them.
 * Without the token the build makes no source maps.
 */
function sourceMapUpload(token: string | undefined): PluginOption[] {
  if (!token) return [];
  const output = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  return [
    sentryVitePlugin({
      authToken: token,
      org: process.env.SENTRY_ORG?.trim() || "noah-jung",
      project: process.env.SENTRY_PROJECT?.trim() || "critiqs-web",
      telemetry: false,
      ...(RELEASE === undefined ? {} : { release: { name: RELEASE } }),
      sourcemaps: { filesToDeleteAfterUpload: [output("./dist/**/*.map"), output("../../site/app/**/*.map")] },
    }),
  ];
}

const SENTRY_AUTH_TOKEN = process.env.SENTRY_AUTH_TOKEN?.trim() || undefined;

// Every path serves index.html, so /start and /setup/<id> both load the app.
export default defineConfig({
  plugins: [react(), reviewHeaders(), ...sourceMapUpload(SENTRY_AUTH_TOKEN)],
  appType: "spa",
  define: { "import.meta.env.VITE_SENTRY_RELEASE": JSON.stringify(RELEASE ?? "") },
  build: { sourcemap: SENTRY_AUTH_TOKEN === undefined ? false : "hidden" },
});

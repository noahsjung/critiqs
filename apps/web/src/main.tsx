import { reactErrorHandler } from "@sentry/react";
import { Analytics } from "@vercel/analytics/react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { redactAnalyticsEvent } from "./analytics.ts";
import { App } from "./App.tsx";
import { startErrorReporting } from "./errors.ts";
import { STYLES } from "./shared.ts";
import { APP_STYLES } from "./styles.ts";

// Without a DSN, React keeps its own error logging.
const reporting = startErrorReporting();
if (import.meta.env.VITE_POSTHOG_KEY && import.meta.env.VITE_POSTHOG_KEY.trim()) {
  void import("./posthog.ts").then(({ startProductAnalytics }) => startProductAnalytics());
}

// The design system's tokens and styles are scoped to `:host`, as Critiqs
// draws inside a shadow root on a prototype, so the website's app renders in
// one too.
const host = document.getElementById("root")!;
const shadow = host.attachShadow({ mode: "open" });
const style = document.createElement("style");
style.textContent = STYLES + APP_STYLES;
const mount = document.createElement("div");
shadow.append(style, mount);

createRoot(mount, reporting ? { onUncaughtError: reactErrorHandler(), onCaughtError: reactErrorHandler() } : {}).render(
  <StrictMode>
    <App />
    <Analytics beforeSend={redactAnalyticsEvent} />
  </StrictMode>,
);

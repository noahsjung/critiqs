import type { BeforeSendEvent } from "@vercel/analytics/react";
import { type Route, routeOf } from "./route.ts";

/**
 * The path Web Analytics records for a page: its route with every key and ID
 * replaced by a placeholder. A review link's or thread's key opens the page
 * for anyone who has it, and a setup ID, project ID or `allow-critiqs` origin
 * names someone's work, so none of them leaves the browser.
 */
function trackedPath(route: Route): string {
  switch (route.page) {
    case "start":
      return "/start";
    case "projects":
      return "/projects";
    case "project":
      return "/projects/[id]";
    case "mockup":
      return "/projects/[id]/mockups/[id]";
    case "setup":
      return "/setup/[id]";
    case "thread":
      return "/t/[key]";
    case "review":
      return "/r/[key]";
    case "sites":
      return "/sites/[id]";
    case "allow-critiqs":
      return "/allow-critiqs";
  }
}

/** Web Analytics' `beforeSend`: sends the page's route without its keys, IDs, query or fragment. */
export function redactAnalyticsEvent(event: BeforeSendEvent): BeforeSendEvent {
  const url = new URL(event.url);
  const path = trackedPath(routeOf(url.pathname, url.search, url.hash));
  return { ...event, url: `${url.origin}${path}` };
}

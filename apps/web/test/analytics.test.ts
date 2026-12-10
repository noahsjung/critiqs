import { afterEach, expect, test } from "bun:test";
import type { BeforeSendEvent } from "@vercel/analytics/react";
import { redactAnalyticsEvent } from "../src/analytics.ts";

const tracked = (url: string): string => redactAnalyticsEvent({ type: "pageview", url }).url;

test("the app's pages are recorded without their keys, IDs, query or fragment", () => {
  const key = "abcdefghijklmnopqrstuvwxyz";
  expect(tracked(`https://critiqs.app/r/${key}`)).toBe("https://critiqs.app/r/[key]");
  expect(tracked(`https://critiqs.app/r/${key}/?x=1#y`)).toBe("https://critiqs.app/r/[key]");
  expect(tracked(`https://critiqs.app/t#${key}`)).toBe("https://critiqs.app/t/[key]");
  expect(tracked(`https://critiqs.app/t/${key}`)).toBe("https://critiqs.app/t/[key]");
  expect(tracked("https://critiqs.app/setup/send_123")).toBe("https://critiqs.app/setup/[id]");
  expect(tracked("https://critiqs.app/sites/p1")).toBe("https://critiqs.app/sites/[id]");
  expect(tracked("https://critiqs.app/review-links/p1")).toBe("https://critiqs.app/sites/[id]");
  expect(tracked("https://critiqs.app/projects/p1")).toBe("https://critiqs.app/projects/[id]");
  expect(tracked("https://critiqs.app/projects/p1/mockups/m1")).toBe("https://critiqs.app/projects/[id]/mockups/[id]");
  expect(tracked("https://critiqs.app/allow-critiqs?project=p1&origin=https%3A%2F%2Fstaging.acme.dev")).toBe("https://critiqs.app/allow-critiqs");
  expect(tracked("https://critiqs.app/workspace")).toBe("https://critiqs.app/projects");
  expect(tracked("https://critiqs.app/start?email=someone%40acme.dev")).toBe("https://critiqs.app/start");
});

test("a custom event keeps its type", () => {
  expect(redactAnalyticsEvent({ type: "event", url: "https://critiqs.app/r/abc" })).toEqual({ type: "event", url: "https://critiqs.app/r/[key]" });
});

// The static pages' script (site/analytics.js), run as a page runs it, with
// the script tag it reads its data-path from.
type Va = { va?: (...args: unknown[]) => void; vaq?: unknown[][] };
const site = new URL("../../../site/analytics.js", import.meta.url);

afterEach(() => {
  delete (window as Va).va;
  delete (window as Va).vaq;
});

async function staticBeforeSend(dataPath?: string): Promise<(event: BeforeSendEvent) => BeforeSendEvent> {
  const currentScript = { dataset: dataPath === undefined ? {} : { path: dataPath } };
  new Function("window", "document", await Bun.file(site).text())(window, { currentScript });
  const queued = (window as Va).vaq ?? [];
  expect(queued.map(([name]) => name)).toEqual(["beforeSend"]);
  return queued[0]![1] as (event: BeforeSendEvent) => BeforeSendEvent;
}

test("the static pages record their path without a query or fragment", async () => {
  const beforeSend = await staticBeforeSend();
  expect(beforeSend({ type: "pageview", url: "https://critiqs.app/docs/install?utm_source=x&email=a%40b.c#setup" }).url).toBe("https://critiqs.app/docs/install");
});

test("the 404 page records /404, never the address that missed", async () => {
  const beforeSend = await staticBeforeSend("/404");
  expect(beforeSend({ type: "pageview", url: "https://critiqs.app/r/abcdefghijklmnopqrstuvwxyz/extra" }).url).toBe("https://critiqs.app/404");
});

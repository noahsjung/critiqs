import { describe, expect, test } from "bun:test";
import { DEFAULT_FILTERS, groupThreads, sameScreen, type SidebarThread } from "../src/sidebar.ts";

function thread(overrides: Partial<SidebarThread> & { id: string }): SidebarThread {
  return { status: "open", screen: "user-details", tags: [], lastActivityAt: 0, unread: false, site: null, ...overrides };
}

const threads = [
  thread({ id: "live-old", lastActivityAt: 1 }),
  thread({ id: "live-new", lastActivityAt: 3 }),
  thread({ id: "hidden-tab", lastActivityAt: 2 }),
  thread({ id: "resolved", status: "resolved" }),
  thread({ id: "deleted", status: "deleted" }),
  thread({ id: "elsewhere", screen: "settings", unread: true, tags: ["Bug"] }),
];
const view = { currentScreen: "user-details", currentSite: null, isLive: (id: string) => id.startsWith("live") };

function ids(groups: ReturnType<typeof groupThreads>) {
  return groups.map((group) => [group.placement, group.threads.map((t) => t.id)]);
}

test("default shows open threads on all screens, grouped by view, newest first", () => {
  expect(ids(groupThreads(threads, view))).toEqual([
    ["current-view", ["live-new", "live-old"]],
    ["other-view", ["hidden-tab"]],
    ["other-screen", ["elsewhere"]],
  ]);
});

test("current-screen filter leaves out other screens", () => {
  const groups = groupThreads(threads, view, { ...DEFAULT_FILTERS, screens: "current" });
  expect(groups.map((group) => group.placement)).toEqual(["current-view", "other-view"]);
});

test("resolved filter reveals resolved threads; deleted threads never appear", () => {
  expect(ids(groupThreads(threads, view, { ...DEFAULT_FILTERS, status: "resolved" }))).toEqual([
    ["other-view", ["resolved"]],
  ]);
  const all = groupThreads(threads, view, { ...DEFAULT_FILTERS, status: "all", screens: "all" });
  expect(all.flatMap((group) => group.threads.map((t) => t.id))).not.toContain("deleted");
});

test("unread and tag filters combine", () => {
  const filters = { ...DEFAULT_FILTERS, screens: "all" as const, unreadOnly: true, tags: ["Bug"] };
  expect(ids(groupThreads(threads, view, filters))).toEqual([["other-screen", ["elsewhere"]]]);
});

test("tag filtering matches normalized keys across many threads while preserving newest-first order", () => {
  const batch = Array.from({ length: 60 }, (_, index) =>
    thread({
      id: `live-${index}`,
      lastActivityAt: index,
      tags: index % 3 === 0 ? ["  BUG  "] : index % 5 === 0 ? ["ux"] : ["other"],
    }),
  );
  const groups = groupThreads(batch, view, { ...DEFAULT_FILTERS, tags: ["bug", "UX"] });
  expect(groups).toHaveLength(1);
  expect(groups[0]!.placement).toBe("current-view");
  const expected = batch
    .filter((_, index) => index % 3 === 0 || index % 5 === 0)
    .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
    .map((item) => item.id);
  expect(groups[0]!.threads.map((item) => item.id)).toEqual(expected);
});

test("Has ticket shows only threads linked to a ticket, with the other filters", () => {
  const linked = [
    thread({ id: "live-ticket", lastActivityAt: 5, hasTicket: true }),
    thread({ id: "live-plain", lastActivityAt: 4, hasTicket: false }),
    thread({ id: "old-backend", lastActivityAt: 3 }),
    thread({ id: "resolved-ticket", status: "resolved", hasTicket: true }),
  ];
  expect(ids(groupThreads(linked, view, { ...DEFAULT_FILTERS, hasTicket: true }))).toEqual([["current-view", ["live-ticket"]]]);
  expect(ids(groupThreads(linked, view, { ...DEFAULT_FILTERS, status: "all", hasTicket: true }))).toEqual([
    ["current-view", ["live-ticket"]],
    ["other-view", ["resolved-ticket"]],
  ]);
  // Off, every thread shows, with or without tickets.
  expect(ids(groupThreads(linked, view, { ...DEFAULT_FILTERS, hasTicket: false }))[0]![1]).toEqual(["live-ticket", "live-plain"]);
});

describe("sites", () => {
  const QA = "https://qa.acme.com" as const;
  const PROD = "https://acme.com" as const;
  const onSites = [
    thread({ id: "live-here", site: QA, lastActivityAt: 1 }),
    thread({ id: "live-prod", site: PROD, lastActivityAt: 5 }),
    thread({ id: "prod-other-screen", site: PROD, screen: "settings", lastActivityAt: 6 }),
    thread({ id: "local", site: "local", lastActivityAt: 4, unread: true }),
    thread({ id: "unreadable", site: null, lastActivityAt: 2 }),
    thread({ id: "prod-resolved", site: PROD, status: "resolved", lastActivityAt: 7 }),
  ];

  test("threads left on another site come last, whatever their screen or view, newest first", () => {
    expect(ids(groupThreads(onSites, { ...view, currentSite: QA }))).toEqual([
      ["current-view", ["live-here"]],
      ["other-view", ["unreadable"]],
      ["other-site", ["prod-other-screen", "live-prod", "local"]],
    ]);
  });

  test("a thread whose address can't be read counts as this site", () => {
    const groups = groupThreads([thread({ id: "live-unreadable", site: null })], { ...view, currentSite: PROD });
    expect(ids(groups)).toEqual([["current-view", ["live-unreadable"]]]);
  });

  test("a page whose address can't be read groups every thread as before", () => {
    expect(ids(groupThreads(onSites, view))).toEqual([
      ["current-view", ["live-prod", "live-here"]],
      ["other-view", ["local", "unreadable"]],
      ["other-screen", ["prod-other-screen"]],
    ]);
  });

  test("filters apply to other sites' threads, and This screen leaves them out", () => {
    const here = { ...view, currentSite: QA };
    expect(ids(groupThreads(onSites, here, { ...DEFAULT_FILTERS, status: "resolved" }))).toEqual([["other-site", ["prod-resolved"]]]);
    expect(ids(groupThreads(onSites, here, { ...DEFAULT_FILTERS, unreadOnly: true }))).toEqual([["other-site", ["local"]]]);
    expect(ids(groupThreads(onSites, here, { ...DEFAULT_FILTERS, screens: "current" }))).toEqual([
      ["current-view", ["live-here"]],
      ["other-view", ["unreadable"]],
    ]);
  });

  test("includeOtherSites places cross-site threads into view and screen groups, matching path screens across trailing slashes", () => {
    const LOCAL = "local" as const;
    const crossSiteThreads = [
      thread({ id: "live-local", site: LOCAL, screen: "/pricing", lastActivityAt: 1 }),
      thread({ id: "live-qa", site: QA, screen: "/pricing/", lastActivityAt: 5 }),
      thread({ id: "missing-qa", site: QA, screen: "/pricing", lastActivityAt: 4 }),
      thread({ id: "other-route-qa", site: QA, screen: "/settings", lastActivityAt: 6 }),
    ];
    const localView = {
      currentScreen: "/pricing",
      currentSite: LOCAL,
      includeOtherSites: true,
      isLive: (id: string) => id.startsWith("live"),
    };
    expect(ids(groupThreads(crossSiteThreads, localView))).toEqual([
      ["current-view", ["live-qa", "live-local"]],
      ["other-view", ["missing-qa"]],
      ["other-screen", ["other-route-qa"]],
    ]);
    expect(ids(groupThreads(crossSiteThreads, localView, { ...DEFAULT_FILTERS, screens: "current" }))).toEqual([
      ["current-view", ["live-qa", "live-local"]],
      ["other-view", ["missing-qa"]],
    ]);
  });

  test("sameScreen matches path screens regardless of trailing slash while keeping non-path names exact", () => {
    expect(sameScreen("/pricing", "/pricing/")).toBe(true);
    expect(sameScreen("/", "///")).toBe(true);
    expect(sameScreen("/pricing", "/settings")).toBe(false);
    expect(sameScreen("billing", "billing")).toBe(true);
    expect(sameScreen("billing", "billing/")).toBe(false);
  });
});

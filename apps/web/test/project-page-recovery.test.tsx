// A failed page and Try again keep the chosen site; an older backend's mockups say the order they come in.
import { expect, test } from "bun:test";
import type { ProjectInfo } from "@critiqs/core";
import { ConvexProvider, type ConvexReactClient } from "convex/react";
import { act } from "react";
import { anchor } from "../../../packages/backend/test/harness.ts";
import { type BackendFeatures, convexBackend } from "../src/backend.ts";
import { ProjectPage } from "../src/ui/ProjectPage.tsx";
import { fakeBackend, render } from "./render.tsx";

interface FakeWatch {
  localQueryResult(): unknown;
  onUpdate(callback: () => void): () => void;
  journal(): undefined;
}

interface FakeClient {
  watchQuery(ref: unknown, args: { paginationOpts?: { cursor: string | null } }): FakeWatch;
}

const project: ProjectInfo = { _id: "p", name: "Sample", isOwner: true, reviewUrl: null, tags: [], createdAt: 1 };
const defaultFeatures: BackendFeatures = {
  createKeys: false,
  developerResends: false,
  addressEdits: false,
  siteLookup: false,
  workspace: false,
  sites: true,
  thumbnails: false,
  customThumbnails: false,
  mockups: true,
  insights: true,
  projectDeletion: false,
  startupVisibility: false,
  reviewLinks: null,
};

const backendFor = (client: FakeClient, overrides: Partial<BackendFeatures> = {}) => {
  const features = { ...defaultFeatures, ...overrides };
  const backend = fakeBackend({ ...features, project, projectSites: { p: [] } });
  const real = convexBackend(
    client as unknown as ConvexReactClient,
    null,
    { siteUrl: "https://example.invalid", getToken: async () => null },
    features,
  );
  return { backend, real };
};

const click = async (element: Element | null | undefined) => {
  expect(element).toBeDefined();
  await act(async () => (element as HTMLElement).click());
};

test("site choice survives a subscribed page error and retry", async () => {
  let offline = false;
  const listeners = new Set<() => void>();
  const rows = Array.from({ length: 25 }, (_, i) => ({
    _id: String(i),
    anchor: { ...anchor, evidence: { ...anchor.evidence, url: i >= 20 ? "https://qa.example/page" : "https://shop.example/page" } },
    status: "open",
    tags: [],
    createdAt: 100 - i,
    lastMessageAt: 100 - i,
    messageCount: 1,
    preview: { body: `Comment ${i}`, authorName: "Dana" },
  }));
  const results = [
    { page: rows.slice(0, 20), isDone: false, continueCursor: "20" },
    { page: rows.slice(20), isDone: true, continueCursor: "25" },
  ];
  const client: FakeClient = {
    watchQuery(_ref, args) {
      const index = args.paginationOpts?.cursor === null ? 0 : 1;
      return {
        localQueryResult: () => {
          if (index === 1 && offline) throw new Error("Temporary read failure");
          return results[index];
        },
        onUpdate: (cb) => {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
        journal: () => undefined,
      };
    },
  };
  const { backend, real } = backendFor(client);
  backend.useThreads = real.useThreads;
  const page = await render(
    <ConvexProvider client={client as unknown as ConvexReactClient}>
      <ProjectPage projectId="p" />
    </ConvexProvider>,
    { backend },
  );
  const section = () => page.querySelector("section")!;
  const button = (label: string) => [...section().querySelectorAll("button")].find((b) => b.textContent === label);
  await click(button("Show more"));
  await click(section().querySelector(".ds-select"));
  await click([...document.querySelectorAll('[role="menuitem"],[role="option"],.menu .menu-item')].find((item) => item.textContent?.includes("qa.example")));
  const choice = () => section().querySelector(".ds-select")?.textContent;
  expect(choice()).toContain("qa.example");
  expect(section().querySelectorAll("li.insight-row")).toHaveLength(5);
  offline = true;
  await act(async () => {
    for (const callback of [...listeners]) callback();
  });
  expect(button("Try again")).toBeDefined();
  offline = false;
  await click(button("Try again"));
  expect(choice()).toContain("qa.example");
});

test("older backend identifies mockups sorted by activity", async () => {
  const mock = (id: string, createdAt: number, updatedAt: number) => ({
    _id: id,
    source: { url: "https://example.com/", screen: "" },
    title: id,
    createdByName: "Dana",
    threadCount: 1,
    createdAt,
    updatedAt,
    listedAt: updatedAt,
  });
  const result = { page: [mock("New", 20, 20), mock("Old edited", 10, 30)], isDone: true, continueCursor: "2" };
  const client: FakeClient = {
    watchQuery() {
      return { localQueryResult: () => result, onUpdate: () => () => {}, journal: () => undefined };
    },
  };
  const { backend, real } = backendFor(client, { insights: false });
  backend.useMockups = real.useMockups;
  const page = await render(
    <ConvexProvider client={client as unknown as ConvexReactClient}>
      <ProjectPage projectId="p" />
    </ConvexProvider>,
    { backend },
  );
  const section = [...page.querySelectorAll("section")].find((x) => x.querySelector("h2")?.textContent === "Mockups");
  const label = section!.querySelector("p.note")!.textContent;
  const titles = [...section!.querySelectorAll("a.insight-row-title")].map((x) => x.textContent);
  expect(titles).toEqual(["Old edited", "New"]);
  expect(label).not.toBe("newest first");
});

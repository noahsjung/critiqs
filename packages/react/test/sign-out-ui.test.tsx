import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import type { ExportPage } from "@critiqs/core";
import {
  createAnchorFixture,
  createAppHarness,
  createTestSession,
  createThreadSummaryFixture,
  DEFAULT_PROJECT,
  seedSignedInSession,
  TEST_SIGN_IN_URL,
} from "./app-harness.tsx";
import type { FakeBackend } from "./fake-transport.tsx";

const harness = createAppHarness();
const storageKey = `critiqs:session:${TEST_SIGN_IN_URL}`;
const anchor = createAnchorFixture({
  purposeId: "missing",
  marker: { x: 0, y: 0, width: 10, height: 10 },
  userAgent: "Browser",
});
const summary = createThreadSummaryFixture({
  anchor,
  unread: true,
  preview: { body: "Private reviewer text", authorName: "Dana", authorImageUrl: null },
});
let exportResponse: () => Promise<ExportPage> = async () => ({
  projectName: "Pilot",
  thread: { _id: "thread", status: "open", tags: [], anchor, location: null, hasCapture: false },
  page: [{ _id: "message", author: "Dana", body: "Private reviewer text", createdAt: 1, editedAt: null, revision: "v1" }],
  isDone: true,
  continueCursor: "",
});

const backend: FakeBackend = {
  project: DEFAULT_PROJECT,
  threads: [summary],
  exportPage: () => exportResponse(),
};

afterEach(async () => {
  await harness.cleanup();
  backend.threads = [summary];
});

function signInFixture() {
  seedSignedInSession(TEST_SIGN_IN_URL, { refreshToken: "fixture-token" });
}
async function mount() {
  const { shadow } = await harness.mount({
    backend,
    signedIn: { refreshToken: "fixture-token" },
    sidebarOpen: true,
    frames: 0,
  });
  // Exporting starts from the comments list, Comment mode's side panel.
  await act(async () => shadow.querySelector<HTMLButtonElement>('[aria-label="Comment mode"]')!.click());
  return shadow;
}
async function click(shadow: ShadowRoot, selector: string) {
  const button = shadow.querySelector<HTMLButtonElement>(selector);
  expect(button).not.toBeNull();
  await act(async () => button!.click());
}
async function button(shadow: ShadowRoot, text: string) {
  const element = Array.from(shadow.querySelectorAll<HTMLButtonElement>("button")).find(element => element.textContent === text);
  expect(element).toBeDefined();
  await act(async () => element!.click());
}
async function prepareExport(shadow: ShadowRoot) {
  await click(shadow, 'button[aria-label="Select threads to export"]');
  await button(shadow, "Select all");
  await button(shadow, "Export…");
}
async function otherSessionSignOut() {
  const other = createTestSession();
  await act(async () => other.signOut());
}
async function reauthenticate() {
  await act(async () => {
    signInFixture();
    window.dispatchEvent(new StorageEvent("storage", { key: storageKey }));
  });
}

test("a prepared export disappears immediately on other-instance sign-out and is not restored by sign-in", async () => {
  const shadow = await mount();
  await prepareExport(shadow);
  expect(shadow.querySelector('pre[aria-label="Preview"]')?.textContent).toContain("Private reviewer text");
  expect(shadow.querySelector('[role="dialog"]')).not.toBeNull();
  await otherSessionSignOut();
  expect(shadow.querySelector('[role="dialog"]')).toBeNull();
  expect(shadow.textContent).not.toContain("Private reviewer text");
  expect(shadow.textContent).toContain("Sign in to see this project");
  // New authentication must not redisplay the previous reviewer's retained
  // live-page cache while new thread pages are still loading.
  backend.threads = undefined;
  await reauthenticate();
  expect(shadow.textContent).not.toContain("Private reviewer text");
  expect(shadow.querySelector('[role="dialog"]')).toBeNull();
  // Sign-out left Comment mode; the comments list is back in it.
  await click(shadow, '[aria-label="Comment mode"]');
  expect(shadow.querySelector('button[aria-label="Select threads to export"]')?.getAttribute("aria-pressed")).toBe("false");
  expect(Array.from(shadow.querySelectorAll("button")).some(element => element.textContent === "Export…")).toBe(false);
});

test("an export page that finishes after cross-tab sign-out cannot redisplay its cached contents", async () => {
  const originalResponse = exportResponse;
  let finish!: (data: ExportPage) => void;
  exportResponse = () => new Promise(resolve => { finish = resolve; });
  try {
    const shadow = await mount();
    await prepareExport(shadow);
    expect(shadow.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => {
      localStorage.removeItem(storageKey);
      window.dispatchEvent(new StorageEvent("storage", { key: storageKey }));
    });
    await act(async () => finish(await originalResponse()));
    expect(shadow.querySelector('[role="dialog"]')).toBeNull();
    expect(shadow.textContent).not.toContain("Private reviewer text");
    await reauthenticate();
    expect(shadow.querySelector('[role="dialog"]')).toBeNull();
  } finally { exportResponse = originalResponse; }
});

test("an exported reply a coding agent wrote keeps that mark, in Markdown and JSON", async () => {
  const originalResponse = exportResponse;
  exportResponse = async () => ({
    projectName: "Pilot",
    thread: { _id: "thread", status: "open", tags: [], anchor, location: null, hasCapture: false },
    page: [
      { _id: "message", author: "Dana", body: "Align the button", createdAt: 1, editedAt: null, revision: "v1" },
      { _id: "agent", author: "Dana", body: "Aligned in abc123; please check", createdAt: 2, editedAt: null, revision: "abc123", via: "agent" },
    ],
    isDone: true,
    continueCursor: "",
  });
  try {
    const shadow = await mount();
    await prepareExport(shadow);
    const preview = () => shadow.querySelector('pre[aria-label="Preview"]')?.textContent ?? "";
    expect(preview()).toContain("**Dana** via coding agent, 1970-01-01T00:00:00.002Z, revision abc123:");
    expect(preview()).toContain("**Dana**, 1970-01-01T00:00:00.001Z, revision v1:");
    await button(shadow, "JSON, for tools");
    const messages = JSON.parse(preview()).threads[0].messages as { via?: string }[];
    expect(messages.map((message) => message.via ?? null)).toEqual([null, "agent"]);
  } finally {
    exportResponse = originalResponse;
  }
});

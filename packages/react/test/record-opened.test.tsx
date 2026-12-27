import { afterEach, expect, test } from "bun:test";
import type { Deployment } from "../src/deployment.ts";
import { createAppHarness, TEST_SIGN_IN_URL } from "./app-harness.tsx";
import type { FakeBackend } from "./fake-transport.tsx";

const harness = createAppHarness();
afterEach(harness.cleanup);

function backend(overrides: Partial<FakeBackend> = {}): FakeBackend {
  return {
    project: { _id: "project", name: "Pilot", tags: [], createdAt: 1, reviewUrl: null, isOwner: false },
    threads: [],
    calls: [],
    ...overrides,
  };
}

/** Each test uses its own backend address: what this page load already recorded stays recorded. */
let backends = 0;
function deployment(addressLists: boolean): Deployment {
  backends++;
  return { backendUrl: `https://backend-${backends}.convex.cloud`, siteUrl: `https://backend-${backends}.convex.site`, signInUrl: TEST_SIGN_IN_URL, transport: "convex", signIn: null, addressLists };
}

function mount(backend: FakeBackend, deployment: Deployment, { signedIn = true } = {}) {
  return harness.mount({ backend, deployment, signedIn, usePathScreen: true, frames: 1, frameDelayMs: 0 });
}

const recorded = (data: FakeBackend) => data.calls!.filter((call) => call.name === "recordProjectOpened").map((call) => call.args);

test("opening a project does not call recordProjectOpened (extension discovery is org-members-only)", async () => {
  const data = backend();
  const app = await mount(data, deployment(true));
  await app.rerender({ backend: data, props: { projectId: "other" } });
  expect(recorded(data)).toEqual([]);
});

test("loading with a project tells a backend that records connections, before anyone signs in; others are never asked", async () => {
  const original = globalThis.fetch;
  const asked: [string, unknown][] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    asked.push([String(input), init?.body]);
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  try {
    const older = await mount(backend(), deployment(true), { signedIn: false });
    expect(asked).toEqual([]);
    await older.unmount();
    const using = { ...deployment(true), connections: true };
    const app = await mount(backend(), using, { signedIn: false });
    await app.rerender({ backend: backend() });
    expect(asked).toEqual([[`${using.siteUrl}/critiqs/connected`, "project"]]);
  } finally {
    globalThis.fetch = original;
  }
});

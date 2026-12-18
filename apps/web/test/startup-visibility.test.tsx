import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act } from "react";
import type { ProjectInfo } from "@critiqs/core";
import { CritiqsRequestError, type PanelOptions } from "../src/shared.ts";
import { type ReviewHost, ReviewHostContext, ReviewPage } from "../src/ui/ReviewPage.tsx";
import { SetupPage } from "../src/ui/SetupPage.tsx";
import { fakeAuth, fakeBackend, render } from "./render.tsx";

function sampleProject(overrides: Partial<ProjectInfo> = {}): ProjectInfo {
  return {
    _id: "p_1234567890abcdef1234567890abcdef",
    name: "Pilot",
    tags: ["Bug"],
    createdAt: 1,
    reviewUrl: "https://proto.example",
    isOwner: true,
    reviewAccess: "anyone",
    startupVisibility: "remember",
    ...overrides,
  };
}

const sendNotFound = { status: "error" as const, code: "not-found" as const, message: "Not found" };

const sampleProjectSetup = {
  status: "ready" as const,
  data: {
    projectId: "p_1234567890abcdef1234567890abcdef",
    projectName: "Pilot",
    address: "https://proto.example",
    stack: null,
    installCommands: null,
  },
};

const realContentWindow = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "contentWindow");
const fakeFrameWindow = { postMessage: () => {} };

beforeEach(() => {
  Object.defineProperty(HTMLIFrameElement.prototype, "contentWindow", { configurable: true, get: () => fakeFrameWindow });
});

afterEach(async () => {
  if (realContentWindow !== undefined) Object.defineProperty(HTMLIFrameElement.prototype, "contentWindow", realContentWindow);
});

describe("apps/web startup visibility setting", () => {
  test("SetupPage shows Startup visibility control with shortcut hint to project owners and saves via setStartupVisibility", async () => {
    const project = sampleProject({ isOwner: true, startupVisibility: "remember" });
    const backend = fakeBackend({
      startupVisibility: true,
      project,
      sendSetup: sendNotFound,
      projectSetupState: sampleProjectSetup,
    });
    const container = await render(<SetupPage id={project._id} />, { backend, auth: fakeAuth() });

    const heading = container.querySelector("section.setup-setting h2");
    expect(heading?.textContent).toBe("Startup visibility");
    expect(container.querySelector("section.setup-setting .note")?.textContent).toContain("⌘\\");
    expect(container.querySelector("section.setup-setting .note")?.textContent).toContain("Ctrl+\\");

    const trigger = container.querySelector<HTMLButtonElement>("section.setup-setting .ds-select")!;
    expect(trigger.textContent).toContain("Remember last state");

    await act(async () => trigger.click());
    const options = [...container.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitemradio"]')];
    expect(options.map((el) => el.textContent?.replace(/^✓\s*/, ""))).toEqual([
      "Remember last stateEach person's last show/hide state",
      "Always visibleShown on every page load",
      "Always hiddenNothing shown until ⌘\\ or Ctrl+\\",
    ]);

    await act(async () => options[2]!.click());
    expect(backend.calls).toContainEqual({
      name: "setStartupVisibility",
      args: [project._id, "hidden"],
    });
    expect(container.querySelector('[role="status"]')?.textContent).toContain("Always hidden");
  });

  test("SetupPage hides Startup visibility control for non-owners or backends without startupVisibility", async () => {
    const memberProject = sampleProject({ isOwner: false, startupVisibility: "hidden" });
    const backendMember = fakeBackend({
      startupVisibility: true,
      project: memberProject,
      sendSetup: sendNotFound,
      projectSetupState: sampleProjectSetup,
    });
    const memberContainer = await render(<SetupPage id={memberProject._id} />, { backend: backendMember, auth: fakeAuth() });
    expect(memberContainer.querySelector("section.setup-setting")).toBeNull();

    const ownerProject = sampleProject({ isOwner: true, startupVisibility: undefined });
    const backendOld = fakeBackend({
      startupVisibility: false,
      project: ownerProject,
      sendSetup: sendNotFound,
      projectSetupState: sampleProjectSetup,
    });
    const oldContainer = await render(<SetupPage id={ownerProject._id} />, { backend: backendOld, auth: fakeAuth() });
    expect(oldContainer.querySelector("section.setup-setting")).toBeNull();
  });

  test("SetupPage reports an error alert when setStartupVisibility fails", async () => {
    const project = sampleProject({ isOwner: true, startupVisibility: "remember" });
    const backend = fakeBackend({
      startupVisibility: true,
      project,
      sendSetup: sendNotFound,
      projectSetupState: sampleProjectSetup,
      setStartupVisibility: async () => {
        throw new CritiqsRequestError("forbidden", "Only owners can update this.");
      },
    });
    const container = await render(<SetupPage id={project._id} />, { backend, auth: fakeAuth() });
    const trigger = container.querySelector<HTMLButtonElement>("section.setup-setting .ds-select")!;
    await act(async () => trigger.click());
    const hiddenOption = [...container.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitemradio"]')].find((el) =>
      el.textContent?.includes("Always hidden"),
    )!;
    await act(async () => hiddenOption.click());
    expect(container.querySelector('section.setup-setting [role="alert"]')?.textContent).toContain("Only owners can update this.");
  });

  test("ReviewPage forwards public startupVisibility and hashed review-link scope to mounted panel when signed out", async () => {
    const linkKey = "abcdefghijklmnopqrstuvwxyz".replace(/[0189]/g, "a");
    let capturedOptions: PanelOptions | null = null;
    const host: ReviewHost = {
      deployment: {
        backendUrl: "https://backend.convex.cloud",
        siteUrl: "https://backend.convex.site",
        signInUrl: "https://backend.convex.site",
        transport: "convex",
        signIn: null,
        startupVisibility: true,
      },
      session: {
        subscribe: () => () => {},
        getSnapshot: () => ({ reviewer: null }),
        signIn: async () => {},
        signOut: async () => {},
        setDisplayName: async () => true,
        fetchAccessToken: async () => null,
        acceptPanelSignIn: () => {},
      },
      mountPanel: async () => (_container, options) => {
        capturedOptions = options;
        return { ready: Promise.resolve(), update: () => {}, destroy: () => {} };
      },
      extensionUrl: null,
      framePolicy: async () => "frame-src https://*.review.example",
    };
    const backend = fakeBackend({
      startupVisibility: true,
      openReviewLink: async () => ({
        kind: "ready" as const,
        entry: {
          origin: "https://v-aaaaaaaaaaaaaaaaaaaaaaaaaa.review.example",
          path: "/",
          leaseId: "lease-1",
          renewalSecret: "secret-1",
          expiresAt: Date.now() + 60_000,
          renewEveryMs: 30_000,
        },
        projectId: null,
        projectName: null,
        startupVisibility: "hidden" as const,
        source: { kind: "site" as const, origin: "https://proto.example" },
      }),
    });
    await render(
      <ReviewHostContext.Provider value={host}>
        <ReviewPage linkKey={linkKey} />
      </ReviewHostContext.Provider>,
      { backend, auth: fakeAuth(null) },
    );
    for (let i = 0; i < 4; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(capturedOptions).not.toBeNull();
    expect(capturedOptions!.review?.startupVisibility).toBe("hidden");
    expect(capturedOptions!.review?.visibilityScope).toMatch(/^review-link:[0-9a-f]{16}$/);
    expect(capturedOptions!.review?.visibilityScope).not.toContain(linkKey);
  });
});

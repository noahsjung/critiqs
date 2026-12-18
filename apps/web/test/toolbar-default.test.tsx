import { describe, expect, test } from "bun:test";
import { STACKS, type ProjectInfo } from "@critiqs/core";
import { act } from "react";
import { resolveBackend, type SetupInfo } from "../src/backend.ts";
import { SetupView } from "../src/ui/SetupPage.tsx";
import { ReviewHostContext, ReviewPage, type ReviewHost } from "../src/ui/ReviewPage.tsx";
import { fakeAuth, fakeBackend, render, text } from "./render.tsx";
import type { PanelOptions } from "../src/shared.ts";

const frameWindows = new WeakMap<HTMLIFrameElement, { postMessage(): void }>();
Object.defineProperty(HTMLIFrameElement.prototype, "contentWindow", {
  configurable: true,
  get(this: HTMLIFrameElement) {
    if (!frameWindows.has(this)) frameWindows.set(this, { postMessage() {} });
    return frameWindows.get(this);
  },
});

const PROJECT_ID = "n579b6w6641phdvxeymddfn1zd8jwjxw";
const SETUP: SetupInfo = {
  projectId: PROJECT_ID,
  projectName: "Acme prototype",
  address: "https://acme-proto.vercel.app/",
  stack: STACKS.find((stack) => stack.id === "next")!,
  installCommands: ["npm install critiqs-react", `npx critiqs init ${PROJECT_ID}`],
  inviterName: null,
};
const PROJECT: ProjectInfo = {
  _id: PROJECT_ID,
  name: "Acme prototype",
  tags: ["Bug"],
  createdAt: 1,
  reviewUrl: "https://acme-proto.vercel.app/",
  isOwner: true,
  reviewAccess: "organization",
  toolbarDefault: "remember",
};

describe("apps/web toolbar default setting", () => {
  test("resolveBackend reads toolbarDefault capability from /critiqs/config", async () => {
    const fetchWith = (extra: Record<string, unknown>) =>
      (async () =>
        Response.json({
          signInUrl: "https://backend.convex.site",
          protocol: 5,
          ...extra,
        })) as unknown as typeof fetch;

    expect((await resolveBackend("https://backend.convex.cloud", fetchWith({ toolbarDefault: true }))).toolbarDefault).toBe(true);
    expect((await resolveBackend("https://backend.convex.cloud", fetchWith({}))).toolbarDefault).toBe(false);
    expect((await resolveBackend("https://backend.convex.cloud", fetchWith({ toolbarDefault: "yes" }))).toolbarDefault).toBe(false);
  });

  test("SetupPage shows Toolbar startup control to owners, saves immediately, and hides for non-owners or older backends", async () => {
    const backend = fakeBackend({ toolbarDefault: true, project: PROJECT });
    const page = await render(<SetupView state={{ status: "ready", data: SETUP }} email="dana@acme.com" onSignOut={() => {}} />, { backend });

    const section = page.querySelector<HTMLElement>(".setup-setting")!;
    expect(section).not.toBeNull();
    expect(section.querySelector("h2")?.textContent).toBe("Toolbar startup");
    const select = section.querySelector<HTMLButtonElement>(".ds-select")!;
    expect(select.textContent).toBe("Remember last state");

    await act(async () => select.click());
    const collapsed = [...page.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((el) => el.textContent?.includes("Always closed"))!;
    await act(async () => collapsed.click());

    expect(backend.calls).toContainEqual({ name: "setToolbarDefault", args: [PROJECT_ID, "collapsed"] });
    expect(text(section)).toContain("Saved. Default toolbar startup is now Always closed.");

    // Non-owner does not see the control.
    const nonOwner = await render(<SetupView state={{ status: "ready", data: SETUP }} email="lee@acme.com" onSignOut={() => {}} />, {
      backend: fakeBackend({ toolbarDefault: true, project: { ...PROJECT, isOwner: false } }),
    });
    expect(nonOwner.querySelector(".setup-setting")).toBeNull();

    // Older backend (toolbarDefault: false) does not show the control.
    const older = await render(<SetupView state={{ status: "ready", data: SETUP }} email="dana@acme.com" onSignOut={() => {}} />, {
      backend: fakeBackend({ toolbarDefault: false, project: PROJECT }),
    });
    expect(older.querySelector(".setup-setting")).toBeNull();
  });

  test("SetupPage reports an error when setToolbarDefault fails", async () => {
    const backend = fakeBackend({
      toolbarDefault: true,
      project: PROJECT,
      setToolbarDefault: async () => {
        throw new Error("Network failure");
      },
    });
    const page = await render(<SetupView state={{ status: "ready", data: SETUP }} email="dana@acme.com" onSignOut={() => {}} />, { backend });
    const select = page.querySelector<HTMLButtonElement>(".setup-setting .ds-select")!;
    await act(async () => select.click());
    const open = [...page.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((el) => el.textContent?.includes("Always open"))!;
    await act(async () => open.click());
    expect(page.querySelector(".setup-setting .error")?.textContent).toContain("couldn't be saved");
  });

  test("ReviewPage forwards public toolbarDefault and review-link scope to mounted panel when signed out", async () => {
    const linkKey = "abcdefghijklmnopqrstuvwxyz".replace(/[0189]/g, "a");
    let capturedOptions: PanelOptions | null = null;
    const host: ReviewHost = {
      deployment: {
        backendUrl: "https://backend.convex.cloud",
        siteUrl: "https://backend.convex.site",
        signInUrl: "https://backend.convex.site",
        transport: "convex",
        signIn: null,
        toolbarDefault: true,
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
      toolbarDefault: true,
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
        toolbarDefault: "collapsed" as const,
        source: { kind: "site" as const, origin: "https://proto.example" },
      }),
    });
    await render(
      <ReviewHostContext.Provider value={host}>
        <ReviewPage linkKey={linkKey} />
      </ReviewHostContext.Provider>,
      { backend, auth: fakeAuth(null) },
    );
    // Let framePolicy + openReviewLink + mountPanel promises settle.
    for (let i = 0; i < 4; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(capturedOptions).not.toBeNull();
    expect(capturedOptions!.review?.toolbarDefault).toBe("collapsed");
    expect(capturedOptions!.review?.toolbarScope).toMatch(/^review-link:[0-9a-f]{16}$/);
    expect(capturedOptions!.review?.toolbarScope).not.toContain(linkKey);
  });
});

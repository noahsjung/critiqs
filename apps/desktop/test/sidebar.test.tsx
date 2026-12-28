import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { OrganizationSummary } from "@critiqs/core";
import { Sidebar } from "../src/renderer/components/Sidebar.tsx";
import type { DesktopSlotContext } from "../src/shared/slots.ts";
import type { DesktopAuthState, PreviewState, UnifiedProject } from "../src/shared/types.ts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root !== null) {
    act(() => root!.unmount());
    root = null;
  }
  container?.remove();
  container = null;
});

const SIGNED_IN: DesktopAuthState = {
  status: "signed-in",
  encryptionAvailable: true,
  reviewer: { id: "u1", name: "Noah Jung", email: "noah@example.com", pictureUrl: null },
  sessionEndsAt: Date.now() + 60_000,
  persisted: true,
};

const SIGNED_OUT: DesktopAuthState = {
  status: "signed-out",
  encryptionAvailable: true,
  error: null,
};

const BASE_PREVIEW: PreviewState = {
  url: "",
  title: "",
  loading: false,
  canGoBack: false,
  canGoForward: false,
  viewport: "fit",
  visible: true,
  devToolsOpen: false,
  allowSelfSignedLocal: false,
  overlayStatus: "inactive",
  overlayError: null,
  certificateErrorUrl: null,
  lastError: null,
};

const ORGS: OrganizationSummary[] = [
  { id: "org_a", name: "Acme", role: "admin", plan: "Pro", home: true },
  { id: "org_b", name: "Studio", role: "member", plan: "Free" },
];

const PROJECTS: UnifiedProject[] = [
  {
    id: "cloud_1",
    source: "cloud",
    name: "Billing Console",
    organization: { id: "org_a", name: "Acme" },
    reviewUrl: "https://billing.acme.example",
    previewUrl: null,
    localFolderPath: "/home/dev/billing-web",
    devCommand: "bun run dev",
    framework: "nextjs",
    doctorStatus: "healthy",
    isOwner: true,
    lastActivityAt: 1000,
    activity: { open: 3, unread: 1, partial: false },
    thumbnailUrl: null,
  },
  {
    id: "cloud_2",
    source: "cloud",
    name: "Portfolio",
    organization: { id: "org_b", name: "Studio" },
    reviewUrl: "https://portfolio.studio.example",
    previewUrl: null,
    localFolderPath: null,
    devCommand: null,
    framework: "vite",
    doctorStatus: "unknown",
    isOwner: false,
    lastActivityAt: 2000,
    activity: { open: 0, unread: 0, partial: false },
    thumbnailUrl: null,
  },
  {
    id: "local_1",
    source: "local",
    name: "Prototype Sandbox",
    organization: null,
    reviewUrl: null,
    previewUrl: "http://localhost:5173",
    localFolderPath: "C:\\src\\proto-sandbox",
    devCommand: "npm run dev",
    framework: "vite",
    doctorStatus: "unknown",
    isOwner: true,
    lastActivityAt: 3000,
    activity: { open: 2, unread: 2, partial: false },
    thumbnailUrl: null,
  },
];

function makeSlotContext(auth: DesktopAuthState): DesktopSlotContext {
  return {
    auth,
    environment: null,
    projects: PROJECTS,
    activeProject: PROJECTS[0]!,
    preview: BASE_PREVIEW,
    extensions: {
      invoke: async <TResult,>() => undefined as TResult,
      subscribe: () => () => {},
    },
    openPreviewUrl: () => {},
    selectProject: () => {},
    openLinkFolderDialog: () => {},
    openCreateLocalProjectDialog: () => {},
    openSignInDialog: () => {},
    setOverlayModalOpen: () => {},
  };
}

function mount(ui: React.ReactNode): HTMLDivElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(ui);
  });
  return container;
}

describe("Sidebar", () => {
  test("renders unified Cloud and Local SQLite projects with org groups, activity, and folder basenames", () => {
    const selectedIds: string[] = [];
    const el = mount(
      <Sidebar
        auth={SIGNED_IN}
        projects={PROJECTS}
        organizations={ORGS}
        selectedProjectId="cloud_1"
        cloudLoading={false}
        cloudError={null}
        slotContext={makeSlotContext(SIGNED_IN)}
        onSelectProject={(id) => selectedIds.push(id)}
        onOpenSignIn={() => {}}
        onSignOut={() => {}}
        onOpenCreateLocal={() => {}}
        onOpenLinkFolder={() => {}}
        onDeleteLocalProject={() => {}}
      />,
    );

    expect(el.textContent).toContain("Acme");
    expect(el.textContent).toContain("Studio");
    expect(el.textContent).toContain("Billing Console");
    expect(el.textContent).toContain("3 open · 1 unread");
    expect(el.textContent).toContain("billing-web");
    expect(el.textContent).toContain("Portfolio");
    expect(el.textContent).toContain("Prototype Sandbox");
    expect(el.textContent).toContain("proto-sandbox");
    expect(el.textContent).toContain("Local");
    expect(el.textContent).toContain("2 open · 2 unread");

    const cloudRow = el.querySelector('[data-project-id="cloud_1"]');
    expect(cloudRow?.getAttribute("data-selected")).toBe("true");

    const localBtn = el.querySelector<HTMLButtonElement>('[data-project-id="local_1"] button.workspace-row-name');
    act(() => localBtn!.click());
    expect(selectedIds).toEqual(["local_1"]);

    const account = el.querySelector('[data-testid="sidebar-account"]');
    expect(account?.textContent).toContain("Noah Jung");
    expect(account?.textContent).toContain("noah@example.com");
  });

  test("filters projects by search text and organization selector", () => {
    const el = mount(
      <Sidebar
        auth={SIGNED_IN}
        projects={PROJECTS}
        organizations={ORGS}
        selectedProjectId={null}
        cloudLoading={false}
        cloudError={null}
        slotContext={makeSlotContext(SIGNED_IN)}
        onSelectProject={() => {}}
        onOpenSignIn={() => {}}
        onSignOut={() => {}}
        onOpenCreateLocal={() => {}}
        onOpenLinkFolder={() => {}}
        onDeleteLocalProject={() => {}}
      />,
    );

    const orgSelect = el.querySelector<HTMLSelectElement>('select[aria-label="Organization"]')!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
      setter.call(orgSelect, "org_b");
      orgSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(el.querySelector('[data-project-id="cloud_1"]')).toBeNull();
    expect(el.querySelector('[data-project-id="cloud_2"]')).not.toBeNull();
    expect(el.querySelector('[data-project-id="local_1"]')).not.toBeNull();

    const searchInput = el.querySelector<HTMLInputElement>('input[aria-label="Search projects"]')!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(searchInput, "sandbox");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(el.querySelector('[data-project-id="cloud_2"]')).toBeNull();
    expect(el.querySelector('[data-project-id="local_1"]')).not.toBeNull();
  });

  test("shows sign-in call to action when signed out and opens sign-in flow", () => {
    let signInClicks = 0;
    const el = mount(
      <Sidebar
        auth={SIGNED_OUT}
        projects={PROJECTS.filter((project) => project.source === "local")}
        organizations={[]}
        selectedProjectId={null}
        cloudLoading={false}
        cloudError={null}
        slotContext={makeSlotContext(SIGNED_OUT)}
        onSelectProject={() => {}}
        onOpenSignIn={() => {
          signInClicks += 1;
        }}
        onSignOut={() => {}}
        onOpenCreateLocal={() => {}}
        onOpenLinkFolder={() => {}}
        onDeleteLocalProject={() => {}}
      />,
    );

    const signInButtons = Array.from(el.querySelectorAll("button")).filter((button) =>
      button.textContent?.includes("Sign in to Critiqs Cloud"),
    );
    expect(signInButtons.length).toBeGreaterThanOrEqual(1);
    act(() => signInButtons[0]!.click());
    expect(signInClicks).toBe(1);
    expect(el.querySelector('[data-testid="sidebar-account"]')).toBeNull();
  });

  test("account menu triggers sign out", () => {
    let signOutClicks = 0;
    const el = mount(
      <Sidebar
        auth={SIGNED_IN}
        projects={PROJECTS}
        organizations={ORGS}
        selectedProjectId={null}
        cloudLoading={false}
        cloudError={null}
        slotContext={makeSlotContext(SIGNED_IN)}
        onSelectProject={() => {}}
        onOpenSignIn={() => {}}
        onSignOut={() => {
          signOutClicks += 1;
        }}
        onOpenCreateLocal={() => {}}
        onOpenLinkFolder={() => {}}
        onDeleteLocalProject={() => {}}
      />,
    );

    const menuButton = el.querySelector<HTMLButtonElement>('button[aria-label="Account menu"]')!;
    act(() => menuButton.click());
    const signOutItem = Array.from(el.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find((item) =>
      item.textContent?.includes("Sign out"),
    )!;
    act(() => signOutItem.click());
    expect(signOutClicks).toBe(1);
  });
});

import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DeviceSignInView } from "../src/renderer/components/DeviceSignInView.tsx";
import type { DesktopAuthState } from "../src/shared/types.ts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | null = null;
let container: HTMLDivElement | null = null;
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");

afterEach(() => {
  if (root !== null) {
    act(() => root!.unmount());
    root = null;
  }
  container?.remove();
  container = null;
  if (originalClipboard !== undefined) {
    Object.defineProperty(navigator, "clipboard", originalClipboard);
  }
});

function mount(ui: React.ReactNode): HTMLDivElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(ui);
  });
  return container;
}

describe("DeviceSignInView", () => {
  test("displays signed-out error and keychain-unavailable caution note", () => {
    let starts = 0;
    const auth: DesktopAuthState = {
      status: "signed-out",
      encryptionAvailable: false,
      error: "Code expired. Try again.",
    };
    const el = mount(
      <DeviceSignInView
        auth={auth}
        onStart={() => {
          starts += 1;
        }}
        onCancel={() => {}}
        onOpenApprovalUrl={() => {}}
        onClose={() => {}}
      />,
    );

    expect(el.querySelector('[role="alert"]')?.textContent).toContain("Code expired");
    expect(el.textContent).toContain("kept in memory only");
    const startBtn = Array.from(el.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Start sign-in"),
    )!;
    act(() => startBtn.click());
    expect(starts).toBe(1);
  });

  test("displays user code, copies code, opens approval page, and cancels", async () => {
    const copied: string[] = [];
    const opened: string[] = [];
    let cancelled = 0;

    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copied.push(text);
        },
      },
    });

    const auth: DesktopAuthState = {
      status: "awaiting-approval",
      encryptionAvailable: true,
      prompt: {
        userCode: "ABCD-EFGH",
        verificationUrl: "https://auth.example.com/auth/device",
        expiresAt: Date.now() + 125_000,
        backendOrigin: "https://backend.example.com",
        siteOrigin: "https://site.example.com",
      },
    };
    const el = mount(
      <DeviceSignInView
        auth={auth}
        onStart={() => {}}
        onCancel={() => {
          cancelled += 1;
        }}
        onOpenApprovalUrl={(url) => opened.push(url)}
        onClose={() => {}}
      />,
    );

    expect(el.querySelector('[data-testid="device-user-code"]')?.textContent).toBe("ABCD-EFGH");
    expect(el.textContent).toContain("https://auth.example.com/auth/device");
    expect(el.textContent).toContain("expires in");

    const copyBtn = el.querySelector<HTMLButtonElement>('button[aria-label="Copy sign-in code"]')!;
    await act(async () => {
      copyBtn.click();
      await Promise.resolve();
    });
    expect(copied).toEqual(["ABCD-EFGH"]);
    expect(copyBtn.textContent).toContain("Copied");

    const openBtn = Array.from(el.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Open approval page"),
    )!;
    act(() => openBtn.click());
    expect(opened).toEqual(["https://auth.example.com/auth/device"]);

    const cancelBtn = Array.from(el.querySelectorAll("button")).find((button) =>
      button.textContent?.trim() === "Cancel",
    )!;
    act(() => cancelBtn.click());
    expect(cancelled).toBe(1);
  });

  test("shows signed-in confirmation and invokes Done", () => {
    let closed = 0;
    const auth: DesktopAuthState = {
      status: "signed-in",
      encryptionAvailable: true,
      reviewer: { id: "u1", name: "Dana Park", email: "dana@example.com", pictureUrl: null },
      sessionEndsAt: Date.now() + 60_000,
      persisted: true,
    };
    const el = mount(
      <DeviceSignInView
        auth={auth}
        onStart={() => {}}
        onCancel={() => {}}
        onOpenApprovalUrl={() => {}}
        onClose={() => {
          closed += 1;
        }}
      />,
    );

    expect(el.textContent).toContain("Dana Park");
    expect(el.textContent).toContain("dana@example.com");
    const doneBtn = Array.from(el.querySelectorAll("button")).find((button) =>
      button.textContent?.trim() === "Done",
    )!;
    act(() => doneBtn.click());
    expect(closed).toBe(1);
  });
});

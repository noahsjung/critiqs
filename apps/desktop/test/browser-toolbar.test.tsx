import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BrowserToolbar } from "../src/renderer/components/BrowserToolbar.tsx";
import type { OverlayStatus, PreviewState, ViewportPresetId } from "../src/shared/types.ts";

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

function makePreview(overrides: Partial<PreviewState> = {}): PreviewState {
  return {
    url: "http://localhost:5173/",
    title: "Demo",
    loading: false,
    canGoBack: true,
    canGoForward: false,
    viewport: "fit",
    visible: true,
    devToolsOpen: false,
    allowSelfSignedLocal: false,
    overlayStatus: "active",
    overlayError: null,
    certificateErrorUrl: null,
    lastError: null,
    ...overrides,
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

describe("BrowserToolbar", () => {
  test("switches viewport presets for Mobile (390px), Tablet (768px), Desktop (1440px), and Fit", () => {
    const chosen: ViewportPresetId[] = [];
    const el = mount(
      <BrowserToolbar
        preview={makePreview({ viewport: "tablet" })}
        sidebarOpen
        onToggleSidebar={() => {}}
        onBack={() => {}}
        onForward={() => {}}
        onReload={() => {}}
        onNavigate={() => {}}
        onSetViewport={(preset) => chosen.push(preset)}
        onToggleOverlay={() => {}}
        onToggleSelfSignedLocal={() => {}}
        onToggleDevTools={() => {}}
        onOpenExternal={() => {}}
      />,
    );

    const mobile = el.querySelector<HTMLButtonElement>('button[data-viewport="mobile"]')!;
    const tablet = el.querySelector<HTMLButtonElement>('button[data-viewport="tablet"]')!;
    const desktop = el.querySelector<HTMLButtonElement>('button[data-viewport="desktop"]')!;
    const fit = el.querySelector<HTMLButtonElement>('button[data-viewport="fit"]')!;

    expect(mobile.getAttribute("aria-label")).toContain("390px");
    expect(tablet.getAttribute("aria-label")).toContain("768px");
    expect(tablet.getAttribute("aria-pressed")).toBe("true");
    expect(desktop.getAttribute("aria-label")).toContain("1440px");
    expect(fit.getAttribute("aria-pressed")).toBe("false");

    act(() => mobile.click());
    act(() => desktop.click());
    act(() => fit.click());
    expect(chosen).toEqual(["mobile", "desktop", "fit"]);
  });

  test("normalizes URL submissions, flags invalid URLs, and invokes External Browser fallback", () => {
    const navigated: string[] = [];
    const externals: string[] = [];
    const el = mount(
      <BrowserToolbar
        preview={makePreview({ url: "http://localhost:3000/" })}
        sidebarOpen
        onToggleSidebar={() => {}}
        onBack={() => {}}
        onForward={() => {}}
        onReload={() => {}}
        onNavigate={(url) => navigated.push(url)}
        onSetViewport={() => {}}
        onToggleOverlay={() => {}}
        onToggleSelfSignedLocal={() => {}}
        onToggleDevTools={() => {}}
        onOpenExternal={(url) => externals.push(url)}
      />,
    );

    const input = el.querySelector<HTMLInputElement>('input[aria-label="Preview URL"]')!;
    const form = input.closest("form")!;

    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "localhost:5173/docs");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(navigated).toEqual(["http://localhost:5173/docs"]);

    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "not a url");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(navigated.length).toBe(1);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain("valid http:// or https://");

    const externalBtn = el.querySelector<HTMLButtonElement>('button[aria-label="Open in External Browser"]')!;
    act(() => externalBtn.click());
    expect(externals).toEqual(["http://localhost:3000/"]);
  });

  test("renders overlay status pills accurately and disables double-mount toggle when built-in", () => {
    const cases: { status: OverlayStatus; label: string; disabled: boolean; error?: string | null }[] = [
      { status: "active", label: "Overlay active", disabled: false },
      { status: "built-in", label: "Built-in Critiqs", disabled: true },
      { status: "hidden", label: "Overlay hidden", disabled: false },
      { status: "error", label: "Overlay error", disabled: false, error: "Preload failed" },
      { status: "loading", label: "Loading overlay…", disabled: true },
      { status: "inactive", label: "Overlay off", disabled: true },
    ];

    for (const item of cases) {
      let toggled = 0;
      const el = mount(
        <BrowserToolbar
          preview={makePreview({ overlayStatus: item.status, overlayError: item.error ?? null })}
          sidebarOpen
          onToggleSidebar={() => {}}
          onBack={() => {}}
          onForward={() => {}}
          onReload={() => {}}
          onNavigate={() => {}}
          onSetViewport={() => {}}
          onToggleOverlay={() => {
            toggled += 1;
          }}
          onToggleSelfSignedLocal={() => {}}
          onToggleDevTools={() => {}}
          onOpenExternal={() => {}}
        />,
      );

      const pill = el.querySelector<HTMLButtonElement>('[data-testid="overlay-status"]')!;
      expect(pill.textContent).toContain(item.label);
      expect(pill.disabled).toBe(item.disabled);
      if (item.error) {
        expect(pill.getAttribute("title")).toBe(item.error);
      }
      act(() => pill.click());
      expect(toggled).toBe(item.disabled ? 0 : 1);

      act(() => root!.unmount());
      root = null;
      container!.remove();
      container = null;
    }
  });

  test("highlights Local HTTPS shield button on certificate errors and toggles self-signed flag", () => {
    let httpsToggled = 0;
    let sidebarToggled = 0;
    let devToolsToggled = 0;
    const el = mount(
      <BrowserToolbar
        preview={makePreview({
          certificateErrorUrl: "https://localhost:8443/",
          allowSelfSignedLocal: false,
          devToolsOpen: true,
        })}
        sidebarOpen={false}
        onToggleSidebar={() => {
          sidebarToggled += 1;
        }}
        onBack={() => {}}
        onForward={() => {}}
        onReload={() => {}}
        onNavigate={() => {}}
        onSetViewport={() => {}}
        onToggleOverlay={() => {}}
        onToggleSelfSignedLocal={() => {
          httpsToggled += 1;
        }}
        onToggleDevTools={() => {
          devToolsToggled += 1;
        }}
        onOpenExternal={() => {}}
      />,
    );

    const shield = el.querySelector<HTMLButtonElement>('button[aria-label="Local HTTPS"]')!;
    expect(shield.className).toContain("caution");
    expect(shield.getAttribute("aria-pressed")).toBe("false");
    act(() => shield.click());
    expect(httpsToggled).toBe(1);

    const sidebarBtn = el.querySelector<HTMLButtonElement>('button[aria-label="Toggle sidebar"]')!;
    expect(sidebarBtn.getAttribute("aria-pressed")).toBe("false");
    act(() => sidebarBtn.click());
    expect(sidebarToggled).toBe(1);

    const devToolsBtn = el.querySelector<HTMLButtonElement>('button[aria-label="Toggle DevTools"]')!;
    expect(devToolsBtn.getAttribute("aria-pressed")).toBe("true");
    act(() => devToolsBtn.click());
    expect(devToolsToggled).toBe(1);
  });
});

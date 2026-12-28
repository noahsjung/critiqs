import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import {
  createCaptureSupplier,
  createLocalFetchInterceptor,
  installedCritiqs,
  type RunningDesktopOverlay,
  startDesktopOverlay,
} from "../src/preload/overlay-runtime.tsx";
import type { DesktopPreviewApi } from "../src/shared/ipc.ts";
import type { ActivePreviewTarget, DesktopAuthState, LocalFetchRequest, LocalFetchResponse, OverlayStatus } from "../src/shared/types.ts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SIGNED_OUT: DesktopAuthState = {
  status: "signed-out",
  encryptionAvailable: true,
  error: null,
};

const CLOUD_TARGET: ActivePreviewTarget = {
  mode: "cloud",
  projectId: "proj_123",
  backendUrl: "https://example.convex.cloud",
  signInUrl: "https://auth.example.com",
};

const TINY_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG_BASE64}`;

interface FakeBridge {
  api: DesktopPreviewApi;
  statuses: { status: OverlayStatus; error: string | null }[];
  signInRequests: number;
  emitTarget(target: ActivePreviewTarget): void;
  emitAuth(state: DesktopAuthState): void;
  emitToggle(): void;
}

function createFakeBridge(initialTarget: ActivePreviewTarget, initialAuth: DesktopAuthState = SIGNED_OUT): FakeBridge {
  const statuses: { status: OverlayStatus; error: string | null }[] = [];
  const targetListeners = new Set<(target: ActivePreviewTarget) => void>();
  const authListeners = new Set<(state: DesktopAuthState) => void>();
  const toggleListeners = new Set<() => void>();

  const bridge: FakeBridge = {
    statuses,
    signInRequests: 0,
    emitTarget(target) {
      for (const listener of [...targetListeners]) listener(target);
    },
    emitAuth(state) {
      for (const listener of [...authListeners]) listener(state);
    },
    emitToggle() {
      for (const listener of [...toggleListeners]) listener();
    },
    api: {
      getTarget: async () => initialTarget,
      getSession: async () => initialAuth,
      getToken: async () => null,
      requestSignIn: async () => {
        bridge.signInRequests += 1;
      },
      signOut: async () => undefined,
      setDisplayName: async () => true,
      capturePage: async () => TINY_PNG_DATA_URL,
      localFetch: async (): Promise<LocalFetchResponse> => ({
        status: 200,
        statusText: "OK",
        headers: { "content-type": "application/json" },
        bodyBase64: btoa("{}"),
      }),
      reportOverlayStatus: (status, error = null) => {
        statuses.push({ status, error: error ?? null });
      },
      onTargetChanged: (listener) => {
        targetListeners.add(listener);
        return () => void targetListeners.delete(listener);
      },
      onAuthChanged: (listener) => {
        authListeners.add(listener);
        return () => void authListeners.delete(listener);
      },
      onToggleOverlay: (listener) => {
        toggleListeners.add(listener);
        return () => void toggleListeners.delete(listener);
      },
    },
  };

  return bridge;
}

const originalAttachShadow = Element.prototype.attachShadow;
let capturedShadows: ShadowRoot[] = [];
let running: RunningDesktopOverlay | null = null;

function spyAttachShadow() {
  capturedShadows = [];
  Element.prototype.attachShadow = function (init: ShadowRootInit) {
    const root = originalAttachShadow.call(this, init);
    capturedShadows.push(root);
    return root;
  };
}

const flush = async () => {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

afterEach(async () => {
  await act(async () => {
    running?.stop();
  });
  running = null;
  Element.prototype.attachShadow = originalAttachShadow;
  capturedShadows = [];
  document.body.replaceChildren();
});

describe("preview overlay runtime", () => {
  test("mounts a closed shadow root on a clean page and blocks untrusted synthetic clicks", async () => {
    spyAttachShadow();
    const bridge = createFakeBridge(CLOUD_TARGET, SIGNED_OUT);

    await act(async () => {
      running = startDesktopOverlay(bridge.api, document, { painted: async () => undefined });
    });
    await flush();

    const host = document.body.querySelector("div[data-critiqs-host]");
    expect(host).not.toBe(null);
    expect(host?.shadowRoot).toBe(null);
    expect(capturedShadows.length).toBe(1);

    const shadow = capturedShadows[0]!;
    expect(shadow.mode).toBe("closed");
    expect(shadow.textContent?.includes("Sign in to comment")).toBe(true);
    expect(bridge.statuses.at(-1)).toEqual({ status: "active", error: null });

    const button = shadow.querySelector("button");
    expect(button).not.toBe(null);
    let sawUntrustedClick = false;
    button!.addEventListener("click", () => {
      sawUntrustedClick = true;
    });
    button!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(sawUntrustedClick).toBe(false);
    expect(bridge.signInRequests).toBe(0);
  });

  test("detects existing critiqs-app and foreign critiqs-root without double-mounting", async () => {
    spyAttachShadow();

    const appEl = document.createElement("critiqs-app");
    document.body.appendChild(appEl);
    expect(installedCritiqs(document, new Set())).toBe(true);

    const bridgeForApp = createFakeBridge(CLOUD_TARGET, SIGNED_OUT);
    await act(async () => {
      running = startDesktopOverlay(bridgeForApp.api, document);
    });
    expect(capturedShadows.length).toBe(0);
    expect(document.body.querySelector("div[data-critiqs-host]")).toBe(null);
    expect(bridgeForApp.statuses).toEqual([{ status: "built-in", error: null }]);

    running?.stop();
    document.body.replaceChildren();

    const rootEl = document.createElement("critiqs-root");
    document.body.appendChild(rootEl);
    expect(installedCritiqs(document, new Set([rootEl]))).toBe(false);
    expect(installedCritiqs(document, new Set())).toBe(true);

    const bridgeForRoot = createFakeBridge(CLOUD_TARGET, SIGNED_OUT);
    await act(async () => {
      running = startDesktopOverlay(bridgeForRoot.api, document);
    });
    expect(capturedShadows.length).toBe(0);
    expect(bridgeForRoot.statuses).toEqual([{ status: "built-in", error: null }]);
  });

  test("stands aside cleanly when critiqs-app is added later", async () => {
    spyAttachShadow();
    const bridge = createFakeBridge(CLOUD_TARGET, SIGNED_OUT);

    await act(async () => {
      running = startDesktopOverlay(bridge.api, document, { painted: async () => undefined });
    });
    await flush();

    expect(document.body.querySelector("div[data-critiqs-host]")).not.toBe(null);

    await act(async () => {
      document.body.appendChild(document.createElement("critiqs-app"));
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    expect(document.body.querySelector("div[data-critiqs-host]")).toBe(null);
    expect(bridge.statuses.at(-1)).toEqual({ status: "built-in", error: null });
  });

  test("supplyCapture conceals host during capture and decodes PNG data URL to Blob", async () => {
    const host = document.createElement("div");
    host.style.opacity = "0.75";
    document.body.appendChild(host);

    let opacityDuringCapture = "";
    const supplyCapture = createCaptureSupplier(
      host,
      async () => {
        opacityDuringCapture = host.style.getPropertyValue("opacity");
        return TINY_PNG_DATA_URL;
      },
      async () => undefined,
    );

    const blob = await supplyCapture();
    expect(opacityDuringCapture).toBe("0");
    expect(host.style.getPropertyValue("opacity")).toBe("0.75");
    expect(blob).not.toBe(null);
    expect(blob?.type).toBe("image/png");
    expect((blob?.size ?? 0) > 0).toBe(true);
    const bytes = new Uint8Array(await blob!.arrayBuffer());
    expect(Array.from(bytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  test("createLocalFetchInterceptor proxies matching prefix URLs and forwards others", async () => {
    const proxied: LocalFetchRequest[] = [];
    const fallbackUrls: string[] = [];

    const interceptor = createLocalFetchInterceptor(
      "http://127.0.0.1:4321/critiqs",
      async (request) => {
        proxied.push(request);
        return {
          status: 201,
          statusText: "Created",
          headers: { "content-type": "application/json" },
          bodyBase64: btoa(JSON.stringify({ ok: true })),
        };
      },
      (async (input: RequestInfo | URL) => {
        fallbackUrls.push(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
        return new Response("external", { status: 200 });
      }) as typeof fetch,
    );

    const localRes = await interceptor("http://127.0.0.1:4321/critiqs/api/threads?limit=5", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Critiqs-Request": "1" },
      body: JSON.stringify({ hello: "world" }),
    });
    expect(localRes.status).toBe(201);
    expect(await localRes.json()).toEqual({ ok: true });
    expect(proxied).toEqual([
      {
        method: "POST",
        pathAndQuery: "/critiqs/api/threads?limit=5",
        headers: {
          "content-type": "application/json",
          "x-critiqs-request": "1",
        },
        body: JSON.stringify({ hello: "world" }),
      },
    ]);

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const uploadRes = await interceptor("http://127.0.0.1:4321/critiqs/upload?projectId=p_1", {
      method: "POST",
      headers: { "Content-Type": "image/png", "X-Critiqs-Request": "1" },
      body: new Blob([pngBytes], { type: "image/png" }),
    });
    expect(uploadRes.status).toBe(201);
    expect(proxied[1]?.pathAndQuery).toBe("/critiqs/upload?projectId=p_1");
    expect(proxied[1]?.body).toBe(null);
    expect(Buffer.from(proxied[1]?.bodyBase64 ?? "", "base64").equals(Buffer.from(pngBytes))).toBe(true);

    const otherPathRes = await interceptor("http://127.0.0.1:4321/critiqs-other/api");
    expect(await otherPathRes.text()).toBe("external");

    const otherOriginRes = await interceptor("https://example.com/api/threads");
    expect(await otherOriginRes.text()).toBe("external");

    expect(fallbackUrls).toEqual([
      "http://127.0.0.1:4321/critiqs-other/api",
      "https://example.com/api/threads",
    ]);
  });

  test("restores globalThis.fetch when leaving local mode or stopping", async () => {
    spyAttachShadow();
    const originalFetch = globalThis.fetch;
    const bridge = createFakeBridge(
      { mode: "local", projectId: "p_0123456789abcdef0123456789abcdef", localServerUrl: "http://127.0.0.1:4567" },
      SIGNED_OUT,
    );

    await act(async () => {
      running = startDesktopOverlay(bridge.api, document, { painted: async () => undefined });
    });
    await flush();

    expect(globalThis.fetch).not.toBe(originalFetch);

    await act(async () => {
      bridge.emitTarget({ mode: "none" });
    });
    await flush();

    expect(globalThis.fetch).toBe(originalFetch);
    expect(document.body.querySelector("div[data-critiqs-host]")).toBe(null);
    expect(bridge.statuses.at(-1)).toEqual({ status: "inactive", error: null });
  });

  test("re-reports active when switching projects without a page reload and re-reports built-in on built-in pages", async () => {
    spyAttachShadow();
    const bridge = createFakeBridge(CLOUD_TARGET, SIGNED_OUT);

    await act(async () => {
      running = startDesktopOverlay(bridge.api, document, { painted: async () => undefined });
    });
    await flush();
    expect(bridge.statuses).toEqual([{ status: "active", error: null }]);

    // Switching directly to another project without reloading must emit a fresh status report.
    await act(async () => {
      bridge.emitTarget({ ...CLOUD_TARGET, projectId: "proj_456" });
    });
    await flush();
    expect(bridge.statuses).toEqual([
      { status: "active", error: null },
      { status: "active", error: null },
    ]);

    // Once built-in Critiqs appears, target switches must re-report "built-in" instead of leaving the shell on "loading".
    await act(async () => {
      document.body.appendChild(document.createElement("critiqs-app"));
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(bridge.statuses.at(-1)).toEqual({ status: "built-in", error: null });

    const countBeforeSwitch = bridge.statuses.length;
    await act(async () => {
      bridge.emitTarget({ ...CLOUD_TARGET, projectId: "proj_789" });
    });
    expect(bridge.statuses.length).toBe(countBeforeSwitch + 1);
    expect(bridge.statuses.at(-1)).toEqual({ status: "built-in", error: null });

    await act(async () => {
      bridge.emitTarget({ mode: "none" });
    });
    expect(bridge.statuses.at(-1)).toEqual({ status: "inactive", error: null });
  });
});

import { describe, expect, test } from "bun:test";
import {
  bindPreviewPopupGuard,
  canNavigateBack,
  computeViewportBounds,
  isAllowedSelfSignedLocalHost,
  isTrustedMainFrameSender,
  isTrustedShellFrameUrl,
  parseExternalHttpUrl,
  parseOverlayStatusReport,
  parsePreviewNavigationUrl,
  shouldAllowPreviewPopup,
} from "../src/main/preview-manager.ts";

describe("computeViewportBounds", () => {
  const stage = { x: 240, y: 52, width: 1600, height: 900 };

  test("returns stage clamped to non-negative integers for fit preset", () => {
    expect(computeViewportBounds(stage, "fit")).toEqual({ x: 240, y: 52, width: 1600, height: 900 });
    expect(computeViewportBounds({ x: -12.4, y: -3.2, width: -100, height: 400.6 }, "fit")).toEqual({
      x: 0,
      y: 0,
      width: 0,
      height: 401,
    });
  });

  test("centers desktop, tablet, and mobile presets within stage", () => {
    expect(computeViewportBounds(stage, "desktop")).toEqual({ x: 320, y: 52, width: 1440, height: 900 });
    expect(computeViewportBounds(stage, "tablet")).toEqual({ x: 656, y: 52, width: 768, height: 900 });
    expect(computeViewportBounds(stage, "mobile")).toEqual({ x: 845, y: 52, width: 390, height: 900 });
  });

  test("clamps preset width to narrow stage without overflowing", () => {
    const narrow = { x: 100, y: 40, width: 500, height: 700 };
    expect(computeViewportBounds(narrow, "desktop")).toEqual({ x: 100, y: 40, width: 500, height: 700 });
    expect(computeViewportBounds(narrow, "tablet")).toEqual({ x: 100, y: 40, width: 500, height: 700 });
    expect(computeViewportBounds(narrow, "mobile")).toEqual({ x: 155, y: 40, width: 390, height: 700 });
  });

  test("rounds fractional coordinates to integers", () => {
    const fractional = { x: 10.4, y: 20.6, width: 391.2, height: 600.4 };
    expect(computeViewportBounds(fractional, "mobile")).toEqual({ x: 11, y: 21, width: 390, height: 600 });
  });
});

describe("isAllowedSelfSignedLocalHost", () => {
  test("allows HTTPS loopback, *.localhost, and *.local hosts", () => {
    expect(isAllowedSelfSignedLocalHost("https://localhost:3000")).toBe(true);
    expect(isAllowedSelfSignedLocalHost("https://LOCALHOST.:5173/app")).toBe(true);
    expect(isAllowedSelfSignedLocalHost("https://app.localhost:4000")).toBe(true);
    expect(isAllowedSelfSignedLocalHost("https://127.0.0.1:8443")).toBe(true);
    expect(isAllowedSelfSignedLocalHost("https://[::1]:3000")).toBe(true);
    expect(isAllowedSelfSignedLocalHost("https://my-app.local:8443/login")).toBe(true);
  });

  test("rejects HTTP, public domains, private LAN IPs, lookalikes, and malformed URLs", () => {
    expect(isAllowedSelfSignedLocalHost("http://localhost:3000")).toBe(false);
    expect(isAllowedSelfSignedLocalHost("http://127.0.0.1:3000")).toBe(false);
    expect(isAllowedSelfSignedLocalHost("https://example.com")).toBe(false);
    expect(isAllowedSelfSignedLocalHost("https://192.168.1.5:3000")).toBe(false);
    expect(isAllowedSelfSignedLocalHost("https://10.0.0.2")).toBe(false);
    expect(isAllowedSelfSignedLocalHost("https://evil-localhost.com")).toBe(false);
    expect(isAllowedSelfSignedLocalHost("https://localhost.evil.com")).toBe(false);
    expect(isAllowedSelfSignedLocalHost("https://.localhost")).toBe(false);
    expect(isAllowedSelfSignedLocalHost("https://.local")).toBe(false);
    expect(isAllowedSelfSignedLocalHost("https://localhost..")).toBe(false);
    expect(isAllowedSelfSignedLocalHost("not a url")).toBe(false);
  });
});

describe("parsePreviewNavigationUrl", () => {
  test("accepts explicit http and https URLs", () => {
    expect(parsePreviewNavigationUrl("http://localhost:3000/dashboard?tab=1")).toBe(
      "http://localhost:3000/dashboard?tab=1",
    );
    expect(parsePreviewNavigationUrl("  https://critiqs.dev/docs  ")).toBe("https://critiqs.dev/docs");
  });

  test("auto-prefixes local/private hosts with http and public or .ts.net hosts with https", () => {
    expect(parsePreviewNavigationUrl("localhost:5173")).toBe("http://localhost:5173/");
    expect(parsePreviewNavigationUrl("127.0.0.1:3000/app")).toBe("http://127.0.0.1:3000/app");
    expect(parsePreviewNavigationUrl("192.168.1.40:8080")).toBe("http://192.168.1.40:8080/");
    expect(parsePreviewNavigationUrl("my-app.local")).toBe("http://my-app.local/");
    expect(parsePreviewNavigationUrl("example.com/pricing")).toBe("https://example.com/pricing");
    expect(parsePreviewNavigationUrl("my-box.tailnet.ts.net")).toBe("https://my-box.tailnet.ts.net/");
  });

  test("rejects dangerous schemes, credentials, empty strings, and malformed input", () => {
    expect(parsePreviewNavigationUrl("")).toBe(null);
    expect(parsePreviewNavigationUrl("   ")).toBe(null);
    expect(parsePreviewNavigationUrl("javascript:alert(1)")).toBe(null);
    expect(parsePreviewNavigationUrl("file:///etc/passwd")).toBe(null);
    expect(parsePreviewNavigationUrl("data:text/html,<script>alert(1)</script>")).toBe(null);
    expect(parsePreviewNavigationUrl("vbscript:msgbox(1)")).toBe(null);
    expect(parsePreviewNavigationUrl("critiqs://open/project")).toBe(null);
    expect(parsePreviewNavigationUrl("ftp://example.com/file")).toBe(null);
    expect(parsePreviewNavigationUrl("https://user:pass@example.com")).toBe(null);
    expect(parsePreviewNavigationUrl("user:pass@localhost:3000")).toBe(null);
    expect(parsePreviewNavigationUrl("customscheme:payload")).toBe(null);
  });
});

describe("parseExternalHttpUrl", () => {
  test("accepts only strict http and https URLs with host and no credentials", () => {
    expect(parseExternalHttpUrl("https://example.com/help")).toBe("https://example.com/help");
    expect(parseExternalHttpUrl("http://localhost:3000")).toBe("http://localhost:3000/");
    expect(parseExternalHttpUrl("example.com")).toBe(null);
    expect(parseExternalHttpUrl("javascript:alert(1)")).toBe(null);
    expect(parseExternalHttpUrl("file:///tmp/test")).toBe(null);
    expect(parseExternalHttpUrl("critiqs://auth")).toBe(null);
    expect(parseExternalHttpUrl("https://user:secret@example.com")).toBe(null);
  });
});

describe("canNavigateBack", () => {
  test("blocks going back to the internal about:blank bootstrap entry", () => {
    expect(
      canNavigateBack({
        canGoBack: () => true,
        getActiveIndex: () => 1,
        getEntryAtIndex: (index) => (index === 0 ? { url: "about:blank" } : { url: "http://127.0.0.1:3000/app" }),
      }),
    ).toBe(false);
  });

  test("allows going back to a real http entry and respects canGoBack() false", () => {
    expect(
      canNavigateBack({
        canGoBack: () => true,
        getActiveIndex: () => 2,
        getEntryAtIndex: (index) =>
          index === 0
            ? { url: "about:blank" }
            : index === 1
              ? { url: "http://127.0.0.1:3000/app" }
              : { url: "http://127.0.0.1:3000/already-installed" },
      }),
    ).toBe(true);
    expect(canNavigateBack({ canGoBack: () => false })).toBe(false);
    expect(canNavigateBack({ canGoBack: () => true })).toBe(true);
  });
});

describe("isTrustedMainFrameSender", () => {
  test("accepts only matching webContents and mainFrame references", () => {
    const mainFrame = { routingId: 1 };
    const subFrame = { routingId: 2 };
    const expected = { mainFrame };
    const other = { mainFrame: { routingId: 1 } };

    expect(isTrustedMainFrameSender(expected, mainFrame, expected)).toBe(true);
    expect(isTrustedMainFrameSender(expected, subFrame, expected)).toBe(false);
    expect(isTrustedMainFrameSender(other, mainFrame, expected)).toBe(false);
    expect(isTrustedMainFrameSender(expected, null, expected)).toBe(false);
    expect(isTrustedMainFrameSender(null, null, null)).toBe(false);
  });
});

describe("isTrustedShellFrameUrl", () => {
  const htmlPath = "/app/dist/renderer/index.html";

  test("allows exact packaged file URL with optional query or hash and rejects other origins", () => {
    expect(isTrustedShellFrameUrl("file:///app/dist/renderer/index.html", htmlPath)).toBe(true);
    expect(isTrustedShellFrameUrl("file:///app/dist/renderer/index.html?x=1#view", htmlPath)).toBe(true);
    expect(isTrustedShellFrameUrl("file:///app/dist/renderer/other.html", htmlPath)).toBe(false);
    expect(isTrustedShellFrameUrl("file:///etc/passwd", htmlPath)).toBe(false);
    expect(isTrustedShellFrameUrl("file://evilhost/app/dist/renderer/index.html", htmlPath)).toBe(false);
    expect(isTrustedShellFrameUrl("http://attacker.localhost:38489/", htmlPath)).toBe(false);
    expect(isTrustedShellFrameUrl("not-a-url", htmlPath)).toBe(false);
  });

  test("allows same-origin dev server URLs only when devServerUrl is configured", () => {
    expect(isTrustedShellFrameUrl("http://localhost:5173/index.html", htmlPath, "http://localhost:5173")).toBe(true);
    expect(isTrustedShellFrameUrl("http://localhost:5173/sub", htmlPath, "http://localhost:5173")).toBe(true);
    expect(isTrustedShellFrameUrl("http://evil.localhost:5173/", htmlPath, "http://localhost:5173")).toBe(false);
    expect(isTrustedShellFrameUrl("file:///app/dist/renderer/index.html", htmlPath, "http://localhost:5173")).toBe(false);
  });
});

describe("shouldAllowPreviewPopup", () => {
  test("requires recent user interaction and rate-limits rapid popups", () => {
    expect(shouldAllowPreviewPopup(10_000, 0, 0)).toBe(false);
    expect(shouldAllowPreviewPopup(10_000, 7_999, 0)).toBe(false);
    expect(shouldAllowPreviewPopup(10_000, 8_000, 0)).toBe(true);
    expect(shouldAllowPreviewPopup(10_200, 9_900, 10_000)).toBe(false);
    expect(shouldAllowPreviewPopup(10_500, 9_900, 10_000)).toBe(true);
  });
});

describe("bindPreviewPopupGuard", () => {
  test("opens external popups after before-mouse-event clicks and before-input-event keys", () => {
    let clock = 10_000;
    const opened: string[] = [];
    let keyListener: ((event: unknown, input: { type: string }) => void) | null = null;
    let mouseListener: ((event: unknown, mouse: { type: string }) => void) | null = null;
    let openHandler: ((details: { url: string }) => { action: "deny" }) | null = null;

    bindPreviewPopupGuard(
      {
        on(event: string, listener: (...args: any[]) => void) {
          if (event === "before-input-event") keyListener = listener;
          if (event === "before-mouse-event") mouseListener = listener;
        },
        setWindowOpenHandler(handler) {
          openHandler = handler;
        },
      },
      (url) => opened.push(url),
      () => clock,
    );

    // Unsolicited popup with no input is blocked.
    expect(openHandler!({ url: "https://example.com/unsolicited" })).toEqual({ action: "deny" });
    expect(opened).toEqual([]);

    // Mouse click via before-mouse-event allows external popup.
    mouseListener!({}, { type: "mouseDown" });
    clock += 100;
    expect(openHandler!({ url: "https://example.com/clicked" })).toEqual({ action: "deny" });
    expect(opened).toEqual(["https://example.com/clicked"]);

    // Rapid second popup within 500ms is rate-limited.
    clock += 200;
    expect(openHandler!({ url: "https://example.com/burst" })).toEqual({ action: "deny" });
    expect(opened).toEqual(["https://example.com/clicked"]);

    // Keyboard activation after cooldown works too.
    clock += 600;
    keyListener!({}, { type: "keyDown" });
    expect(openHandler!({ url: "https://example.com/keyed" })).toEqual({ action: "deny" });
    expect(opened).toEqual(["https://example.com/clicked", "https://example.com/keyed"]);
  });
});

describe("parseOverlayStatusReport", () => {
  test("accepts known statuses, rejects invalid statuses/errors, and caps error length", () => {
    expect(parseOverlayStatusReport("active", null)).toEqual({ status: "active", error: null });
    expect(parseOverlayStatusReport("built-in", undefined)).toEqual({ status: "built-in", error: null });
    expect(parseOverlayStatusReport("error", "boom")).toEqual({ status: "error", error: "boom" });
    expect(parseOverlayStatusReport("error", "x".repeat(800))).toEqual({
      status: "error",
      error: "x".repeat(500),
    });
    expect(parseOverlayStatusReport("bogus-status", null)).toBeNull();
    expect(parseOverlayStatusReport(123, null)).toBeNull();
    expect(parseOverlayStatusReport("error", { nested: true })).toBeNull();
  });
});

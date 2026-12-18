import { describe, expect, test } from "bun:test";
import {
  DEFAULT_TOOLBAR_DEFAULT,
  DEFAULT_TOOLBAR_PREFERENCE,
  parseToolbarDefault,
  parseToolbarPreference,
  resolveToolbarStartup,
  TOOLBAR_DEFAULT_LABELS,
  TOOLBAR_DEFAULTS,
  TOOLBAR_PREFERENCES,
} from "../src/toolbar.ts";

describe("toolbar startup domain helpers", () => {
  test("parses valid toolbar defaults and ignores invalid values", () => {
    expect(TOOLBAR_DEFAULTS).toEqual(["remember", "open", "collapsed"]);
    expect(DEFAULT_TOOLBAR_DEFAULT).toBe("remember");
    expect(parseToolbarDefault("remember")).toBe("remember");
    expect(parseToolbarDefault("open")).toBe("open");
    expect(parseToolbarDefault("collapsed")).toBe("collapsed");
    expect(parseToolbarDefault("closed")).toBeUndefined();
    expect(parseToolbarDefault("")).toBeUndefined();
    expect(parseToolbarDefault(null)).toBeUndefined();
    expect(parseToolbarDefault(undefined)).toBeUndefined();
    expect(parseToolbarDefault(123)).toBeUndefined();
  });

  test("parses personal preferences and falls back to follow", () => {
    expect(TOOLBAR_PREFERENCES).toEqual(["follow", "remember", "open", "collapsed"]);
    expect(DEFAULT_TOOLBAR_PREFERENCE).toBe("follow");
    expect(parseToolbarPreference("follow")).toBe("follow");
    expect(parseToolbarPreference("remember")).toBe("remember");
    expect(parseToolbarPreference("open")).toBe("open");
    expect(parseToolbarPreference("collapsed")).toBe("collapsed");
    expect(parseToolbarPreference("invalid")).toBe("follow");
    expect(parseToolbarPreference(null)).toBe("follow");
    expect(parseToolbarPreference(undefined)).toBe("follow");
  });

  test("labels match plain-English copy for each project default", () => {
    expect(TOOLBAR_DEFAULT_LABELS).toEqual({
      remember: "Remember last state",
      open: "Always open",
      collapsed: "Always closed",
    });
  });

  test("precedence 1: shared comment deep link always starts expanded", () => {
    expect(
      resolveToolbarStartup({
        hasDeepLink: true,
        personalPreference: "collapsed",
        projectDefault: "collapsed",
        lastCollapsed: true,
      }),
    ).toEqual({ effectiveMode: "collapsed", collapsed: false, persistCollapseToggle: false });

    expect(
      resolveToolbarStartup({
        hasDeepLink: true,
        personalPreference: "follow",
        projectDefault: "remember",
        lastCollapsed: true,
      }),
    ).toEqual({ effectiveMode: "remember", collapsed: false, persistCollapseToggle: true });
  });

  test("precedence 2: personal override takes priority over project default", () => {
    expect(
      resolveToolbarStartup({
        hasDeepLink: false,
        personalPreference: "open",
        projectDefault: "collapsed",
        lastCollapsed: true,
      }),
    ).toEqual({ effectiveMode: "open", collapsed: false, persistCollapseToggle: false });

    expect(
      resolveToolbarStartup({
        hasDeepLink: false,
        personalPreference: "collapsed",
        projectDefault: "open",
        lastCollapsed: false,
      }),
    ).toEqual({ effectiveMode: "collapsed", collapsed: true, persistCollapseToggle: false });

    expect(
      resolveToolbarStartup({
        hasDeepLink: false,
        personalPreference: "remember",
        projectDefault: "collapsed",
        lastCollapsed: false,
      }),
    ).toEqual({ effectiveMode: "remember", collapsed: false, persistCollapseToggle: true });

    expect(
      resolveToolbarStartup({
        hasDeepLink: false,
        personalPreference: "remember",
        projectDefault: "open",
        lastCollapsed: true,
      }),
    ).toEqual({ effectiveMode: "remember", collapsed: true, persistCollapseToggle: true });
  });

  test("precedence 3 & 4: follow defers to project default; fixed modes do not persist collapse toggle", () => {
    expect(
      resolveToolbarStartup({
        hasDeepLink: false,
        personalPreference: "follow",
        projectDefault: "open",
        lastCollapsed: true,
      }),
    ).toEqual({ effectiveMode: "open", collapsed: false, persistCollapseToggle: false });

    expect(
      resolveToolbarStartup({
        hasDeepLink: false,
        personalPreference: "follow",
        projectDefault: "collapsed",
        lastCollapsed: false,
      }),
    ).toEqual({ effectiveMode: "collapsed", collapsed: true, persistCollapseToggle: false });

    expect(
      resolveToolbarStartup({
        hasDeepLink: false,
        personalPreference: "follow",
        projectDefault: "remember",
        lastCollapsed: false,
      }),
    ).toEqual({ effectiveMode: "remember", collapsed: false, persistCollapseToggle: true });

    expect(
      resolveToolbarStartup({
        hasDeepLink: false,
        personalPreference: "follow",
        projectDefault: "remember",
        lastCollapsed: true,
      }),
    ).toEqual({ effectiveMode: "remember", collapsed: true, persistCollapseToggle: true });
  });
});

import { describe, expect, test } from "bun:test";
import {
  DEFAULT_STARTUP_VISIBILITY,
  DEFAULT_VISIBILITY_PREFERENCE,
  parseStartupVisibility,
  parseVisibilityPreference,
  resolveStartupVisibility,
} from "../src/visibility.ts";

describe("startup visibility parsing and precedence", () => {
  test("parses valid project startup visibility values and drops unknown ones", () => {
    expect(parseStartupVisibility("remember")).toBe("remember");
    expect(parseStartupVisibility("visible")).toBe("visible");
    expect(parseStartupVisibility("hidden")).toBe("hidden");
    expect(parseStartupVisibility("collapsed")).toBeUndefined();
    expect(parseStartupVisibility("open")).toBeUndefined();
    expect(parseStartupVisibility("")).toBeUndefined();
    expect(parseStartupVisibility(null)).toBeUndefined();
    expect(parseStartupVisibility(undefined)).toBeUndefined();
    expect(DEFAULT_STARTUP_VISIBILITY).toBe("remember");
  });

  test("parses valid personal visibility preferences and defaults unknown values to follow", () => {
    expect(parseVisibilityPreference("follow")).toBe("follow");
    expect(parseVisibilityPreference("remember")).toBe("remember");
    expect(parseVisibilityPreference("visible")).toBe("visible");
    expect(parseVisibilityPreference("hidden")).toBe("hidden");
    expect(parseVisibilityPreference("collapsed")).toBe(DEFAULT_VISIBILITY_PREFERENCE);
    expect(parseVisibilityPreference(null)).toBe(DEFAULT_VISIBILITY_PREFERENCE);
    expect(parseVisibilityPreference(undefined)).toBe(DEFAULT_VISIBILITY_PREFERENCE);
  });

  test("precedence 1: shared comment deep link always starts visible regardless of personal or project settings", () => {
    expect(
      resolveStartupVisibility({
        hasDeepLink: true,
        personalPreference: "hidden",
        projectDefault: "hidden",
        lastHidden: true,
      }),
    ).toEqual({
      hidden: false,
      effectiveMode: "hidden",
      persistVisibilityToggle: false,
    });

    expect(
      resolveStartupVisibility({
        hasDeepLink: true,
        personalPreference: "follow",
        projectDefault: "remember",
        lastHidden: true,
      }),
    ).toEqual({
      hidden: false,
      effectiveMode: "remember",
      persistVisibilityToggle: true,
    });
  });

  test("precedence 2: personal override controls startup over project default", () => {
    expect(
      resolveStartupVisibility({
        hasDeepLink: false,
        personalPreference: "visible",
        projectDefault: "hidden",
        lastHidden: true,
      }),
    ).toEqual({
      hidden: false,
      effectiveMode: "visible",
      persistVisibilityToggle: false,
    });

    expect(
      resolveStartupVisibility({
        hasDeepLink: false,
        personalPreference: "hidden",
        projectDefault: "visible",
        lastHidden: false,
      }),
    ).toEqual({
      hidden: true,
      effectiveMode: "hidden",
      persistVisibilityToggle: false,
    });

    expect(
      resolveStartupVisibility({
        hasDeepLink: false,
        personalPreference: "remember",
        projectDefault: "hidden",
        lastHidden: false,
      }),
    ).toEqual({
      hidden: false,
      effectiveMode: "remember",
      persistVisibilityToggle: true,
    });

    expect(
      resolveStartupVisibility({
        hasDeepLink: false,
        personalPreference: "remember",
        projectDefault: "visible",
        lastHidden: true,
      }),
    ).toEqual({
      hidden: true,
      effectiveMode: "remember",
      persistVisibilityToggle: true,
    });
  });

  test("precedence 3: project default applies when personal preference is follow", () => {
    expect(
      resolveStartupVisibility({
        hasDeepLink: false,
        personalPreference: "follow",
        projectDefault: "hidden",
        lastHidden: false,
      }),
    ).toEqual({
      hidden: true,
      effectiveMode: "hidden",
      persistVisibilityToggle: false,
    });

    expect(
      resolveStartupVisibility({
        hasDeepLink: false,
        personalPreference: "follow",
        projectDefault: "visible",
        lastHidden: true,
      }),
    ).toEqual({
      hidden: false,
      effectiveMode: "visible",
      persistVisibilityToggle: false,
    });
  });

  test("precedence 4: remember mode restores lastHidden and starts visible on first visit", () => {
    expect(
      resolveStartupVisibility({
        hasDeepLink: false,
        personalPreference: "follow",
        projectDefault: "remember",
        lastHidden: false,
      }),
    ).toEqual({
      hidden: false,
      effectiveMode: "remember",
      persistVisibilityToggle: true,
    });

    expect(
      resolveStartupVisibility({
        hasDeepLink: false,
        personalPreference: "follow",
        projectDefault: "remember",
        lastHidden: true,
      }),
    ).toEqual({
      hidden: true,
      effectiveMode: "remember",
      persistVisibilityToggle: true,
    });
  });
});

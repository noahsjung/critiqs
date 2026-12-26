import { expect, test } from "bun:test";
import { SIDEBAR_WIDTH, setSidebarWidth, sidebarLimits, sidebarWidth } from "../src/ui/sidebar-width.tsx";

test("the sidebar leaves a strip of the page beside it and clamps wider widths", () => {
  const width = window.innerWidth;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 380 });
  try {
    expect(sidebarLimits().max).toBe(300);
    setSidebarWidth(720);
    expect(sidebarWidth()).toBe(300);
  } finally {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    setSidebarWidth(SIDEBAR_WIDTH);
    localStorage.clear();
  }
});

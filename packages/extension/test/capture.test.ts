import { expect, test } from "bun:test";
import { captureTab } from "../src/capture.ts";
import { fakeChrome } from "./fake-chrome.ts";

test("a screenshot Chrome allows comes back as a PNG of the tab's window", async () => {
  const chrome = fakeChrome();
  expect(await captureTab(chrome, 7)).toBe(`data:image/png;base64,${btoa("png")}`);
  expect(chrome.calls).toEqual(["tabs.captureVisibleTab 1 png"]);
});

test("a screenshot Chrome refuses throws, so the comment takes the page's own capture", async () => {
  const chrome = fakeChrome();
  chrome.behavior.capture = async () => {
    throw new Error("Either the '<all_urls>' or 'activeTab' permission is required.");
  };
  expect(captureTab(chrome, 7)).rejects.toThrow("activeTab");
});

test("with another tab in front, nothing is captured, since Chrome would capture that tab", async () => {
  const chrome = fakeChrome();
  chrome.behavior.tab = (tabId) => ({ id: tabId, windowId: 1, active: false });
  expect(captureTab(chrome, 7)).rejects.toThrow();
  expect(chrome.calls).toEqual([]);
});

test("a screenshot taken while the person switched tabs is thrown away, since it may show the other tab", async () => {
  for (const after of [
    { active: false, lastAccessed: 1 },
    // Switched away and back: the tab was activated again during the screenshot.
    { active: true, lastAccessed: 2 },
  ]) {
    const chrome = fakeChrome();
    let reads = 0;
    chrome.behavior.tab = (tabId) => ({ id: tabId, windowId: 1, ...(reads++ === 0 ? { active: true, lastAccessed: 1 } : after) });
    expect(await captureTab(chrome, 7)).toBeNull();
    expect(chrome.calls).toEqual(["tabs.captureVisibleTab 1 png"]);
  }
});

test("a screenshot is kept only when the tab can be shown to have stayed in front, so a browser that can't say isn't trusted", async () => {
  const chrome = fakeChrome();
  chrome.behavior.tab = (tabId) => ({ id: tabId, windowId: 1, active: true });
  expect(await captureTab(chrome, 7)).toBeNull();
});

test("a screenshot taken while the tab went to another page is thrown away", async () => {
  const chrome = fakeChrome();
  let reads = 0;
  chrome.behavior.tab = (tabId) => ({ id: tabId, windowId: 1, active: true, lastAccessed: 1, url: reads++ === 0 ? "https://acme.dev/a" : "https://elsewhere.example/" });
  expect(await captureTab(chrome, 7)).toBeNull();
});

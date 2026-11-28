import { expect, test } from "bun:test";
import { AUTO_SITES, restoreSites, SITES_CHANGED, showAutomatically, showsAutomatically, siteScriptId, sitePattern, stopShowingAutomatically } from "../src/site-access.ts";
import { fakeChrome } from "./fake-chrome.ts";

const ORIGIN = "http://localhost:5173";

test("turning it on asks Chrome for this one site, then registers Critiqs's script for every page of it, for this browser session", async () => {
  const chrome = fakeChrome();
  expect(await showAutomatically(chrome, ORIGIN)).toBe(true);
  expect(chrome.calls[0]).toBe("permissions.request http://localhost:5173/*");
  expect([...chrome.registered.values()]).toEqual([
    { id: siteScriptId(ORIGIN), matches: ["http://localhost:5173/*"], js: ["overlay.js"], runAt: "document_idle", persistAcrossSessions: false, allFrames: false },
  ]);
  expect(await showsAutomatically(chrome, ORIGIN)).toBe(true);
  // Another site is untouched.
  expect(await showsAutomatically(chrome, "http://localhost:3000")).toBe(false);
});

test("when Chrome's question is declined nothing is registered", async () => {
  const chrome = fakeChrome();
  chrome.behavior.permissionRequest = () => false;
  expect(await showAutomatically(chrome, ORIGIN)).toBe(false);
  expect(chrome.registered.size).toBe(0);
});

test("a registration that fails gives the site's access back", async () => {
  const chrome = fakeChrome();
  chrome.behavior.registerFails = true;
  expect(await showAutomatically(chrome, ORIGIN)).toBe(false);
  expect(chrome.granted.size).toBe(0);
  expect(chrome.calls).toContain("permissions.remove http://localhost:5173/*");
});

test("turning it on twice keeps one registration", async () => {
  const chrome = fakeChrome();
  await showAutomatically(chrome, ORIGIN);
  expect(await showAutomatically(chrome, ORIGIN)).toBe(true);
  expect(chrome.registered.size).toBe(1);
});

test("turning it off removes the script and the site's access", async () => {
  const chrome = fakeChrome();
  await showAutomatically(chrome, ORIGIN);
  await stopShowingAutomatically(chrome, ORIGIN);
  expect(chrome.registered.size).toBe(0);
  expect(chrome.granted.size).toBe(0);
  expect(await showsAutomatically(chrome, ORIGIN)).toBe(false);
});

test("a site whose access the person removed in Chrome's settings no longer counts as on", async () => {
  const chrome = fakeChrome();
  await showAutomatically(chrome, ORIGIN);
  chrome.granted.delete(sitePattern(ORIGIN));
  expect(await showsAutomatically(chrome, ORIGIN)).toBe(false);
});

test("each origin gets its own script ID, made only of characters Chrome accepts", () => {
  expect(siteScriptId("https://a.dev")).not.toBe(siteScriptId("https://b.dev"));
  expect(siteScriptId("http://localhost:5173")).toMatch(/^critiqs-site-[0-9a-f]+$/);
});

test("turning it on or off tells pages already open on the site to check again", async () => {
  const chrome = fakeChrome();
  await showAutomatically(chrome, ORIGIN);
  const first = chrome.storage.local.items.get(SITES_CHANGED);
  expect(first).toBeNumber();
  await new Promise((resolve) => setTimeout(resolve, 2));
  await stopShowingAutomatically(chrome, ORIGIN);
  expect(chrome.storage.local.items.get(SITES_CHANGED)).not.toBe(first);
});

test("a new browser session gets the script back only from the worker: the sites turned on are kept, and registered again while Chrome still grants them", async () => {
  const chrome = fakeChrome();
  await showAutomatically(chrome, ORIGIN);
  await showAutomatically(chrome, "https://acme.dev");
  expect(chrome.storage.local.items.get(AUTO_SITES)).toEqual([ORIGIN, "https://acme.dev"]);
  // The browser restarts: Chrome drops registrations that don't persist across sessions, and keeps the grants.
  chrome.registered.clear();
  // The person removed one site's access in Chrome's settings meanwhile.
  chrome.granted.delete(sitePattern("https://acme.dev"));
  await restoreSites(chrome);
  expect([...chrome.registered.keys()]).toEqual([siteScriptId(ORIGIN)]);
  expect(chrome.registered.get(siteScriptId(ORIGIN))?.persistAcrossSessions).toBe(false);
  expect(chrome.storage.local.items.get(AUTO_SITES)).toEqual([ORIGIN]);
  // A worker that starts again in the same session leaves registrations as they are.
  const before = chrome.calls.length;
  await restoreSites(chrome);
  expect(chrome.calls.slice(before).filter((call) => call.startsWith("scripting.registerContentScripts"))).toEqual([]);
});

test("turning it off forgets the site for later sessions too", async () => {
  const chrome = fakeChrome();
  await showAutomatically(chrome, ORIGIN);
  await stopShowingAutomatically(chrome, ORIGIN);
  expect(chrome.storage.local.items.get(AUTO_SITES)).toEqual([]);
  chrome.granted.add(sitePattern(ORIGIN));
  await restoreSites(chrome);
  expect(chrome.registered.size).toBe(0);
});

import type { ChromeApi } from "./chrome.ts";

/**
 * "Show comments here automatically": Chrome's access to one site, asked for
 * only when the person turns it on, and Critiqs's content script registered
 * for that site so it shows on later visits without a click. Turning it off
 * removes both. Installing the extension asks for no site access at all.
 *
 * The registrations end with the browser session. The worker registers them
 * again at its first start in a new session (`restoreSites`), after it has
 * closed extension storage to content scripts. Chrome keeps that lock on
 * disk anyway; this way no Critiqs content script runs in a session before
 * the worker has set it, whatever Chrome kept.
 */

/** Chrome's match pattern for every page of one origin, such as `https://acme.dev/*` or `http://localhost:5173/*`. */
export function sitePattern(origin: string): string {
  return `${origin}/*`;
}

/** The registered content script's ID for one origin: a fixed prefix and the origin's bytes in hex. */
export function siteScriptId(origin: string): string {
  return `critiqs-site-${Array.from(new TextEncoder().encode(origin), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** The content script that draws Critiqs on the page, as the build names it. */
export const OVERLAY_SCRIPT = "overlay.js";

type Api = Pick<ChromeApi, "permissions" | "scripting" | "storage">;

/**
 * Changed whenever a site's automatic comments are turned on or off, so pages
 * already open on it check again: unregistering a script only stops it on
 * pages loaded later.
 */
export const SITES_CHANGED = "sites-changed";
/** The sites the person turned on, in extension storage (closed to content scripts), to register again in a new session. */
export const AUTO_SITES = "auto-sites";

const sitesChanged = (chrome: Api) => chrome.storage.local.set({ [SITES_CHANGED]: Date.now() }).catch(() => undefined);

async function autoSites(chrome: Api): Promise<string[]> {
  const value = (await chrome.storage.local.get(AUTO_SITES).catch(() => ({})) as Record<string, unknown>)[AUTO_SITES];
  return Array.isArray(value) ? value.filter((site): site is string => typeof site === "string") : [];
}

/** Whether comments show on this site automatically: Chrome still grants the site, and its script is registered. */
export async function showsAutomatically(chrome: Api, origin: string): Promise<boolean> {
  const id = siteScriptId(origin);
  const [granted, scripts] = await Promise.all([
    chrome.permissions.contains({ origins: [sitePattern(origin)] }).catch(() => false),
    chrome.scripting.getRegisteredContentScripts({ ids: [id] }).catch(() => []),
  ]);
  return granted && scripts.some((script) => script.id === id);
}

/** Registers Critiqs's script for a site, for this browser session, replacing an older registration. */
async function register(chrome: Api, origin: string): Promise<void> {
  const id = siteScriptId(origin);
  await chrome.scripting.unregisterContentScripts({ ids: [id] }).catch(() => undefined);
  await chrome.scripting.registerContentScripts([{ id, matches: [sitePattern(origin)], js: [OVERLAY_SCRIPT], runAt: "document_idle", persistAcrossSessions: false, allFrames: false }]);
}

/**
 * Turns on a site Chrome already granted: registers the script and keeps the
 * site for later sessions. Resolves to whether it worked.
 */
export async function enableSite(chrome: Api, origin: string): Promise<boolean> {
  try {
    await register(chrome, origin);
  } catch {
    await chrome.permissions.remove({ origins: [sitePattern(origin)] }).catch(() => false);
    return false;
  }
  const sites = await autoSites(chrome);
  if (!sites.includes(origin)) await chrome.storage.local.set({ [AUTO_SITES]: [...sites, origin] });
  await sitesChanged(chrome);
  return true;
}

/**
 * Asks Chrome for this one site, then registers Critiqs's script for it. Call
 * it straight from the person's click: Chrome asks only then. Resolves to
 * whether comments now show automatically.
 */
export async function showAutomatically(chrome: Api, origin: string): Promise<boolean> {
  // Chrome refuses a request that doesn't come straight from the click, so this comes first.
  const granted = await chrome.permissions.request({ origins: [sitePattern(origin)] }).catch(() => false);
  if (!granted) return false;
  return await enableSite(chrome, origin);
}

/** Stops showing comments automatically: removes the site's script, then gives the site's access back to Chrome. */
export async function stopShowingAutomatically(chrome: Api, origin: string): Promise<void> {
  await chrome.scripting.unregisterContentScripts({ ids: [siteScriptId(origin)] }).catch(() => undefined);
  await chrome.permissions.remove({ origins: [sitePattern(origin)] }).catch(() => false);
  const sites = await autoSites(chrome);
  if (sites.includes(origin)) await chrome.storage.local.set({ [AUTO_SITES]: sites.filter((site) => site !== origin) }).catch(() => undefined);
  await sitesChanged(chrome);
}

/**
 * Registers the script again for every site the person turned on that Chrome
 * still grants, and forgets the others (access removed in Chrome's own
 * settings). The worker calls it at each start, after closing storage.
 */
export async function restoreSites(chrome: Api): Promise<Set<string>> {
  const restored = new Set<string>();
  const sites = await autoSites(chrome);
  const kept: string[] = [];
  for (const origin of sites) {
    if (!(await chrome.permissions.contains({ origins: [sitePattern(origin)] }).catch(() => false))) continue;
    kept.push(origin);
    const registered = await chrome.scripting.getRegisteredContentScripts({ ids: [siteScriptId(origin)] }).catch(() => []);
    if (registered.length === 0) await register(chrome, origin).then(() => restored.add(origin), () => undefined);
  }
  if (kept.length !== sites.length) await chrome.storage.local.set({ [AUTO_SITES]: kept }).catch(() => undefined);
  return restored;
}

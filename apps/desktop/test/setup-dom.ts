import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Fails an equality assertion given an element before bun can print the whole page.
import "../../../scripts/element-equality-guard.ts";
import "../../../scripts/dom-isolation-guard.ts";

// Preserve Bun's native Fetch/Abort/URL globals so Electron main-process tests
// hitting loopback HTTP servers are not broken by Happy DOM's browser CORS or
// incompatible AbortSignal/FormData/Blob prototypes.
const NATIVE_GLOBALS = [
  "fetch",
  "Headers",
  "Request",
  "Response",
  "AbortController",
  "AbortSignal",
  "URL",
  "Blob",
  "FormData",
] as const;
const saved = Object.fromEntries(NATIVE_GLOBALS.map((key) => [key, globalThis[key]]));
GlobalRegistrator.register();
Object.assign(globalThis, saved);

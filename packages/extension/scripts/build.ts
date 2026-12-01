// Builds the unpacked extension into dist/: the worker, the content script
// that draws Critiqs on the page (overlay.js), and the extension's own pages
// (signin.html, the sign-in card framed in Critiqs on the page; secrets.html,
// the Critiqs window, where keys and tokens are entered; allow.html, framed
// there to ask Chrome for a site; and notice.html, the icon's popup on pages
// Chrome protects), each script one self-contained file, plus the manifest
// and icons. Load dist/ with "Load
// unpacked" in chrome://extensions.
//
// CRITIQS_BACKEND names another Convex deployment than Critiqs Cloud, such as
// a local one. CRITIQS_TEST=1 makes a test build for the automated Chrome
// run: it exposes the worker's click handling to the test, and grants the
// hosts in CRITIQS_TEST_HOSTS at install, which a real build never does.
// CRITIQS_STORE=1 makes the Chrome Web Store's build (`bun run package`):
// Critiqs Cloud only, and without the development `key`, since the store
// gives the published extension its own ID. CRITIQS_EXTENSION_KEY replaces
// the development `key` with another public key, so an unpacked build gets
// the ID that key gives, such as one a deployment's CRITIQS_EXTENSION_IDS
// lists (README, "Trying a build against Critiqs Cloud").
// CRITIQS_WEBSITE names more Critiqs websites than Critiqs Cloud's that may
// ask whether the extension is here, such as a local one
// (`http://127.0.0.1:5173`): exact origins separated by commas, HTTPS or HTTP
// on this computer; the store's build refuses it.
//
// The version is the Critiqs packages' shared version, from the `critiqs`
// package: each release moves it, and nothing here is edited by hand.
import { cp, mkdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const directory = fileURLToPath(new URL("../", import.meta.url));
const out = process.env.CRITIQS_EXTENSION_OUT ?? `${directory}dist`;
const test = process.env.CRITIQS_TEST === "1";
const store = process.env.CRITIQS_STORE === "1";
const key = process.env.CRITIQS_EXTENSION_KEY ?? "";
if (store && (test || (process.env.CRITIQS_BACKEND ?? "") !== "" || key !== "" || (process.env.CRITIQS_WEBSITE ?? "") !== "")) {
  throw new Error("The store's build is for Critiqs Cloud, with the ID the store gives it: unset CRITIQS_TEST, CRITIQS_BACKEND, CRITIQS_EXTENSION_KEY and CRITIQS_WEBSITE.");
}
// Chrome lets a website message the extension only by an exact host, so each is one exact origin.
const websites = (process.env.CRITIQS_WEBSITE ?? "").split(/[\s,]+/).filter(Boolean);
for (const website of websites) {
  const url = URL.parse(website);
  const local = url?.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url === null || url.origin !== website || website.includes("*") || !(url.protocol === "https:" || local)) {
    throw new Error(`CRITIQS_WEBSITE takes origins such as https://critiqs.example or http://127.0.0.1:5173, not ${JSON.stringify(website)}.`);
  }
}
if (key !== "" && !/^[A-Za-z0-9+/]+={0,2}$/.test(key)) throw new Error("CRITIQS_EXTENSION_KEY isn't a manifest key: the public key, base64, on one line.");
const { version } = await Bun.file(`${directory}../critiqs/package.json`).json();
// Chrome takes one to four numbers, without a prerelease part.
if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`The extension can't use the version ${JSON.stringify(version)}: Chrome needs MAJOR.MINOR.PATCH.`);
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const result = await Bun.build({
  entrypoints: [`${directory}src/worker.ts`, `${directory}src/overlay.tsx`, `${directory}src/signin.tsx`, `${directory}src/secrets.tsx`, `${directory}src/allow.ts`, `${directory}src/notice.ts`],
  outdir: out,
  naming: "[dir]/[name].js",
  target: "browser",
  // A classic script for each: content scripts can't be modules.
  format: "iife",
  minify: !test,
  jsx: { runtime: "automatic", development: false },
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
    CRITIQS_BACKEND: JSON.stringify(process.env.CRITIQS_BACKEND ?? ""),
    CRITIQS_TEST_HOOKS: JSON.stringify(test),
  },
});
if (!result.success) throw new AggregateError(result.logs, "The extension didn't build.");
// Chrome refuses a content script holding Unicode noncharacters, such as the
// U+FFFE a screenshot library's regular expression names, as "isn't UTF-8
// encoded". The bundler writes them out raw; written as escapes they mean the same.
const escapeNoncharacters = (code: string) =>
  code.replace(/[\uFDD0-\uFDEF\uFFFE\uFFFF]/g, (char) => `\\u${char.charCodeAt(0).toString(16).toUpperCase()}`);
for (const file of ["worker.js", "overlay.js", "signin.js", "secrets.js", "allow.js", "notice.js"]) {
  await Bun.write(`${out}/${file}`, escapeNoncharacters(await Bun.file(`${out}/${file}`).text()));
}

const manifest = { ...(await Bun.file(`${directory}static/manifest.json`).json()), version };
if (store) delete manifest.key;
if (key !== "") manifest.key = key;
manifest.externally_connectable.matches.push(...websites.map((website) => `${website}/*`));
if (test) {
  const hosts = (process.env.CRITIQS_TEST_HOSTS ?? "").split(",").filter(Boolean);
  manifest.name = "Critiqs (test build)";
  manifest.host_permissions = hosts;
}
await Bun.write(`${out}/manifest.json`, `${JSON.stringify(manifest, null, 2)}\n`);
await cp(`${directory}static/signin.html`, `${out}/signin.html`);
await cp(`${directory}static/secrets.html`, `${out}/secrets.html`);
await cp(`${directory}static/allow.html`, `${out}/allow.html`);
await cp(`${directory}static/notice.html`, `${out}/notice.html`);
await cp(`${directory}static/icons`, `${out}/icons`, { recursive: true });
console.error(`Built the Critiqs extension ${version} in ${out}${test ? " (test build)" : store ? " (for the Chrome Web Store)" : ""}.`);

import { expect, test } from "bun:test";
import { createHash } from "node:crypto";

const manifest = await Bun.file(new URL("../static/manifest.json", import.meta.url)).json();

/** The ID Chrome gives an extension with this manifest key, as `CRITIQS_EXTENSION_IDS` lists it. */
export const DEVELOPMENT_ID = "pfdpnmmiemejphfghkalofichdcoandg";

test("installing asks for no site access: only the click's access, scripts, and storage", () => {
  expect(manifest.manifest_version).toBe(3);
  expect([...manifest.permissions].sort()).toEqual(["activeTab", "scripting", "storage"]);
  expect(manifest.host_permissions).toBeUndefined();
  expect(manifest.content_scripts).toBeUndefined();
  // Sites are asked for one at a time, when the person turns on "Show comments here automatically".
  expect(manifest.optional_host_permissions).toEqual(["<all_urls>"]);
});

test("the icon runs the worker's click, which Chrome grants the page for, rather than a popup of its own", () => {
  expect(manifest.side_panel).toBeUndefined();
  expect(manifest.background).toEqual({ service_worker: "worker.js" });
  expect(manifest.action.default_popup).toBeUndefined();
});

test("pages can reach only allow.html and signin.html, framed in Critiqs's card, and only through an address Chrome changes each session", () => {
  expect(manifest.web_accessible_resources).toEqual([{ resources: ["allow.html", "signin.html"], matches: ["<all_urls>"], use_dynamic_url: true }]);
  // Websites reach no extension page or port: only Critiqs Cloud's website may send the one presence question (below).
  expect(manifest.externally_connectable).toEqual({ matches: ["https://critiqs.app/*"] });
});

test("the manifest key gives the development build a stable ID", () => {
  const digest = createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest("hex");
  const id = digest.slice(0, 32).replace(/[0-9a-f]/g, (digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)));
  expect(id).toBe(DEVELOPMENT_ID);
});

test("Chrome before 121 isn't supported: the screenshot check reads Tab.lastAccessed, which it lacks", () => {
  expect(Number(manifest.minimum_chrome_version)).toBeGreaterThanOrEqual(121);
});

test("the store listing justifies exactly the manifest's permissions", async () => {
  const listing = await Bun.file(new URL("../store/listing.md", import.meta.url)).text();
  const table = listing.slice(listing.indexOf("## Permission justifications"), listing.indexOf("**Remote code:**"));
  const named = [...table.matchAll(/^\| `([\w.]+)` \|/gm)].map((match) => match[1]);
  expect(named.sort()).toEqual([...manifest.permissions].sort());
  expect(table).toContain("Optional host access (`<all_urls>`)");
});

test("only Critiqs Cloud's website may message the extension, and no other extension may", () => {
  // Exact hosts: Chrome passes on a website's messages only from these, and the worker answers only them.
  expect(manifest.externally_connectable).toEqual({ matches: ["https://critiqs.app/*"] });
});

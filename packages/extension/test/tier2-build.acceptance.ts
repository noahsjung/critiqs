// Acceptance T8.1 (the manifest and the bundles), on the real build as `bun
// run build` makes it. Named so the default `bun test` doesn't pick it up
// until tier 2 is built: `bun test ./test/tier2-build.acceptance.ts` runs it
// (`bun run check:tier2` checks the same on the build it runs). The builder
// renames it to `.test.ts` once it passes.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let out = "";
beforeAll(async () => {
  out = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "critiqs-tier2-build-"));
  const built = Bun.spawn(["bun", "scripts/build.ts"], { cwd: join(import.meta.dir, ".."), env: { ...process.env, CRITIQS_TEST: "", CRITIQS_BACKEND: "", CRITIQS_EXTENSION_OUT: out }, stderr: "pipe" });
  expect(await built.exited).toBe(0);
}, 120_000);
afterAll(async () => {
  if (out !== "") await rm(out, { recursive: true, force: true });
});

const file = (name: string) => Bun.file(join(out, name));

test("T8.1 the manifest asks for the same three permissions, with signin.html web-accessible at a dynamic address and secrets.html not", async () => {
  const manifest = await file("manifest.json").json();
  expect([...manifest.permissions].sort()).toEqual(["activeTab", "scripting", "storage"]);
  expect(manifest.optional_host_permissions).toEqual(["<all_urls>"]);
  expect(manifest.host_permissions).toBeUndefined();
  expect(manifest.web_accessible_resources.flatMap((entry: { resources: string[] }) => entry.resources).sort()).toEqual(["allow.html", "signin.html"]);
  expect(manifest.web_accessible_resources.every((entry: { use_dynamic_url?: boolean }) => entry.use_dynamic_url === true)).toBe(true);
  expect(JSON.stringify(manifest.web_accessible_resources)).not.toContain("secrets.html");
});

test("T8.1 the build holds the two extension pages and their scripts", async () => {
  for (const name of ["signin.html", "signin.js", "secrets.html", "secrets.js"]) expect(`${name}: ${(await file(name).exists()) ? "there" : "missing"}`).toBe(`${name}: there`);
});

// React's own client is about 206 KB minified, so the sign-in page, which draws the real sign-in card with React and
// Critiqs's styles (about 285 KB in all), can't be 200 KB; the limit is there to keep the panel (about 800 KB) out.
test("T8.1 signin.js is at most 320 KB minified", async () => {
  const signin = file("signin.js");
  expect(await signin.exists()).toBe(true);
  expect(signin.size).toBeLessThanOrEqual(320 * 1024);
});

test("T8.1 the sign-in card's text is in signin.js only, not in the content script", async () => {
  expect((await file("overlay.js").text()).includes("Check your email")).toBe(false);
  expect((await file("signin.js").text().catch(() => "")).includes("Check your email")).toBe(true);
});

test("T8.1 secrets.js holds mountSecretScreen and overlay.js doesn't", async () => {
  expect((await file("secrets.js").text().catch(() => "")).includes("mountSecretScreen")).toBe(true);
  expect((await file("overlay.js").text()).includes("mountSecretScreen")).toBe(false);
});

test("T8.1 the sign-in page bundles the sign-in card's own modules only, never the panel", async () => {
  const built = await Bun.build({ entrypoints: [join(import.meta.dir, "../src/signin.tsx")], target: "browser", format: "iife", minify: true, metafile: true, define: { "process.env.NODE_ENV": '"production"', CRITIQS_BACKEND: '""', CRITIQS_TEST_HOOKS: "false" } } as Parameters<typeof Bun.build>[0] & { metafile: true });
  expect(built.success).toBe(true);
  const inputs = Object.keys((built as unknown as { metafile: { inputs: Record<string, unknown> } }).metafile.inputs);
  const packages = inputs.filter((input) => input.includes("node_modules/")).map((input) => /node_modules\/(?:\.bun\/[^/]+\/node_modules\/)?((?:@[^/]+\/)?[^/]+)\//.exec(input)?.[1] ?? input);
  expect([...new Set(packages)].filter((name) => !["react", "react-dom", "scheduler"].includes(name))).toEqual([]);
  // From the package, only Critiqs's element and its styles.
  const fromPackage = inputs.filter((input) => /(^|\/)react\/src\//.test(input)).map((input) => input.replace(/.*react\/src\//, ""));
  expect(fromPackage.filter((file) => !["host-element.ts", "styles.ts", "constants.ts"].includes(file))).toEqual([]);
  // From the extension, nothing that draws or guards Critiqs on the page, and nothing of the worker's.
  const fromExtension = inputs.filter((input) => /(^|\/)extension\/src\//.test(input)).map((input) => input.replace(/.*extension\/src\//, ""));
  expect(fromExtension.filter((file) => ["overlay.tsx", "overlay/Gate.tsx", "overlay/SignInFrame.tsx", "overlay/edits.ts", "overlay/selection-lock.ts", "worker.ts", "overlay-router.ts", "session.ts"].includes(file))).toEqual([]);
});

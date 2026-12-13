import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Glob } from "bun";
import { captureDomBaseline, resetDomState } from "./dom-isolation-guard.ts";

const ROOT = join(import.meta.dir, "..");
const GUARD = join(import.meta.dir, "dom-isolation-guard.ts");
const GUARD_IMPORT = 'import "../../../scripts/dom-isolation-guard.ts";';
const REGISTRATOR = Bun.resolveSync("@happy-dom/global-registrator", join(ROOT, "packages/core"));

// Workspaces whose `package.json` is not changed without triggering a package release
// (`packages/core` is bundled into released packages). Every Happy DOM workspace must still
// preload `dom-isolation-guard.ts`; all non-exempt Happy DOM workspaces must also pass `--isolate`.
const ISOLATE_FLAG_EXEMPT = new Set(["packages/core"]);

/** Finds workspaces under `root` that use Happy DOM without preloading `dom-isolation-guard.ts` or isolating test files. */
export async function workspacesMissingDomIsolation(root: string): Promise<string[]> {
  const missing: string[] = [];
  const workspaces = new Set<string>();
  for (const pattern of ["packages/*/package.json", "apps/*/package.json", "examples/*/package.json"]) {
    for await (const manifest of new Glob(pattern).scan(root)) {
      workspaces.add(manifest.slice(0, -"/package.json".length));
    }
  }
  for (const workspace of [...workspaces].sort()) {
    const manifest = (await Bun.file(join(root, workspace, "package.json")).json()) as {
      scripts?: Record<string, string>;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const hasHappyDomDep =
      "@happy-dom/global-registrator" in (manifest.dependencies ?? {}) ||
      "@happy-dom/global-registrator" in (manifest.devDependencies ?? {});
    const bunfigPath = join(root, workspace, "bunfig.toml");
    const bunfigText = (await Bun.file(bunfigPath).exists()) ? await readFile(bunfigPath, "utf8") : "";
    const preloads = [...bunfigText.matchAll(/"(\.\/[^"]+)"/g)].map((match) => match[1]!);
    const sources = await Promise.all(preloads.map((path) => readFile(join(root, workspace, path), "utf8")));
    const loadsDom = hasHappyDomDep || sources.some((source) => source.includes("GlobalRegistrator"));
    if (!loadsDom) continue;

    const loadsGuard = sources.some((source) => source.includes(GUARD_IMPORT));
    if (!loadsGuard) {
      missing.push(
        `${workspace}: uses @happy-dom/global-registrator without preloading \`${GUARD_IMPORT}\` from its bunfig.toml test setup.`,
      );
    }

    const testScript = manifest.scripts?.test ?? "";
    const hasIsolate = /(?:^|\s)--isolate(?:\s|$)/.test(testScript);
    if (!ISOLATE_FLAG_EXEMPT.has(workspace) && !hasIsolate) {
      missing.push(
        `${workspace}: Happy DOM test script \`${testScript}\` omits \`--isolate\`, allowing cross-file global state leakage.`,
      );
    }

    if (!hasIsolate) {
      for await (const testFile of new Glob("test/**/*.{ts,tsx}").scan(join(root, workspace))) {
        const text = await readFile(join(root, workspace, testFile), "utf8");
        if (/\bpreserveDomBetweenTests\s*\(/.test(text)) {
          missing.push(
            `${workspace}/${testFile}: calls \`preserveDomBetweenTests()\` in a workspace whose test script omits \`--isolate\`, so the opt-out would leak across files.`,
          );
        }
      }
    }
  }
  return missing;
}

test("every Happy DOM workspace preloads the DOM isolation guard and isolates test files", async () => {
  expect(typeof captureDomBaseline).toBe("function");
  expect(typeof resetDomState).toBe("function");
  expect(await workspacesMissingDomIsolation(ROOT)).toEqual([]);
});

test("workspacesMissingDomIsolation catches a Happy DOM workspace missing the preload or --isolate", async () => {
  const dir = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "dom-isolation-workspaces-"));
  try {
    const web = join(dir, "apps/web");
    const ext = join(dir, "packages/extension");
    const core = join(dir, "packages/core");
    await Bun.write(
      join(web, "package.json"),
      JSON.stringify({ scripts: { test: "bun test" }, devDependencies: { "@happy-dom/global-registrator": "^21.0.0" } }),
    );
    await Bun.write(join(web, "bunfig.toml"), '[test]\npreload = ["./test/setup-dom.ts"]\n');
    await Bun.write(
      join(web, "test/setup-dom.ts"),
      'import { GlobalRegistrator } from "@happy-dom/global-registrator";\nGlobalRegistrator.register();\n',
    );
    await Bun.write(
      join(ext, "package.json"),
      JSON.stringify({ scripts: { test: "bun test" }, devDependencies: { "@happy-dom/global-registrator": "^21.0.0" } }),
    );
    await Bun.write(join(ext, "bunfig.toml"), '[test]\npreload = ["./test/setup-dom.ts"]\n');
    await Bun.write(
      join(ext, "test/setup-dom.ts"),
      `import { GlobalRegistrator } from "@happy-dom/global-registrator";\n${GUARD_IMPORT}\nGlobalRegistrator.register();\n`,
    );
    await Bun.write(
      join(core, "package.json"),
      JSON.stringify({ scripts: { test: "bun test" }, devDependencies: { "@happy-dom/global-registrator": "^21.0.0" } }),
    );
    await Bun.write(join(core, "bunfig.toml"), '[test]\npreload = ["./test/setup-dom.ts"]\n');
    await Bun.write(
      join(core, "test/setup-dom.ts"),
      `import { GlobalRegistrator } from "@happy-dom/global-registrator";\n${GUARD_IMPORT}\nGlobalRegistrator.register();\n`,
    );
    await Bun.write(
      join(core, "test/bad.test.ts"),
      'import { preserveDomBetweenTests } from "../../../scripts/dom-isolation-guard.ts";\npreserveDomBetweenTests();\n',
    );

    expect(await workspacesMissingDomIsolation(dir)).toEqual([
      expect.stringContaining("apps/web: uses @happy-dom/global-registrator without preloading"),
      expect.stringContaining("apps/web: Happy DOM test script `bun test` omits `--isolate`"),
      expect.stringContaining("packages/core/test/bad.test.ts: calls `preserveDomBetweenTests()` in a workspace whose test script omits `--isolate`"),
      expect.stringContaining("packages/extension: Happy DOM test script `bun test` omits `--isolate`"),
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("mutated Happy DOM globals do not leak across tests, including with a custom initial URL", async () => {
  for (const [label, registerCall, expectedUrl] of [
    ["default about:blank", "GlobalRegistrator.register();", "about:blank"],
    ["custom origin", 'GlobalRegistrator.register({ url: "http://localhost:4200/" });', "http://localhost:4200/"],
  ] as const) {
    const dir = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "dom-isolation-leak-"));
    try {
      await writeFile(
        join(dir, "setup.ts"),
        `import { GlobalRegistrator } from ${JSON.stringify(REGISTRATOR)};\nimport ${JSON.stringify(GUARD)};\n${registerCall}\n`,
      );
      await writeFile(
        join(dir, "leak.test.ts"),
        `import { expect, test } from "bun:test";
test("mutates shared DOM globals", () => {
  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL("https://critiqs.app/r/secret?token=1#frag");
  window.history.replaceState({ leaked: true }, "", "/leaked");
  window.history.replaceState = () => { throw new Error("stubbed"); };
  window.history.pushState = () => { throw new Error("stubbed"); };
  document.title = "Secret Acme Project";
  Object.defineProperty(document, "referrer", { value: "https://google.com/search?q=secret", configurable: true });
  document.cookie = "sid=leaked; path=/";
  localStorage.setItem("k", "leaked");
  sessionStorage.setItem("s", "leaked");
  document.body.innerHTML = "<div id='leftover'>dirty</div>";
});

test("starts from a clean DOM baseline", () => {
  expect(window.location.href).toBe(${JSON.stringify(expectedUrl)});
  expect(window.history.state).toBeNull();
  expect(() => window.history.replaceState(null, "", ${JSON.stringify(expectedUrl)})).not.toThrow();
  expect(() => window.history.pushState(null, "", ${JSON.stringify(expectedUrl)})).not.toThrow();
  expect(document.title).toBe("");
  expect(document.referrer).toBe("");
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.length).toBe(0);
  expect(document.body.innerHTML).toBe("");
  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL("https://critiqs.app/clean");
  expect(document.cookie).toBe("");
});
`,
      );
      const run = Bun.spawnSync(["bun", "test", "--preload", "./setup.ts", "./leak.test.ts"], {
        cwd: dir,
        env: process.env,
        timeout: 30_000,
      });
      const output = run.stdout.toString() + run.stderr.toString();
      expect([label, run.exitCode, output]).toEqual([label, 0, expect.stringContaining("2 pass")]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

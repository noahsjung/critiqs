// Builds site/demo.js from site-src/demo/entry.tsx with zero changes to packages/.
//
//   bun site-src/build-demo.mjs           write site/demo.js
//   bun site-src/build-demo.mjs --check   exit 1 if site/demo.js differs from a fresh build

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const HERE = import.meta.dir;
const ENTRY = join(HERE, "demo", "entry.tsx");
const OUT = join(HERE, "..", "site", "demo.js");
const REACT_PKG = join(HERE, "..", "packages", "react");

// Resolve shared React and workspace packages from packages/react so site-src/demo
// shares the single React runtime and builds cleanly without a separate site-src install.
// Also swap packages/react's capture helper for site-src/demo/capture.ts inside the demo bundle.
const workspaceResolvePlugin = {
  name: "critiqs-demo-workspace-resolve",
  setup(build) {
    build.onResolve({ filter: /^(react|react-dom|@critiqs\/core|modern-screenshot)(\/.*)?$/ }, (args) => ({
      path: Bun.resolveSync(args.path, REACT_PKG),
    }));
    build.onResolve({ filter: /^\.\.?\/capture\.ts$/ }, (args) => {
      if (args.importer.replace(/\\/g, "/").includes("/packages/react/src/")) {
        return { path: join(HERE, "demo", "capture.ts") };
      }
      return undefined;
    });
  },
};

const built = await Bun.build({
  entrypoints: [ENTRY],
  target: "browser",
  format: "esm",
  minify: true,
  jsx: { runtime: "automatic", development: false },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  plugins: [workspaceResolvePlugin],
});

if (!built.success) {
  throw new AggregateError(built.logs, "Critiqs landing demo bundle build failed.");
}

const code = await built.outputs[0].text();
const check = process.argv.includes("--check");

if (check) {
  if (!existsSync(OUT) || readFileSync(OUT, "utf8") !== code) {
    console.error("site/demo.js is out of date with site-src/demo. Run `bun site-src/build-demo.mjs` and commit the result.");
    process.exit(1);
  }
  console.log(`site/demo.js is up to date (${Buffer.byteLength(code)} bytes).`);
} else {
  await Bun.write(OUT, code);
  console.log(`Wrote site/demo.js (${Buffer.byteLength(code)} bytes).`);
}

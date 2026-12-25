// Builds site/demo.js from site-src/demo/entry.tsx with zero changes to packages/.
//
//   bun site-src/build-demo.mjs           write site/demo.js
//   bun site-src/build-demo.mjs --check   exit 1 if site/demo.js differs from a fresh build

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

const HERE = import.meta.dir;
const ROOT = join(HERE, "..");
const ENTRY = join(HERE, "demo", "entry.tsx");
const OUT = join(ROOT, "site", "demo.js");
const REACT_PKG = join(ROOT, "packages", "react");

// Resolve shared React and workspace packages from packages/react so site-src/demo
// shares the single React runtime and builds cleanly without a separate site-src install.
const workspaceResolvePlugin = {
  name: "critiqs-demo-workspace-resolve",
  setup(build) {
    build.onResolve({ filter: /^(react|react-dom|@critiqs\/core)(\/.*)?$/ }, (args) => ({
      path: Bun.resolveSync(args.path, REACT_PKG),
    }));
  },
};

/**
 * What the demo can never open, so its code stays out of site/demo.js: each
 * entry is one import statement in packages/react/src. `leave` names what is
 * replaced by a function that throws; `keep` names what the importer still
 * gets from the real file. `closedBy` is what keeps it unreachable, set in
 * site-src/demo/; scripts/landing-demo.test.ts checks those values. To offer
 * one of these in the demo, remove its entry.
 */
export const LEFT_OUT = [
  { importer: "App.tsx", from: "./ui/mockup/MockupMode.tsx", leave: ["MockupMode"], keep: [], closedBy: "deployment.mockups and transport.mockups" },
  // Freezing the page is Mockup mode's alone: only its panel sends the page layer `copyPage`.
  { importer: "page-layer/layer.tsx", from: "../mockup/freeze.ts", leave: ["freezePage"], keep: ["pageRecordKey"], closedBy: "deployment.mockups and transport.mockups" },
  { importer: "App.tsx", from: "./ui/TagsAiDialog.tsx", leave: ["TagsAiDialog"], keep: [], closedBy: "project.isOwner" },
  { importer: "App.tsx", from: "./ui/OrganizationDialog.tsx", leave: ["OrganizationDialog"], keep: [], closedBy: "deployment.organizationMembers" },
  { importer: "App.tsx", from: "./ui/YourAiDialog.tsx", leave: ["YourAiDialog"], keep: [], closedBy: "deployment.personalAi" },
  {
    importer: "App.tsx",
    from: "./ui/BillingDialog.tsx",
    leave: ["BillingDialog"],
    keep: ["OpenBillingContext", "parseBillingReturn", "removeBillingReturn"],
    closedBy: "deployment.billing and transport.billing",
  },
  { importer: "App.tsx", from: "./ui/YourTrackersDialog.tsx", leave: ["YourTrackersDialog"], keep: [], closedBy: "deployment.tickets and transport.tickets" },
  { importer: "App.tsx", from: "./ui/BulkTickets.tsx", leave: ["BulkCreateTicketsDialog"], keep: [], closedBy: "deployment.tickets and transport.tickets" },
  {
    importer: "ui/ThreadView.tsx",
    from: "./Tickets.tsx",
    leave: ["CreateTicketDialog", "LinkTicketDialog"],
    keep: ["connectedTrackers", "TicketChips", "trackerLabel"],
    closedBy: "deployment.tickets and transport.tickets",
  },
];

const leftOutMessage = (name) => `${name} is left out of the landing demo (site-src/build-demo.mjs).`;

/** Replaces each LEFT_OUT import with a module that has only the names listed for it, so a renamed one fails the build. */
const leaveOutPlugin = {
  name: "critiqs-demo-leave-out",
  setup(build) {
    const src = join(REACT_PKG, "src");
    build.onResolve({ filter: /^\.\.?\// }, (args) => {
      const index = LEFT_OUT.findIndex((entry) => entry.from === args.path && join(src, entry.importer) === args.importer);
      return index === -1 ? undefined : { path: String(index), namespace: "critiqs-demo-left-out" };
    });
    build.onLoad({ filter: /.*/, namespace: "critiqs-demo-left-out" }, (args) => {
      const { importer, from, leave, keep } = LEFT_OUT[Number(args.path)];
      const real = join(src, dirname(importer), from);
      const kept = keep.length === 0 ? "" : `export { ${keep.join(", ")} } from ${JSON.stringify(real)};\n`;
      const left = leave.map((name) => `export function ${name}() { throw new Error(${JSON.stringify(leftOutMessage(name))}); }\n`);
      return { loader: "js", contents: kept + left.join("") };
    });
  },
};

/**
 * Builds the demo bundle and returns its code. Throws when a LEFT_OUT entry no
 * longer replaces anything: an import that moved, or whose name was renamed or
 * is no longer used, would otherwise bring its feature back unnoticed, or
 * leave a stale entry here. `plugins` run first; the tests change sources with them.
 */
export async function buildDemo({ plugins = [] } = {}) {
  const built = await Bun.build({
    entrypoints: [ENTRY],
    target: "browser",
    format: "esm",
    minify: true,
    metafile: true,
    jsx: { runtime: "automatic", development: false },
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [...plugins, workspaceResolvePlugin, leaveOutPlugin],
  });

  if (!built.success) {
    throw new AggregateError(built.logs, "Critiqs landing demo bundle build failed.");
  }

  const code = await built.outputs[0].text();
  // Each replacement's message is in the bundle only while its importer uses it.
  const unmatched = LEFT_OUT.flatMap(({ importer, from, leave }) =>
    leave.filter((name) => !code.includes(leftOutMessage(name))).map((name) => `${name}, from "${from}" in packages/react/src/${importer}`),
  );
  if (unmatched.length > 0) {
    throw new Error(`The landing demo no longer leaves out:\n  ${unmatched.join("\n  ")}\nUpdate LEFT_OUT in site-src/build-demo.mjs.`);
  }
  const [output] = Object.values(built.metafile.outputs);
  const inputs = Object.entries(output.inputs).filter(([, { bytesInOutput }]) => bytesInOutput > 0);
  return { code, files: inputs.map(([path]) => relative(ROOT, join(process.cwd(), path))) };
}

if (import.meta.main) {
  const { code } = await buildDemo();
  if (process.argv.includes("--check")) {
    if (!existsSync(OUT) || readFileSync(OUT, "utf8") !== code) {
      console.error("site/demo.js is out of date with site-src/demo. Run `bun site-src/build-demo.mjs` and commit the result.");
      process.exit(1);
    }
    console.log(`site/demo.js is up to date (${Buffer.byteLength(code)} bytes).`);
  } else {
    await Bun.write(OUT, code);
    console.log(`Wrote site/demo.js (${Buffer.byteLength(code)} bytes).`);
  }
}

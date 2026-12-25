import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const directory = fileURLToPath(new URL("../", import.meta.url));
const out = `${directory}dist/preload`;

await mkdir(out, { recursive: true });

const result = await Bun.build({
  entrypoints: [`${directory}src/preload/preview.ts`],
  outdir: out,
  naming: "preview.cjs",
  target: "node",
  format: "cjs",
  minify: true,
  external: ["electron"],
  jsx: { runtime: "automatic", development: false },
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
});

if (!result.success) {
  throw new AggregateError(result.logs, "Failed to build preview preload bundle.");
}

// Chromium refuses preload/content scripts containing literal Unicode noncharacters
// such as U+FFFE inside regexes from screenshot helpers.
const escapeNoncharacters = (code: string) =>
  code.replace(/[\uFDD0-\uFDEF\uFFFE\uFFFF]/g, (char) => `\\u${char.charCodeAt(0).toString(16).toUpperCase()}`);

const outputPath = `${out}/preview.cjs`;
await Bun.write(outputPath, escapeNoncharacters(await Bun.file(outputPath).text()));
console.log(`Built ${outputPath}`);

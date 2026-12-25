import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";

const require = createRequire(import.meta.url);
const electronPkgJson = require.resolve("electron/package.json");
const electronDir = dirname(electronPkgJson);
const pathFile = join(electronDir, "path.txt");

function installedBinaryPath(): string | null {
  if (!existsSync(pathFile)) return null;
  const binaryRel = readFileSync(pathFile, "utf8").trim();
  if (binaryRel.length === 0) return null;
  const fullPath = join(electronDir, "dist", binaryRel);
  return existsSync(fullPath) ? fullPath : null;
}

const existing = installedBinaryPath();
if (existing !== null) {
  console.log(`Electron binary ready: ${existing}`);
} else {
  const installScript = join(electronDir, "install.js");
  console.log(`Downloading Electron binary via ${installScript}...`);
  const result = spawnSync("node", [installScript], {
    cwd: electronDir,
    stdio: "inherit",
    env: process.env,
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

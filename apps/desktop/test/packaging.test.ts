import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validatePackaging } from "../scripts/validate-packaging.ts";

const DESKTOP_DIR = join(import.meta.dir, "..");
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function copyPackagingFixture(ymlContent: string, plistContent?: string): string {
  const dir = mkdtempSync(join(tmpdir(), "critiqs-packaging-"));
  tempDirs.push(dir);
  writeFileSync(join(dir, "electron-builder.yml"), ymlContent, "utf8");
  if (plistContent !== undefined) {
    mkdirSync(join(dir, "build"), { recursive: true });
    writeFileSync(join(dir, "build", "entitlements.mac.plist"), plistContent, "utf8");
  }
  return dir;
}

describe("validatePackaging", () => {
  test("passes for the repository apps/desktop configuration", () => {
    expect(validatePackaging(DESKTOP_DIR)).toEqual({ ok: true, errors: [] });
  });

  test("catches missing hardenedRuntime, protocol, targets, and entitlements keys", () => {
    const validYml = readFileSync(join(DESKTOP_DIR, "electron-builder.yml"), "utf8");
    const mutatedYml = validYml
      .replace("hardenedRuntime: true", "hardenedRuntime: false")
      .replace("- critiqs", "- other")
      .replace("target: AppImage", "target: deb");
    const dir = copyPackagingFixture(
      mutatedYml,
      `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><false/></dict></plist>`,
    );

    const result = validatePackaging(dir);
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining("critiqs"),
        expect.stringContaining("hardenedRuntime"),
        expect.stringContaining("AppImage"),
        expect.stringContaining("allow-jit"),
        expect.stringContaining("network.client"),
        expect.stringContaining("network.server"),
      ]),
    );
  });

  test("reports missing entitlements plist file", () => {
    const validYml = readFileSync(join(DESKTOP_DIR, "electron-builder.yml"), "utf8");
    const dir = copyPackagingFixture(validYml);
    const result = validatePackaging(dir);
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual([expect.stringContaining("does not exist")]);
  });
});

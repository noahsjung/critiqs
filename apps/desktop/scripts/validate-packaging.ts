import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface PackagingValidationResult {
  ok: boolean;
  errors: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractTargetNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const names: string[] = [];
  for (const item of value) {
    if (typeof item === "string") names.push(item);
    else if (isRecord(item) && typeof item.target === "string") names.push(item.target);
  }
  return names;
}

function hasProtocolScheme(value: unknown, scheme: string): boolean {
  if (!Array.isArray(value)) return false;
  return value.some(
    (entry) => isRecord(entry) && Array.isArray(entry.schemes) && entry.schemes.some((item) => item === scheme),
  );
}

function hasTrueEntitlement(plistContent: string, key: string): boolean {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`<key>\\s*${escaped}\\s*</key>\\s*<true\\s*/>`);
  return pattern.test(plistContent);
}

/** Validates `electron-builder.yml` and macOS entitlements for Critiqs Desktop packaging. */
export function validatePackaging(desktopDir: string): PackagingValidationResult {
  const errors: string[] = [];
  const ymlPath = join(desktopDir, "electron-builder.yml");
  if (!existsSync(ymlPath)) {
    return { ok: false, errors: [`Missing electron-builder.yml at ${ymlPath}`] };
  }

  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(readFileSync(ymlPath, "utf8"));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, errors: [`Failed to parse electron-builder.yml: ${message}`] };
  }

  if (!isRecord(parsed)) {
    return { ok: false, errors: ["electron-builder.yml must parse to a YAML object."] };
  }

  if (typeof parsed.appId !== "string" || parsed.appId.trim() === "") {
    errors.push("Missing or empty appId.");
  }
  if (typeof parsed.productName !== "string" || parsed.productName.trim() === "") {
    errors.push("Missing or empty productName.");
  }
  if (!hasProtocolScheme(parsed.protocols, "critiqs")) {
    errors.push('protocols must register the "critiqs" URL scheme.');
  }

  const mac = isRecord(parsed.mac) ? parsed.mac : null;
  if (mac === null) {
    errors.push("Missing mac packaging configuration.");
  } else {
    if (mac.hardenedRuntime !== true) {
      errors.push("mac.hardenedRuntime must be true.");
    }
    const macTargets = extractTargetNames(mac.target);
    if (!macTargets.includes("dmg")) errors.push('mac.target must include "dmg".');
    if (!macTargets.includes("zip")) errors.push('mac.target must include "zip".');

    if (typeof mac.entitlements !== "string" || mac.entitlements.trim() === "") {
      errors.push("mac.entitlements must point to an entitlements plist file.");
    } else {
      const plistPath = join(desktopDir, mac.entitlements);
      if (!existsSync(plistPath)) {
        errors.push(`mac.entitlements file does not exist: ${mac.entitlements}`);
      } else {
        const plist = readFileSync(plistPath, "utf8");
        if (!hasTrueEntitlement(plist, "com.apple.security.cs.allow-jit")) {
          errors.push("mac entitlements plist must enable com.apple.security.cs.allow-jit.");
        }
        if (!hasTrueEntitlement(plist, "com.apple.security.network.client")) {
          errors.push("mac entitlements plist must enable com.apple.security.network.client.");
        }
        if (!hasTrueEntitlement(plist, "com.apple.security.network.server")) {
          errors.push("mac entitlements plist must enable com.apple.security.network.server.");
        }
      }
    }
  }

  const win = isRecord(parsed.win) ? parsed.win : null;
  if (win === null || !extractTargetNames(win.target).includes("nsis")) {
    errors.push('win.target must include "nsis".');
  }

  const linux = isRecord(parsed.linux) ? parsed.linux : null;
  if (linux === null || !extractTargetNames(linux.target).includes("AppImage")) {
    errors.push('linux.target must include "AppImage".');
  }

  return { ok: errors.length === 0, errors };
}

if (import.meta.main) {
  const desktopDir = join(import.meta.dir, "..");
  const result = validatePackaging(desktopDir);
  if (!result.ok) {
    console.error("Packaging validation failed:");
    for (const error of result.errors) console.error(`- ${error}`);
    process.exit(1);
  }
  console.log("Packaging configuration is valid.");
}

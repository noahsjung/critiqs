import { expect, test } from "bun:test";
import { detectLocalAiProviders, hasAnthropicApiKeyOverride } from "../src/index.ts";
import { result, runner } from "./fixtures.ts";

test("probes four binaries and emits only safe readiness, branding and versions", async () => {
  const sensitive = "never-return-this-api-key-or-account-data";
  const found = await detectLocalAiProviders({
    path: "/official", env: { ANTHROPIC_API_KEY: sensitive, GEMINI_API_KEY: sensitive },
    find: async (name) => `/official/${name}`,
    runner: runner({ async runCommand(command, args) {
      if (args[0] === "--version") {
        if (command.endsWith("claude")) return result("2.1.352 (Claude Code)");
        if (command.endsWith("codex")) return result("", "codex-cli 0.179.0");
        return result("v1.6.0");
      }
      if (command.endsWith("claude")) {
        expect(args).toEqual(["auth", "status"]);
        return result(JSON.stringify({ loggedIn: true, email: sensitive }));
      }
      expect(args).toEqual(["login", "status"]);
      return result("", `Logged in using ChatGPT (${sensitive})`);
    } }),
  });
  expect(found.providers.map(({ label, version, available, ready }) => [label, version, available, ready])).toEqual([
    ["Claude", "2.1.352", true, true], ["Codex", "0.179.0", true, true],
    ["Antigravity (Google)", "1.6.0", true, false], ["Gemini CLI", "1.6.0", true, false],
  ]);
  expect(found.providers[0]?.subtitle).toBe("Runs Claude Code");
  expect(found.providers[0]?.warning).toContain("pay-as-you-go");
  expect(found.providers[2]?.statusText).toContain("agent handoff only");
  expect(found.providers[3]?.statusText).toContain("agent handoff only");
  expect(found.anthropicApiKeyOverride).toBe(true);
  expect(JSON.stringify(found)).not.toContain(sensitive);
  expect(hasAnthropicApiKeyOverride({ ANTHROPIC_API_KEY: " \t" })).toBe(false);
});

test("reports signed-out and missing CLIs independently", async () => {
  const found = await detectLocalAiProviders({
    path: "/official", env: {},
    find: async (name) => name === "gemini" ? null : `/official/${name}`,
    runner: runner({ async runCommand(command, args) {
      if (command.endsWith("/agy")) throw Object.assign(new Error("secret"), { code: "ENOENT" });
      if (args[0] === "--version") return result("0.6.10");
      return command.endsWith("/claude") ? result('{"loggedIn":false}', "", 1) : result("", "Not logged in", 1);
    } }),
  });
  expect(found.providers.map(({ available, ready, statusText }) => [available, ready, statusText])).toEqual([
    [true, false, "Sign in to the CLI."], [true, false, "Sign in to the CLI."],
    [false, false, "The CLI could not start."], [false, false, "CLI not found."],
  ]);
  expect(found.anthropicApiKeyOverride).toBe(false);
});

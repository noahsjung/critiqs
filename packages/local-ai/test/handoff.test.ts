import { expect, test } from "bun:test";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { buildAgentHandoffLaunch, launchAgentForThread, type AgentHandoffRequest } from "../src/index.ts";
import { rpcProcess, runner } from "./fixtures.ts";

const cwd = process.cwd();
const thread: AgentHandoffRequest = {
  provider: "claude", projectId: "project-exact", cwd, target: { kind: "thread", threadId: "thread-exact" },
};
const config = { mcpServers: { critiqs: { command: "critiqs", args: ["mcp"] } } };

test("Claude handoff scopes the prompt and configures MCP while warning about API billing", () => {
  const launch = buildAgentHandoffLaunch(thread, { ANTHROPIC_API_KEY: "secret-payg-key" });
  expect(launch.command).toBe("claude");
  expect(launch.args).toEqual(["--mcp-config", JSON.stringify(config), "--", launch.prompt]);
  expect(launch.cwd).toBe(cwd);
  expect(launch.prompt).toContain('critiqs_thread');
  expect(launch.prompt).toContain('"project-exact"');
  expect(launch.prompt).toContain('"thread-exact"');
  expect(launch.warning).toContain("pay-as-you-go");
  expect(JSON.stringify(launch)).not.toContain("secret-payg-key");
});

test("Codex handoff passes literal MCP overrides and focuses a mockup and its thread", () => {
  const launch = buildAgentHandoffLaunch({
    ...thread, provider: "codex", model: "selected", mcpCommand: '/test paths/critiqs',
    mcpArgs: ["mcp", '"quoted"'], target: { kind: "mockup", mockupId: "mockup-exact", threadId: "thread-exact" },
  }, {});
  expect(launch.args).toEqual([
    "-C", cwd, "--model=selected", "-c", 'mcp_servers.critiqs.command="/test paths/critiqs"',
    "-c", 'mcp_servers.critiqs.args=["mcp", "\\"quoted\\""]', "--", launch.prompt,
  ]);
  expect(launch.prompt).toContain('critiqs_mockup');
  expect(launch.prompt).toContain('"project-exact"');
  expect(launch.prompt).toContain('"mockup-exact"');
  expect(launch.prompt).toContain('"thread-exact"');
});

for (const provider of ["agy", "gemini"] as const) {
  test(`${provider} prepares interactive handoff and removes its temporary MCP settings on exit`, async () => {
    const input = { ...thread, provider };
    const launch = buildAgentHandoffLaunch(input, {});
    expect(launch.args).toEqual([
      ...(provider === "agy" ? ["--add-dir", cwd] : []),
      "--prompt-interactive", launch.prompt,
    ]);
    expect(JSON.parse(launch.mcpSettings!)).toEqual(config);
    const mock = rpcProcess(() => {});
    let settings = "";
    const result = await launchAgentForThread(input, {
      env: {}, path: "/official", find: async (name) => `/official/${name}`,
      runner: runner({ spawnProcess(command, args, options) {
        expect(command).toBe(`/official/${provider}`);
        expect(args).toEqual(launch.args);
        expect(options?.stdio).toBe("inherit");
        settings = provider === "agy"
          ? join(options!.cwd!, ".agents", "mcp_config.json")
          : options!.env!.GEMINI_CLI_SYSTEM_DEFAULTS_PATH!;
        if (provider === "gemini") expect(options?.cwd).toBe(cwd);
        return mock.child;
      } }),
    });
    expect(result).toMatchObject({ ok: true, pid: 142 });
    expect(JSON.parse(await readFile(settings, "utf8"))).toEqual(config);
    mock.exit({ exitCode: 0, signal: null });
    for (let poll = 0; poll < 20; poll++) {
      if (!await stat(settings).catch(() => null)) break;
      await Bun.sleep(5);
    }
    await expect(stat(settings)).rejects.toMatchObject({ code: "ENOENT" });
  });
}

test("rejects invalid IDs and working directories before spawn", async () => {
  for (const input of [
    { ...thread, projectId: " " }, { ...thread, cwd: "relative" }, { ...thread, cwd: "/bad\0path" },
    { ...thread, target: { kind: "thread" as const, threadId: "\0" } },
    { ...thread, target: { kind: "mockup" as const, mockupId: "" } },
    { ...thread, target: { kind: "mockup" as const, mockupId: "m", threadId: " " } },
    { ...thread, provider: "gemini" as const, model: "--yolo" },
    { ...thread, model: "-v" },
  ]) {
    expect(() => buildAgentHandoffLaunch(input, {})).toThrow();
    expect(await launchAgentForThread(input, { runner: runner({}) })).toMatchObject({ ok: false });
  }
});

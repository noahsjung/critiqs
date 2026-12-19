import { expect, test } from "bun:test";
import { readFile, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  createLocalAiBridge, createLocalStructuredModel, extractJsonPayload, mapCliFailureToAiError,
  nodeProcessRunner, ProcessFailure, validateAgainstSchema, type LocalAiProviderId,
} from "../src/index.ts";
import { answer, request, result, rpcProcess, runner, type Frame } from "./fixtures.ts";

const path = "/official";
const find = async (name: string) => `${path}/${name}`;
const defaults = { path, find, cwd: process.cwd(), env: {} };

test("Claude uses the subscription-compatible structured flags and stdin", async () => {
  const model = createLocalStructuredModel({
    ...defaults, provider: "claude", model: "sonnet",
    runner: runner({ async runCommand(command, args, options) {
      expect(command).toBe("/official/claude");
      expect(args).toEqual([
        "-p", "--output-format", "json", "--json-schema", JSON.stringify(request.schema),
        "--system-prompt", request.system, "--tools", "", "--no-session-persistence",
        "--strict-mcp-config", "--model=sonnet",
      ]);
      expect(args).not.toContain("--bare");
      expect(options?.input).toBe(request.prompt);
      return result(JSON.stringify({ type: "result", structured_output: answer }));
    } }),
  });
  expect((await model.generate(request)).output).toEqual(answer);
});

for (const provider of ["agy", "gemini"] as const) {
  test(`${provider} CLI requests JSON and reads the structured envelope`, async () => {
    const model = createLocalStructuredModel({
      ...defaults, provider, model: "selected",
      runner: runner({ async runCommand(command, args, options) {
        expect(command).toBe(`/official/${provider}`);
        expect(args).toContain(provider === "agy" ? "stream-json" : "json");
        expect(args.slice(-1)).toEqual(["--model=selected"]);
        expect(options?.input).toContain(request.system);
        expect(options?.input).toContain(request.prompt);
        if (provider === "gemini") expect(options?.input).toContain(JSON.stringify(request.schema));
        else expect(args).toContain("--disable-slash-commands");
        const payload = "```json\n" + JSON.stringify(answer) + "\n```";
        if (provider === "gemini") return result(JSON.stringify({ response: payload, stats: {} }));
        expect(JSON.parse(options!.input!)).toMatchObject({ event: "user", message: { content: expect.stringContaining(request.prompt) } });
        expect(args).not.toContain(request.prompt);
        return result([
          JSON.stringify({ event: "init" }),
          JSON.stringify({ event: "result", result: { conversation_id: "id", status: "SUCCESS", structured_output: answer } }),
        ].join("\n"));
      } }),
    });
    expect((await model.generate(request)).output).toEqual(answer);
  });
}

test("extracts raw and fenced JSON and preserves schema-valid result fields", () => {
  expect(extractJsonPayload('{"ok":true}')).toEqual(answer);
  expect(extractJsonPayload('Here it is:\n```json\n{"ok":true}\n```')).toEqual(answer);
  expect(extractJsonPayload(JSON.stringify({ response: JSON.stringify(answer), stats: {} }), { type: "object" })).toEqual(answer);
  expect(extractJsonPayload('{"response":"hello"}', { type: "object", required: ["response"] })).toEqual({ response: "hello" });
});

test("validates nested schemas, union types, enums, integer and own required fields", () => {
  const schema = {
    type: "object", required: ["items"], additionalProperties: false,
    properties: { items: { type: "array", items: { anyOf: [{ type: "integer" }, { type: ["null", "string"], enum: [null, "yes"] }] } } },
  };
  expect(validateAgainstSchema({ items: [1, "yes", null] }, schema)).toBe(true);
  expect(validateAgainstSchema({ items: [1.5] }, schema)).toBe(false);
  expect(validateAgainstSchema({ items: ["no"] }, schema)).toBe(false);
  expect(validateAgainstSchema({ items: [], extra: 1 }, schema)).toBe(false);
  expect(validateAgainstSchema(Object.create({ items: [] }), schema)).toBe(false);
});

const failures = [
  ["invalid JSON", () => result("invalid"), "capability"],
  ["schema validation", () => result('{"ok":false}'), "capability"],
  ["timeout", () => { throw new ProcessFailure("timeout"); }, "network"],
  ["process killed", () => result("", "", null, "SIGKILL"), "network"],
  ["auth", () => result("", "401 unauthorized sensitive-value", 1), "auth"],
  ["rate-limit", () => result("", "429 Too many requests sensitive-value", 1), "rate-limit"],
  ["missing binary on spawn", () => { throw Object.assign(new Error("sensitive-value"), { code: "ENOENT" }); }, "config"],
] as const;
for (const [name, respond, code] of failures) {
  test(`maps ${name} to a safe ${code} error`, async () => {
    const model = createLocalStructuredModel({
      ...defaults, provider: "claude", runner: runner({ async runCommand() { return respond(); } }),
    });
    await expect(model.generate(request)).rejects.toMatchObject({ name: "AiError", code, message: expect.not.stringContaining("sensitive-value") });
  });
}

test("calls request.parse even after schema validation and reports null or thrown parser failures", async () => {
  const model = createLocalStructuredModel({
    ...defaults, provider: "claude", runner: runner({ async runCommand() { return result(JSON.stringify(answer)); } }),
  });
  let calls = 0;
  for (const parse of [() => null, () => { throw new Error("private parser detail"); }]) {
    await expect(model.generate({ ...request, parse: () => { calls++; return parse(); } })).rejects.toMatchObject({ code: "capability" });
  }
  expect(calls).toBe(2);
});

test("a refused beforeSend check or already aborted signal stops provider execution", async () => {
  let sent = 0;
  const options = {
    ...defaults, provider: "claude" as const,
    runner: runner({ async runCommand() { sent++; return result(JSON.stringify(answer)); } }),
  };
  await expect(createLocalStructuredModel(options).generate({
    ...request, beforeSend: async () => { throw new DOMException("refused", "AbortError"); },
  })).rejects.toMatchObject({ code: "network" });
  await expect(createLocalStructuredModel({ ...options, signal: AbortSignal.abort() }).generate(request)).rejects.toMatchObject({ code: "network" });
  expect(sent).toBe(0);
});

test("Codex exec passes a private schema, reads the last message and removes temp files on success and failure", async () => {
  let directory = "";
  let fail = false;
  const model = createLocalStructuredModel({
    ...defaults, provider: "codex", model: "selected", siwcEnv: async () => ({ TEST_SIWC_HANDOFF: "local-hook" }),
    runner: runner({ async runCommand(command, args, options) {
      expect(command).toBe("/official/codex");
      const schemaPath = args[args.indexOf("--output-schema") + 1]!;
      const outputPath = args[args.indexOf("--output-last-message") + 1]!;
      directory = dirname(schemaPath);
      expect((await stat(schemaPath)).mode & 0o777).toBe(0o600);
      expect(JSON.parse(await readFile(schemaPath, "utf8"))).toEqual(request.schema);
      expect(args).toContain("--ephemeral");
      expect(args).toContain("read-only");
      expect(args).toContain("features.shell_tool=false");
      expect(args).toContain("features.unified_exec=false");
      expect(args).toContain("mcp_servers={}");
      expect(args.slice(-2)).toEqual(["--model=selected", "-"]);
      expect(options?.input).toContain(request.prompt);
      expect(options?.env?.TEST_SIWC_HANDOFF).toBe("local-hook");
      if (fail) return result("", "auth: 401", 1);
      await writeFile(outputPath, JSON.stringify(answer));
      return result("Ignored CLI transcript");
    } }),
  });
  expect((await model.generate(request)).output).toEqual(answer);
  await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
  fail = true;
  await expect(model.generate(request)).rejects.toMatchObject({ code: "auth" });
  await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
  expect(process.env.TEST_SIWC_HANDOFF).toBeUndefined();
});

for (const [provider, args] of [["agy", ["acp", "--stdio"]], ["gemini", ["--acp"]]] as const) {
  test(`${provider} ACP streams assistant chunks, ignores thought chunks and refuses agent permission requests`, async () => {
    const mock = rpcProcess((frame, emit) => {
      expect(frame.jsonrpc).toBe("2.0");
      const reply = (body: Frame) => ({ jsonrpc: "2.0", id: frame.id, result: body });
      const update = (sessionUpdate: string, text: string) => ({
        jsonrpc: "2.0", method: "session/update", params: { sessionId: "session", update: { sessionUpdate, content: { type: "text", text } } },
      });
      if (frame.method === "initialize") emit(reply({ protocolVersion: 1 }));
      if (frame.method === "session/new") emit(reply({ sessionId: "session" }));
      if (frame.method === "session/prompt") emit(
        { jsonrpc: "2.0", method: "session/request_permission", id: "permission", params: {} },
        update("agent_thought_chunk", "internal thought"), update("agent_message_chunk", '{"ok"'),
        update("agent_message_chunk", ":true}"), reply({ stopReason: "end_turn" }),
      );
    });
    const model = createLocalStructuredModel({
      ...defaults, provider, agyMode: "acp", geminiMode: "acp",
      runner: runner({ spawnProcess(command, flags) {
        expect(command).toBe(`/official/${provider}`);
        expect(flags).toEqual(args);
        return mock.child;
      } }),
    });
    expect((await model.generate(request)).output).toEqual(answer);
    expect(mock.sent.map((frame) => frame.method)).toEqual(["initialize", "session/new", "session/prompt", undefined]);
    expect(mock.sent.at(-1)?.result).toEqual({ outcome: { outcome: "cancelled" } });
    expect(mock.terminated()).toBe(true);
  });
}

test("Codex app-server waits for the matching turn and selects its final answer", async () => {
  const mock = rpcProcess((frame, emit) => {
    const reply = (body: Frame) => ({ id: frame.id, result: body });
    if (frame.method === "initialize") emit(reply({}));
    if (frame.method === "thread/start") {
      expect(frame.params).toMatchObject({
        config: { "features.shell_tool": false, "features.unified_exec": false, mcp_servers: {} },
      });
      emit(reply({ thread: { id: "thread" } }));
    }
    if (frame.method === "turn/start") {
      expect(frame.params).toMatchObject({ threadId: "thread", outputSchema: request.schema });
      const item = (threadId: string, phase: string, text: string) => ({
        method: "item/completed", params: { threadId, turnId: "turn", item: { type: "agentMessage", phase, text } },
      });
      emit(
        reply({ turn: { id: "turn" } }),
        item("thread", "final_answer", JSON.stringify(answer)), item("other", "final_answer", "unrelated"),
        item("thread", "commentary", "ignored"),
        { method: "turn/completed", params: { threadId: "thread", turn: { id: "turn", status: "completed" } } },
      );
    }
  });
  const model = createLocalStructuredModel({
    ...defaults, provider: "codex", codexMode: "app-server",
    runner: runner({ spawnProcess(command, args) {
      expect(command).toBe("/official/codex");
      expect(args).toEqual([
        "app-server", "--listen", "stdio://",
        "-c", "features.shell_tool=false", "-c", "features.unified_exec=false", "-c", "mcp_servers={}",
      ]);
      return mock.child;
    } }),
  });
  expect((await model.generate(request)).output).toEqual(answer);
  expect(mock.sent.map((frame) => frame.method)).toEqual(["initialize", "initialized", "thread/start", "turn/start"]);
  expect(mock.terminated()).toBe(true);
});

test("an ACP deadline tears down the spawned process", async () => {
  const mock = rpcProcess(() => {});
  const model = createLocalStructuredModel({
    ...defaults, provider: "agy", agyMode: "acp", timeoutMs: 50,
    runner: runner({ spawnProcess() { return mock.child; } }),
  });
  await expect(model.generate(request)).rejects.toMatchObject({ code: "network" });
  expect(mock.terminated()).toBe(true);
});

test("the real runner bounds output, aborts and kills a timed-out process", async () => {
  const command = process.execPath;
  await expect(nodeProcessRunner.runCommand(command, ["-e", "process.stdout.write('x'.repeat(2000))"], {
    maxOutputBytes: 100,
  })).rejects.toMatchObject({ kind: "output-limit" });
  await expect(nodeProcessRunner.runCommand(command, ["-e", "setInterval(() => {}, 1000)"], { timeoutMs: 35 }))
    .rejects.toMatchObject({ kind: "timeout" });
  const controller = new AbortController();
  const running = nodeProcessRunner.runCommand(command, ["-e", "setInterval(() => {}, 1000)"], { signal: controller.signal });
  setTimeout(() => controller.abort(), 25);
  await expect(running).rejects.toMatchObject({ kind: "abort" });
});

test("the local bridge connection test uses testRequest and supports JSON null over structured requests", async () => {
  let send = 0;
  const bridge = createLocalAiBridge({
    ...defaults, runner: runner({ async runCommand() { return result(send++ === 0 ? '{"status":"ok"}' : "null"); } }),
  });
  expect(await bridge.testProvider?.("claude")).toMatchObject({ ok: true });
  expect(await bridge.generateStructured({
    provider: "claude", task: "test", system: "", prompt: "null", schema: { type: "null" },
  })).toEqual({ ok: true, output: null });
});

test("maps unsupported flags and model errors without revealing diagnostics", () => {
  const provider: LocalAiProviderId = "codex";
  expect(mapCliFailureToAiError(provider, result("", "unknown option KEY", 1)).code).toBe("config");
  expect(mapCliFailureToAiError(provider, result("", "model selected not found", 1)).code).toBe("model");
});

test("rejects dash-prefixed model names before spawning any CLI", async () => {
  let spawned = 0;
  const guardRunner = runner({ async runCommand() { spawned++; return result("{}"); } });
  expect(() => createLocalStructuredModel({ ...defaults, provider: "gemini", model: "--yolo", runner: guardRunner })).toThrow();
  const bridge = createLocalAiBridge({ ...defaults, runner: guardRunner });
  expect(await bridge.generateStructured({
    provider: "gemini", model: "--yolo", task: "test", system: "", prompt: "hi", schema: { type: "object" },
  })).toMatchObject({ ok: false, code: "model" });
  expect(await bridge.testProvider?.("gemini", "-x")).toMatchObject({ ok: false, code: "model" });
  expect(spawned).toBe(0);
});

test("defaults CLI deadlines by task unless overridden", async () => {
  const seen: number[] = [];
  const timedRunner = runner({ async runCommand(_cmd, _args, options) {
    seen.push(options?.timeoutMs ?? 0);
    return result(JSON.stringify({ type: "result", structured_output: answer }));
  } });
  const model = createLocalStructuredModel({ ...defaults, provider: "claude", runner: timedRunner });
  await model.generate({ ...request, task: "mockup" });
  await model.generate({ ...request, task: "ticket" });
  await model.generate({ ...request, task: "search" });
  expect(seen[0]).toBeGreaterThan(100_000);
  expect(seen[0]).toBeLessThanOrEqual(120_000);
  expect(seen[1]).toBeGreaterThan(45_000);
  expect(seen[1]).toBeLessThanOrEqual(60_000);
  expect(seen[2]).toBeGreaterThan(20_000);
  expect(seen[2]).toBeLessThanOrEqual(30_000);
  await createLocalStructuredModel({ ...defaults, provider: "claude", timeoutMs: 5_000, runner: timedRunner })
    .generate({ ...request, task: "mockup" });
  expect(seen[3]).toBeGreaterThan(1_000);
  expect(seen[3]).toBeLessThanOrEqual(5_000);
});

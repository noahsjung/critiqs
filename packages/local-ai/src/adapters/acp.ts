import type { LocalAiProviderId, StructuredRequest } from "@critiqs/core";
import { mapCliFailureToAiError } from "../errors.ts";
import { MAX_OUTPUT_BYTES, nodeProcessRunner, ProcessFailure, withProcessDeadline, type RunningProcess } from "../runner.ts";
import { type AdapterOptions, promptWithSystem } from "./command.ts";
import { jsonObject } from "./json.ts";

type Message = Record<string, unknown>;
type Notification = (method: string, params: Message) => void;
type Request = Pick<StructuredRequest<unknown>, "system" | "prompt" | "schema">;

function rpcError(value: unknown): Error {
  const error = jsonObject(value);
  return new ProcessFailure("exit", { stderr: typeof error?.message === "string" ? error.message : "" });
}

function requiredId(value: unknown): string {
  if (typeof value !== "string" || !value) throw new ProcessFailure("parse");
  return value;
}

function connect(child: RunningProcess, fail: (error: unknown) => void) {
  if (!child.stdin || !child.stdout || !child.stderr) throw new ProcessFailure("parse");
  const { stdin, stdout, stderr } = child;
  const pending = new Map<number, { resolve: (value: Message) => void; reject: (error: unknown) => void }>();
  let nextId = 0;
  let bytes = 0;
  let line = "";
  let diagnostics = "";
  let onNotification: Notification = () => {};
  let closed = false;

  function send(message: Message) {
    stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  }

  function count(chunk: string) {
    bytes += Buffer.byteLength(chunk);
    if (bytes > MAX_OUTPUT_BYTES) throw new ProcessFailure("output-limit");
  }

  function read(frame: string) {
    if (!frame.trim()) return;
    const message = jsonObject(JSON.parse(frame));
    if (!message || message.jsonrpc !== "2.0") throw new ProcessFailure("parse");
    if (typeof message.method === "string") {
      if (message.id !== undefined) {
        if (message.method === "session/request_permission") {
          send({ id: message.id, result: { outcome: { outcome: "cancelled" } } });
        } else {
          send({ id: message.id, error: { code: -32601, message: "Method unavailable" } });
        }
      } else {
        onNotification(message.method, jsonObject(message.params) ?? {});
      }
      return;
    }
    if (typeof message.id !== "number") return;
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error !== undefined && message.error !== null) request.reject(rpcError(message.error));
    else request.resolve(jsonObject(message.result) ?? {});
  }

  stdout.setEncoding("utf8").on("data", (chunk: string) => {
    try {
      count(chunk);
      const lines = (line + chunk).split("\n");
      line = lines.pop() ?? "";
      for (const frame of lines) read(frame);
    } catch (error) {
      fail(error);
    }
  });
  stderr.setEncoding("utf8").on("data", (chunk: string) => {
    try {
      count(chunk);
      diagnostics = (diagnostics + chunk).slice(-32_768);
    } catch (error) {
      fail(error);
    }
  });
  stdin.on("error", fail);
  stdout.on("error", fail);
  stderr.on("error", fail);
  void child.exited.then((exit) => fail(new ProcessFailure("exit", { ...exit, stderr: diagnostics })), fail);
  return {
    call(method: string, params: Message): Promise<Message> {
      if (closed) return Promise.reject(new ProcessFailure("abort"));
      return new Promise((resolve, reject) => {
        const id = ++nextId;
        pending.set(id, { resolve, reject });
        send({ id, method, params });
      });
    },
    notify(method: string) { send({ method, params: {} }); },
    listen(listener: Notification) { onNotification = listener; },
    close() {
      closed = true;
      for (const request of pending.values()) request.reject(new ProcessFailure("abort"));
      pending.clear();
      onNotification = () => {};
    },
  };
}

async function withRpc(
  provider: LocalAiProviderId,
  args: string[],
  options: AdapterOptions,
  work: (rpc: ReturnType<typeof connect>) => Promise<string>,
): Promise<string> {
  let child: RunningProcess | undefined;
  let rpc: ReturnType<typeof connect> | undefined;
  try {
    return await withProcessDeadline(options, async (fail) => {
      const { command = provider, runner = nodeProcessRunner, cwd, env } = options;
      child = runner.spawnProcess(command, args, { cwd, env });
      rpc = connect(child, fail);
      await child.started;
      return work(rpc);
    });
  } catch (error) {
    throw mapCliFailureToAiError(provider, error);
  } finally {
    rpc?.close();
    await child?.terminate();
  }
}

export function runAcpPrompt(provider: "agy" | "gemini", request: Request, options: AdapterOptions = {}): Promise<string> {
  const args = provider === "agy" ? ["acp", "--stdio"] : ["--acp"];
  return withRpc(provider, args, options, async (rpc) => {
    await rpc.call("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "critiqs", version: "1" } });
    const session = await rpc.call("session/new", { cwd: options.cwd ?? process.cwd(), mcpServers: [] });
    const sessionId = requiredId(session.sessionId);
    if (options.model) {
      const configs = Array.isArray(session.configOptions) ? session.configOptions.map(jsonObject) : [];
      const config = configs.find((entry) => entry?.category === "model" || entry?.id === "model");
      await (config
        ? rpc.call("session/set_config_option", { sessionId, configId: requiredId(config.id), value: options.model })
        : rpc.call("session/set_model", { sessionId, modelId: options.model }));
    }
    const chunks: string[] = [];
    rpc.listen((method, params) => {
      if (method !== "session/update" || params.sessionId !== sessionId) return;
      const update = jsonObject(params.update);
      const content = jsonObject(update?.content);
      if (update?.sessionUpdate === "agent_message_chunk" && content?.type === "text" && typeof content.text === "string") {
        chunks.push(content.text);
      }
    });
    await options.beforeSend?.();
    const result = await rpc.call("session/prompt", { sessionId, prompt: [{ type: "text", text: promptWithSystem(request, true) }] });
    if (result.stopReason === "cancelled") throw new ProcessFailure("abort");
    if (result.stopReason !== "end_turn" || !chunks.length) throw new ProcessFailure("parse");
    return chunks.join("");
  });
}

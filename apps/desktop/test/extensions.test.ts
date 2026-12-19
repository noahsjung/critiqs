import { describe, expect, test } from "bun:test";
import { DesktopExtensionHost } from "../src/main/extensions.ts";
import type { DesktopExtensionNamespace } from "../src/shared/ipc.ts";

describe("DesktopExtensionHost", () => {
  test("registers and invokes handlers with emit context and shutdown signal", async () => {
    const host = new DesktopExtensionHost();
    const events: { namespace: string; event: string; payload: unknown }[] = [];
    let observedSignal: AbortSignal | null = null;
    host.setEmitter((namespace, event, payload) => events.push({ namespace, event, payload }));

    host.register("workflows", "ping", (payload, context) => {
      observedSignal = context.signal;
      context.emit("dev-server:log", { line: "started" });
      return { ok: true, payload };
    });
    host.registerMap({
      "local-ai": {
        summarize: async (payload) => `summary:${String(payload)}`,
      },
    });

    expect(await host.invoke("workflows", "ping", { n: 1 })).toEqual({ ok: true, payload: { n: 1 } });
    expect(await host.invoke("local-ai", "summarize", "thread")).toBe("summary:thread");
    expect(events).toEqual([{ namespace: "workflows", event: "dev-server:log", payload: { line: "started" } }]);
    expect(observedSignal!.aborted).toBe(false);
    host.dispose();
    expect(observedSignal!.aborted).toBe(true);
  });

  test("rejects unknown namespaces, empty actions, and unregistered actions", async () => {
    const host = new DesktopExtensionHost();
    expect(() => host.register("unknown" as DesktopExtensionNamespace, "x", () => null)).toThrow("Unknown desktop extension namespace");
    expect(() => host.register("workflows", "   ", () => null)).toThrow("cannot be empty");
    await expect(host.invoke("workflows", "missing")).rejects.toThrow("No handler registered");
    await expect(host.invoke("bad" as DesktopExtensionNamespace, "x")).rejects.toThrow("Unknown desktop extension namespace");
  });

  test("emits events to the configured emitter", () => {
    const host = new DesktopExtensionHost();
    const events: { namespace: string; event: string; payload: unknown }[] = [];
    host.setEmitter((namespace, event, payload) => events.push({ namespace, event, payload }));
    host.emit("workflows", "dev-server:log", { line: "ready" });
    expect(events).toEqual([{ namespace: "workflows", event: "dev-server:log", payload: { line: "ready" } }]);

    host.setEmitter(null);
    host.emit("local-ai", "done", {});
    expect(events).toHaveLength(1);
    expect(() => host.emit("bogus" as DesktopExtensionNamespace, "x", null)).toThrow("Unknown desktop extension namespace");
  });
});

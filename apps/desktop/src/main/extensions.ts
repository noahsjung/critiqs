import { EXTENSION_NAMESPACES, type DesktopExtensionNamespace } from "../shared/ipc.ts";
import type { DesktopExtensionHandler, DesktopExtensionHandlerMap } from "../shared/slots.ts";

export type DesktopExtensionEmitter = (namespace: DesktopExtensionNamespace, event: string, payload: unknown) => void;

const ALLOWED_NAMESPACES = new Set<string>(EXTENSION_NAMESPACES);

function assertNamespace(namespace: string): asserts namespace is DesktopExtensionNamespace {
  if (!ALLOWED_NAMESPACES.has(namespace)) {
    throw new Error(`Unknown desktop extension namespace: ${namespace}`);
  }
}

/** Dispatches IPC calls and events between Track A's desktop shell and optional extension plugins. */
export class DesktopExtensionHost {
  private readonly handlers = new Map<DesktopExtensionNamespace, Map<string, DesktopExtensionHandler>>();
  private readonly shutdownController = new AbortController();
  private emitter: DesktopExtensionEmitter | null = null;

  register(namespace: DesktopExtensionNamespace, action: string, handler: DesktopExtensionHandler): void {
    assertNamespace(namespace);
    const trimmed = action.trim();
    if (trimmed === "") {
      throw new Error(`Extension action name cannot be empty for namespace "${namespace}".`);
    }
    let table = this.handlers.get(namespace);
    if (table === undefined) {
      table = new Map<string, DesktopExtensionHandler>();
      this.handlers.set(namespace, table);
    }
    table.set(trimmed, handler);
  }

  registerMap(map: DesktopExtensionHandlerMap): void {
    for (const namespace of EXTENSION_NAMESPACES) {
      const entries = map[namespace];
      if (entries === undefined) continue;
      for (const [action, handler] of Object.entries(entries)) {
        this.register(namespace, action, handler);
      }
    }
  }

  async invoke<TResult = unknown>(namespace: DesktopExtensionNamespace, action: string, payload?: unknown): Promise<TResult> {
    assertNamespace(namespace);
    const handler = this.handlers.get(namespace)?.get(action);
    if (handler === undefined) {
      throw new Error(`No handler registered for desktop extension action "${namespace}:${action}".`);
    }
    return (await handler(payload, {
      emit: (event, data) => this.emit(namespace, event, data),
      signal: this.shutdownController.signal,
    })) as TResult;
  }

  setEmitter(emitter: DesktopExtensionEmitter | null): void {
    this.emitter = emitter;
  }

  emit(namespace: DesktopExtensionNamespace, event: string, payload: unknown): void {
    assertNamespace(namespace);
    this.emitter?.(namespace, event, payload);
  }

  dispose(): void {
    this.shutdownController.abort();
  }
}

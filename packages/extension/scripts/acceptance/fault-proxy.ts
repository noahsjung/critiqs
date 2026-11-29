// A proxy in front of a local backend, for the cases where the service fails for a while (T9.10): the extension's
// test build points at it, and the run makes it pass everything through, refuse connections (as an unreachable
// service does), or answer every request with a server error. It listens on two ports next to each other, as a local
// Convex deployment does (the API, then its site), and rewrites the backend's settings so the sign-in's own requests
// come through it too. WebSockets (Convex's live connection) are passed through while it is up, and closed when it
// goes down or fails.

export type FaultMode = "up" | "down" | "500";

export interface FaultProxy {
  /** The address the extension uses as its backend. */
  url: string;
  mode(): FaultMode;
  set(mode: FaultMode): Promise<void>;
  stop(): void;
}

interface Socket {
  upstream: string;
  remote?: WebSocket;
  queue: (string | ArrayBuffer)[];
}

/** Starts the proxy in front of a backend whose API is `cloud` and whose site is `site` (http://127.0.0.1:port each). */
export async function startFaultProxy(cloud: string, site: string): Promise<FaultProxy> {
  let mode: FaultMode = "up";
  const open = new Set<{ close(): void }>();
  let servers: { stop(close?: boolean): void }[] = [];
  let port = 0;
  const local = () => [`http://127.0.0.1:${port}`, `http://127.0.0.1:${port + 1}`] as const;

  const serve = (listen: number, upstream: string) =>
    Bun.serve<Socket, never>({
      port: listen,
      hostname: "127.0.0.1",
      async fetch(request, server) {
        const url = new URL(request.url);
        const cors = { "Access-Control-Allow-Origin": request.headers.get("origin") ?? "*", "Access-Control-Allow-Credentials": "true" };
        if (mode === "500") return new Response("Internal error (the run's fault proxy)", { status: 500, headers: cors });
        if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
          const wsUpstream = upstream.replace(/^http/, "ws");
          return server.upgrade(request, { data: { upstream: `${wsUpstream}${url.pathname}${url.search}`, queue: [] } }) ? undefined : new Response("Upgrade failed", { status: 400 });
        }
        const headers = new Headers(request.headers);
        headers.delete("host");
        const body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer();
        let answer: Response;
        try {
          answer = await fetch(`${upstream}${url.pathname}${url.search}`, { method: request.method, headers, body, redirect: "manual" });
        } catch {
          return new Response("Bad gateway", { status: 502, headers: cors });
        }
        const out = new Headers(answer.headers);
        out.delete("content-encoding");
        out.delete("content-length");
        if (url.pathname === "/critiqs/config") {
          const [api, siteHere] = local();
          const text = (await answer.text()).replaceAll(site, siteHere).replaceAll(cloud, api);
          return new Response(text, { status: answer.status, headers: out });
        }
        return new Response(await answer.arrayBuffer(), { status: answer.status, headers: out });
      },
      websocket: {
        open(ws) {
          open.add(ws);
          const remote = new WebSocket(ws.data.upstream);
          remote.binaryType = "arraybuffer";
          ws.data.remote = remote;
          remote.onopen = () => {
            for (const message of ws.data.queue.splice(0)) remote.send(message);
          };
          remote.onmessage = (event) => ws.send(event.data as string | ArrayBuffer);
          remote.onclose = () => ws.close();
          remote.onerror = () => ws.close();
        },
        message(ws, message) {
          const remote = ws.data.remote;
          if (remote?.readyState === WebSocket.OPEN) remote.send(typeof message === "string" ? message : new Uint8Array(message).slice().buffer);
          else ws.data.queue.push(typeof message === "string" ? message : new Uint8Array(message).slice().buffer);
        },
        close(ws) {
          open.delete(ws);
          ws.data.remote?.close();
        },
      },
    });

  const listen = () => {
    servers = [serve(port, cloud), serve(port + 1, site)];
  };
  // Two free ports next to each other.
  for (let attempt = 0; attempt < 20 && servers.length === 0; attempt++) {
    const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
    port = probe.port ?? 0;
    probe.stop(true);
    try {
      listen();
    } catch {
      for (const server of servers) server.stop(true);
      servers = [];
    }
  }
  if (servers.length === 0) throw new Error("The fault proxy found no two free ports next to each other.");
  const closeSockets = () => {
    for (const socket of [...open]) socket.close();
    open.clear();
  };
  return {
    url: local()[0],
    mode: () => mode,
    async set(next) {
      if (next === mode) return;
      if (next === "down") {
        // Connections refused, as when the service can't be reached.
        closeSockets();
        for (const server of servers) server.stop(true);
        servers = [];
      } else if (mode === "down") listen();
      if (next === "500") closeSockets();
      mode = next;
    },
    stop() {
      closeSockets();
      for (const server of servers) server.stop(true);
      servers = [];
    },
  };
}

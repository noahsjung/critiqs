// A stand-in for Linear's GraphQL API, for the T4.4c case: the local backend reaches it through
// CRITIQS_LINEAR_API_URL ("tests only, to reach a local stand-in"). It accepts one key, the run's own, refuses every
// other as Linear does (401), and notes each operation with the key it came with, so the case can tell the key
// typed in the Critiqs window is the one the tracker received.

export interface LinearStandIn {
  url: string;
  /** Each GraphQL operation, by name, with the key it came with. */
  heard: { operation: string; key: string }[];
  stop(): void;
}

export function startLinearStandIn(port: number, acceptedKey: string): LinearStandIn {
  const heard: LinearStandIn["heard"] = [];
  const server = Bun.serve({
    port,
    hostname: "127.0.0.1",
    async fetch(request) {
      const body = (await request.json().catch(() => null)) as { query?: unknown } | null;
      const query = typeof body?.query === "string" ? body.query : "";
      const operation = /^\s*(?:query|mutation)\s+(\w+)/.exec(query)?.[1] ?? "unknown";
      const key = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
      heard.push({ operation, key });
      if (key !== acceptedKey) return Response.json({ errors: [{ message: "Authentication required", extensions: { code: "AUTHENTICATION_ERROR" } }] }, { status: 401 });
      if (operation === "CritiqsVerify") return Response.json({ data: { viewer: { id: "standin-user", name: "Stand-in Person", email: "standin@example.com" }, organization: { id: "standin-org", name: "Stand-in Workspace" } } });
      if (operation === "CritiqsTeams") return Response.json({ data: { teams: { nodes: [{ id: "standin-team", name: "Stand-in Team", key: "STD" }] } } });
      return Response.json({ data: {} });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, heard, stop: () => void server.stop(true) };
}

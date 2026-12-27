import { afterAll } from "bun:test";

export const BACKEND = "http://localhost:9999/critiqs";
export const PROJECT = "js71q5kzssedhq0rp6myv7zdf58gbb1t";

export function mockBackend() {
  const realFetch = globalThis.fetch;
  afterAll(() => {
    globalThis.fetch = realFetch;
  });
  const requests: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    requests.push(url);
    if (url.endsWith("/critiqs/config")) return Response.json({ protocol: 5, transport: "http", signIn: "host", signInUrl: BACKEND });
    if (url.includes("/critiqs/health")) return Response.json({ protocol: 5, signIn: "host", project: "found" });
    if (url.endsWith("/me")) return Response.json({ reviewer: null });
    if (url.endsWith("/changes")) return Response.json({ version: 1 });
    return Response.json({ error: { code: "not-found", message: "Unknown request." } }, { status: 404 });
  }) as typeof fetch;
  return requests;
}

export async function until(ready: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${ready}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

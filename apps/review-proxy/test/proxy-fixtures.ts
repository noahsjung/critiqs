import type { MemoryLease } from "../src/directory.ts";
import type { ReviewProxy } from "../src/server.ts";

export const DOMAIN = "review.localhost:5120";
export const LOCAL = {
  CRITIQS_PROXY_DOMAIN: `http://${DOMAIN}`,
  CRITIQS_WEB_ORIGINS: "http://web.localhost:5110",
  CRITIQS_PROXY_BACKEND: "http://convex.localhost:5111",
  CRITIQS_PROXY_SECRET: "a-test-secret-that-is-long-enough-to-pass",
} as const;

export const PUBLIC = {
  CRITIQS_PROXY_DOMAIN: "https://critiqs-review.net",
  CRITIQS_WEB_ORIGINS: "https://critiqs.app",
  CRITIQS_PROXY_BACKEND: "https://brazen-snail-591.convex.site",
  CRITIQS_PROXY_SECRET: "a-test-secret-that-is-long-enough-to-pass",
  CRITIQS_WEB_RISK_API_KEY: "test-key",
  CRITIQS_PROXY_COOKIE_ISOLATION: "public-suffix-list",
  CRITIQS_PROXY_SIGNING_KEY: "a-signing-key-that-is-long-enough-to-pass",
  CRITIQS_PROXY_CLIENT_IP_HEADER: "cf-connecting-ip",
} as const;

export const label = (index: number) => `v-${"abcdefghijklmnopqrstuvwxyz234567"[index]!.repeat(26)}`;
export const LABEL = label(0);
export const randomLabel = () => `v-${Array.from({ length: 26 }, () => "abcdefghijklmnopqrstuvwxyz234567"[Math.floor(Math.random() * 32)]).join("")}`;
export const RUNTIME = "runtime.0123456789abcdef.js";

export const lease = (overrides: Partial<MemoryLease> = {}): MemoryLease => ({
  label: LABEL,
  linkId: "link-1",
  leaseId: "lease-1",
  origin: "http://proto.example.com",
  assetOrigins: [],
  expiresAt: Date.now() + 600_000,
  ...overrides,
});

export type Ask = RequestInit & { host?: string; dest?: string | null; client?: string };

export function frameRequest(host: string, path: string, init: Ask) {
  const headers = new Headers(init.headers);
  if (init.dest !== null) headers.set("sec-fetch-dest", init.dest ?? "iframe");
  headers.set("host", init.host ?? host);
  return new Request(`http://${host}${path}`, { ...init, headers });
}

export function ask(proxy: ReviewProxy, path: string, init: Ask = {}) {
  const request = frameRequest(init.host ?? `${LABEL}.${DOMAIN}`, path, init);
  return proxy.fetch(request, { client: init.client ?? "203.0.113.7" });
}

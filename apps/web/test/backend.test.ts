import { expect, test } from "bun:test";
import { getFunctionName } from "convex/server";
import { convexBackend, resolveBackend } from "../src/backend.ts";

// Which backend the website talks to, and whether it takes create keys, from one read of its configuration.

const BACKEND = "http://127.0.0.1:3214";
const SITE = "http://127.0.0.1:3215";

function configServer(config: Record<string, unknown>) {
  const asked: string[] = [];
  const fetchFn = (async (input: RequestInfo | URL) => {
    const url = String(input);
    asked.push(url);
    // Only the first read answers: a second one would fail.
    if (asked.length > 1) throw new Error("offline");
    return new Response(JSON.stringify({ signInUrl: SITE, protocol: 5, ...config }), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { asked, fetchFn };
}

test("create keys come from the same configuration read that finds the deployment", async () => {
  const keys = configServer({ createKeys: true });
  const found = await resolveBackend(BACKEND, keys.fetchFn);
  expect([found.deployment.siteUrl, found.createKeys, keys.asked]).toEqual([SITE, true, [`${SITE}/critiqs/config`]]);
});

test("a backend that doesn't report create keys gets none", async () => {
  for (const config of [{}, { createKeys: "yes" }, { createKeys: false }]) {
    expect((await resolveBackend(BACKEND, configServer(config).fetchFn)).createKeys).toBe(false);
  }
});

test("address edits come from the same read, and only a backend that reports them gets them", async () => {
  expect((await resolveBackend(BACKEND, configServer({ addressEdits: true }).fetchFn)).addressEdits).toBe(true);
  for (const config of [{}, { addressEdits: "yes" }, { addressLists: true }]) {
    expect((await resolveBackend(BACKEND, configServer(config).fetchFn)).addressEdits).toBe(false);
  }
});

test("the workspace comes from the same read, and only a backend that reports it gets it", async () => {
  expect((await resolveBackend(BACKEND, configServer({ workspace: true }).fetchFn)).workspace).toBe(true);
  for (const config of [{}, { workspace: "yes" }, { workspace: false }]) {
    expect((await resolveBackend(BACKEND, configServer(config).fetchFn)).workspace).toBe(false);
  }
});

test("sites come from the same read, and only a backend that reports them gets them", async () => {
  expect((await resolveBackend(BACKEND, configServer({ sites: true }).fetchFn)).sites).toBe(true);
  for (const config of [{}, { sites: "yes" }, { sites: false }]) {
    expect((await resolveBackend(BACKEND, configServer(config).fetchFn)).sites).toBe(false);
  }
});

test("the site lookup comes from the same read, and only a backend that reports it gets it", async () => {
  expect((await resolveBackend(BACKEND, configServer({ siteLookup: true }).fetchFn)).siteLookup).toBe(true);
  for (const config of [{}, { siteLookup: "yes" }, { siteLookup: false }]) {
    expect((await resolveBackend(BACKEND, configServer(config).fetchFn)).siteLookup).toBe(false);
  }
});

test("a pasted link's lookup asks for the whole site only of a backend with the site lookup", async () => {
  const asked: string[] = [];
  const client = { query: async (fn: unknown, args: unknown) => (asked.push(`${getFunctionName(fn as never)} ${JSON.stringify(args)}`), { status: "none" }) };
  const features = { createKeys: false, addressEdits: false, developerResends: false, workspace: true, sites: true, thumbnails: false, reviewLinks: null };
  const captures = { siteUrl: "https://backend.convex.site", getToken: async () => null };
  await convexBackend(client as never, null, captures, { ...features, siteLookup: true }).findProjectsForOrigin("https://acme.com");
  await convexBackend(client as never, null, captures, { ...features, siteLookup: false }).findProjectsForOrigin("https://acme.com");
  expect(asked).toEqual(['projects:findForSite {"origin":"https://acme.com"}', 'projects:findForOrigin {"origin":"https://acme.com"}']);
});

test("thumbnails come from the same read, and only a backend that reports them gets them", async () => {
  expect((await resolveBackend(BACKEND, configServer({ thumbnails: true }).fetchFn)).thumbnails).toBe(true);
  for (const config of [{}, { thumbnails: "yes" }, { thumbnails: false }]) {
    expect((await resolveBackend(BACKEND, configServer(config).fetchFn)).thumbnails).toBe(false);
  }
});

test("a thumbnail is read with the sign-in only from the backend's own capture route", async () => {
  const features = { createKeys: false, addressEdits: false, developerResends: false, workspace: false, sites: false, siteLookup: false, thumbnails: true, reviewLinks: null };
  const backend = convexBackend({} as never, null, { siteUrl: "https://backend.convex.site", getToken: async () => "token" }, features);
  const sent: { url: string; authorization: string | null }[] = [];
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), authorization: new Headers(init?.headers).get("Authorization") });
    return String(input).includes("p_gone") ? new Response("No capture", { status: 404 }) : new Response(new Blob(["jpeg"], { type: "image/jpeg" }));
  }) as typeof fetch;
  try {
    const image = await backend.loadThumbnail("https://backend.convex.site/capture?thumbnail=p1&at=5");
    expect(await image?.text()).toBe("jpeg");
    expect(await backend.loadThumbnail("https://backend.convex.site/capture?thumbnail=p_gone&at=5")).toBeNull();
    for (const elsewhere of ["https://evil.example/capture?thumbnail=p1", "https://backend.convex.site/other?thumbnail=p1", "https://backend.convex.site/capture?threadId=t1"]) {
      expect(await backend.loadThumbnail(elsewhere)).toBeNull();
    }
    expect(sent).toEqual([
      { url: "https://backend.convex.site/capture?thumbnail=p1&at=5", authorization: "Bearer token" },
      { url: "https://backend.convex.site/capture?thumbnail=p_gone&at=5", authorization: "Bearer token" },
    ]);
  } finally {
    globalThis.fetch = nativeFetch;
  }
});

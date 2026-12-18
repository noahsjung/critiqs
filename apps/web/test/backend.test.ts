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
  const features = { createKeys: false, addressEdits: false, developerResends: false, workspace: true, sites: true, siteLookup: false, thumbnails: false, customThumbnails: false, mockups: false, insights: false, projectDeletion: false, startupVisibility: false, reviewLinks: null };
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

test("mockups come from the same read, and only a backend that reports them gets them", async () => {
  expect((await resolveBackend(BACKEND, configServer({ mockups: true }).fetchFn)).mockups).toBe(true);
  for (const config of [{}, { mockups: "yes" }, { mockups: false }]) {
    expect((await resolveBackend(BACKEND, configServer(config).fetchFn)).mockups).toBe(false);
  }
});

test("the insights page's reads come from the same read, and only a backend that reports them gets them", async () => {
  expect((await resolveBackend(BACKEND, configServer({ insights: true }).fetchFn)).insights).toBe(true);
  for (const config of [{}, { insights: "yes" }, { insights: false }, { mockups: true, sites: true }]) {
    expect((await resolveBackend(BACKEND, configServer(config).fetchFn)).insights).toBe(false);
  }
});

test("a comment's image and a mockup's page copy are read with the sign-in from the backend's own routes", async () => {
  const features = { createKeys: false, addressEdits: false, developerResends: false, workspace: false, sites: false, siteLookup: false, thumbnails: false, customThumbnails: false, mockups: true, insights: true, projectDeletion: false, startupVisibility: false, reviewLinks: null };
  const backend = convexBackend({} as never, null, { siteUrl: "https://backend.convex.site", getToken: async () => "token" }, features);
  const sent: { url: string; authorization: string | null; redirect: string | undefined }[] = [];
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), authorization: new Headers(init?.headers).get("Authorization"), redirect: init?.redirect });
    if (String(input).includes("gone")) return new Response("No", { status: 404 });
    return String(input).includes("/capture") ? new Response(new Blob(["png"], { type: "image/png" })) : new Response("<p>Copy</p>", { headers: { "Content-Type": "text/html" } });
  }) as typeof fetch;
  try {
    expect(await (await backend.loadThreadCapture("t 1"))?.text()).toBe("png");
    expect(await backend.loadThreadCapture("gone")).toBeNull();
    expect(await backend.loadMockupCopy("s1")).toBe("<p>Copy</p>");
    await expect(backend.loadMockupCopy("gone")).rejects.toThrow("(404)");
    expect(sent).toEqual([
      { url: "https://backend.convex.site/capture?threadId=t%201", authorization: "Bearer token", redirect: "error" },
      { url: "https://backend.convex.site/capture?threadId=gone", authorization: "Bearer token", redirect: "error" },
      { url: "https://backend.convex.site/mockup/snapshot?snapshotId=s1", authorization: "Bearer token", redirect: "error" },
      { url: "https://backend.convex.site/mockup/snapshot?snapshotId=gone", authorization: "Bearer token", redirect: "error" },
    ]);
  } finally {
    globalThis.fetch = nativeFetch;
  }
});

test("a thumbnail is read with the sign-in only from the backend's own capture route", async () => {
  const features = { createKeys: false, addressEdits: false, developerResends: false, workspace: false, sites: false, siteLookup: false, thumbnails: true, customThumbnails: false, mockups: false, insights: false, projectDeletion: false, startupVisibility: false, reviewLinks: null };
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

test("custom thumbnails come from the same read, only with thumbnails", async () => {
  expect((await resolveBackend(BACKEND, configServer({ thumbnails: true, customThumbnails: true }).fetchFn)).customThumbnails).toBe(true);
  for (const config of [{}, { customThumbnails: true }, { thumbnails: true }, { thumbnails: true, customThumbnails: "yes" }]) {
    expect((await resolveBackend(BACKEND, configServer(config).fetchFn)).customThumbnails).toBe(false);
  }
});

test("a custom thumbnail is scaled, uploaded to the backend's own route with the sign-in, and saved as custom; one the browser can't draw sends nothing", async () => {
  const features = { createKeys: false, addressEdits: false, developerResends: false, workspace: false, sites: false, siteLookup: false, thumbnails: true, customThumbnails: true, mockups: false, insights: false, projectDeletion: false, startupVisibility: false, reviewLinks: null };
  const calls: [string, unknown][] = [];
  const client = {
    mutation: async (ref: unknown, args: unknown) => {
      const name = getFunctionName(ref as never);
      calls.push([name, args]);
      return name === "captures:generateUploadUrl" ? "https://backend.convex.site/capture/upload?fileId=f1" : null;
    },
  };
  const backend = convexBackend(client as never, null, { siteUrl: "https://backend.convex.site", getToken: async () => "token" }, features);
  const globals = globalThis as Record<string, unknown>;
  const saved = { createImageBitmap: globals.createImageBitmap, document: globals.document, fetch: globalThis.fetch };
  const sent: { url: string; authorization: string | null; type: string | null }[] = [];
  try {
    // A browser without drawing gives no thumbnail: nothing is uploaded or saved.
    globals.createImageBitmap = undefined;
    await expect(backend.chooseThumbnail("p1", new Blob(["png"], { type: "image/png" }))).rejects.toThrow("couldn't be read");
    expect(calls).toEqual([]);

    // A 2560 by 1600 picture is drawn at 1280 by 800 and sent as a JPEG.
    const drawn: number[][] = [];
    globals.createImageBitmap = async () => ({ width: 2560, height: 1600, close() {} });
    globals.document = {
      createElement: () => {
        const canvas = {
          width: 0,
          height: 0,
          getContext: () => ({ fillRect() {}, drawImage: (_image: unknown, ...box: number[]) => drawn.push(box) }),
          toBlob: (done: (blob: Blob) => void, type: string) => done(new Blob(["jpeg"], { type })),
        };
        return canvas;
      },
    };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      sent.push({ url: String(input), authorization: headers.get("Authorization"), type: headers.get("Content-Type") });
      return Response.json({ storageId: "f1" });
    }) as typeof fetch;
    await backend.chooseThumbnail("p1", new Blob(["png"], { type: "image/png" }));
    expect(drawn).toEqual([[0, 0, 1280, 800]]);
    expect(sent).toEqual([{ url: "https://backend.convex.site/capture/upload?fileId=f1", authorization: "Bearer token", type: "image/jpeg" }]);
    expect(calls).toEqual([
      ["captures:generateUploadUrl", { projectId: "p1" }],
      ["projects:setThumbnail", { projectId: "p1", fileId: "f1", source: "custom" }],
    ]);

    await backend.resetThumbnail("p1");
    expect(calls.at(-1)).toEqual(["projects:resetThumbnail", { projectId: "p1" }]);
  } finally {
    globals.createImageBitmap = saved.createImageBitmap;
    globals.document = saved.document;
    globalThis.fetch = saved.fetch;
  }
});

test("projectDeletion comes from /critiqs/config and wires remove, restore, and recentlyDeleted", async () => {
  expect((await resolveBackend(BACKEND, configServer({ projectDeletion: true }).fetchFn)).projectDeletion).toBe(true);
  for (const config of [{}, { projectDeletion: "yes" }, { projectDeletion: false }]) {
    expect((await resolveBackend(BACKEND, configServer(config).fetchFn)).projectDeletion).toBe(false);
  }
  const calls: [string, unknown][] = [];
  const client = {
    mutation: async (ref: unknown, args: unknown) => {
      calls.push([getFunctionName(ref as never), args]);
      return { deletedAt: 1, purgeAfter: 2 };
    },
  };
  const features = { createKeys: false, addressEdits: false, developerResends: false, workspace: true, sites: false, siteLookup: false, thumbnails: false, customThumbnails: false, mockups: false, insights: false, projectDeletion: true, startupVisibility: false, reviewLinks: null };
  const backend = convexBackend(client as never, null, { siteUrl: "https://backend.convex.site", getToken: async () => "token" }, features);
  await backend.deleteProject("p1");
  await backend.restoreProject("p1");
  expect(calls).toEqual([
    ["projects:remove", { projectId: "p1" }],
    ["projects:restore", { projectId: "p1" }],
  ]);
});

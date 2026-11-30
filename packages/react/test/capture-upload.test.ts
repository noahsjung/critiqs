import { expect, test } from "bun:test";
import { uploadCapture, uploadFile } from "../src/capture-upload.ts";

const site = "https://example.convex.site";
const image = new Blob(["png"], { type: "image/png" });

test("R2 proxy uploads carry a token only to the exact deployment route and refuse redirects", async () => {
  let request: Request | undefined;
  const fetchFn = (async (url: RequestInfo | URL, init?: RequestInit) => {
    request = new Request(url, init);
    return Response.json({ storageId: "opaque-file-id" });
  }) as typeof fetch;
  expect(await uploadCapture(`${site}/capture/upload?fileId=file`, site, image, async () => "secret", fetchFn)).toBe("opaque-file-id");
  expect(request!.headers.get("Authorization")).toBe("Bearer secret");
  expect(request!.redirect).toBe("error");
  expect(await request!.text()).toBe("png");
});

test("legacy storage receives the image without requesting or sending the sign-in token", async () => {
  let asked = false;
  const fetchFn = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    expect(new Headers(init?.headers).has("Authorization")).toBe(false);
    return Response.json({ storageId: "native-storage-id" });
  }) as typeof fetch;
  await uploadCapture("https://example.convex.cloud/api/storage/upload?token=upload-capability", site, image, async () => { asked = true; return "secret"; }, fetchFn);
  expect(asked).toBe(false);
});

test("lookalike origins and URL credentials cannot obtain an upload token", async () => {
  let asked = false;
  for (const url of ["https://evil.test/capture/upload", "https://example.convex.site.evil.test/capture/upload", "https://name:password@example.convex.site/capture/upload"]) {
    await expect(uploadCapture(url, site, image, async () => { asked = true; return "secret"; })).rejects.toThrow("not trusted");
  }
  expect(asked).toBe(false);
});

test("expired sign-in, server refusal and malformed upload results produce useful errors", async () => {
  const url = `${site}/capture/upload`;
  await expect(uploadCapture(url, site, image, async () => null)).rejects.toThrow("Sign in again");
  await expect(uploadCapture(url, site, image, async () => "token", (async () => new Response("provider details", { status: 503 })) as unknown as typeof fetch)).rejects.toThrow("could not be uploaded");
  await expect(uploadCapture(url, site, image, async () => "token", (async () => Response.json({ storageId: null })) as unknown as typeof fetch)).rejects.toThrow("could not be uploaded");
});

test("page copies go to the deployment's own route with the token, and to an older backend's storage address without it", async () => {
  const requests: Request[] = [];
  const fetchFn = (async (url: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(url, init));
    return Response.json({ storageId: "copy" });
  }) as typeof fetch;
  const html = new Blob(["<html></html>"], { type: "text/html" });
  expect(await uploadFile(`${site}/mockup/upload?uploadId=u`, site, html, async () => "secret", fetchFn, "page copy")).toBe("copy");
  expect(requests[0]!.headers.get("Authorization")).toBe("Bearer secret");
  expect(requests[0]!.headers.get("Content-Type")).toBe("text/html");
  await uploadFile("https://example.convex.cloud/api/storage/upload?token=t", site, html, async () => "secret", fetchFn, "page copy");
  expect(requests[1]!.headers.has("Authorization")).toBe(false);
  await expect(uploadFile("https://evil.test/mockup/upload", site, html, async () => "secret", fetchFn, "page copy")).rejects.toThrow("The page copy upload address is not trusted.");
});

test("T9.9 a token the upload route refuses is renewed at once, and the upload sent once more; with no token (the sign-in ended), the person is asked to sign in", async () => {
  const asked: boolean[] = [];
  const sent: (string | null)[] = [];
  const answers = [new Response("Unauthorized", { status: 401 }), Response.json({ storageId: "after-renewal" })];
  const fetchFn = (async (url: RequestInfo | URL, init?: RequestInit) => {
    sent.push(new Headers(init?.headers).get("Authorization"));
    return answers.shift()!;
  }) as typeof fetch;
  const getToken = async (force?: boolean) => (asked.push(force === true), force === true ? "renewed" : "stale");
  expect(await uploadCapture(`${site}/capture/upload?fileId=file`, site, image, getToken, fetchFn)).toBe("after-renewal");
  expect({ asked, sent }).toEqual({ asked: [false, true], sent: ["Bearer stale", "Bearer renewed"] });

  // The sign-in ended: the forced renewal gives no token.
  const ended = (async () => new Response("Unauthorized", { status: 401 })) as unknown as typeof fetch;
  const refused = await uploadCapture(`${site}/capture/upload?fileId=file`, site, image, async (force) => (force === true ? null : "stale"), ended).catch((error: Error) => error.message);
  expect(refused).toBe("Sign in again to upload the screenshot.");
});

import { afterEach, expect, test } from "bun:test";
import { encodeCapture, isLosslessWebp } from "../src/capture-encode.ts";

const originalGetContext = HTMLCanvasElement.prototype.getContext;
const originalToBlob = HTMLCanvasElement.prototype.toBlob;
const originalCreateImageBitmap = globalThis.createImageBitmap;

afterEach(() => {
  HTMLCanvasElement.prototype.getContext = originalGetContext;
  HTMLCanvasElement.prototype.toBlob = originalToBlob;
  globalThis.createImageBitmap = originalCreateImageBitmap;
});

function ascii(text: string): number[] {
  return [...text].map((ch) => ch.charCodeAt(0));
}

function u32le(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
}

function u24le(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff];
}

function chunk(fourcc: string, payload: number[]): number[] {
  const pad = payload.length & 1 ? [0] : [];
  return [...ascii(fourcc), ...u32le(payload.length), ...payload, ...pad];
}

function riffWebp(chunks: number[][]): Uint8Array<ArrayBuffer> {
  const body = [...ascii("WEBP"), ...chunks.flat()];
  return new Uint8Array([...ascii("RIFF"), ...u32le(body.length), ...body]);
}

function vp8lPayload(width: number, height: number, { signature = 0x2f, version = 0, extra = [0x00, 0x01, 0x02] } = {}): number[] {
  const header = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14) | ((version & 0x07) << 29);
  return [signature, ...u32le(header), ...extra];
}

function vp8xPayload(width: number, height: number, flags = 0): number[] {
  return [flags, 0, 0, 0, ...u24le(width - 1), ...u24le(height - 1)];
}

test("isLosslessWebp accepts simple VP8L and extended VP8X+ICCP+VP8L with matching dimensions", () => {
  const simple = riffWebp([chunk("VP8L", vp8lPayload(800, 600))]);
  expect(isLosslessWebp(simple, 800, 600)).toBe(true);

  const extended = riffWebp([
    chunk("VP8X", vp8xPayload(1280, 800, 0x20)), // ICCP flag
    chunk("ICCP", [1, 2, 3, 4, 5]), // odd length -> padded
    chunk("VP8L", vp8lPayload(1280, 800, { extra: [0x10, 0x20] })), // odd length -> padded
  ]);
  expect(isLosslessWebp(extended, 1280, 800)).toBe(true);
});

test("isLosslessWebp rejects lossy VP8, ALPH, animation, bad headers, and dimension mismatches", () => {
  const cases: { name: string; bytes: Uint8Array; w?: number; h?: number }[] = [
    { name: "lossy VP8 simple", bytes: riffWebp([chunk("VP8 ", [0x10, 0x00, 0x00, 0x9d, 0x01, 0x2a, 0x20, 0x03, 0x58, 0x02])]), w: 800, h: 600 },
    { name: "extended VP8X + lossy VP8", bytes: riffWebp([chunk("VP8X", vp8xPayload(800, 600)), chunk("VP8 ", [1, 2, 3, 4, 5, 6])]), w: 800, h: 600 },
    { name: "extended VP8X + ALPH + VP8L", bytes: riffWebp([chunk("VP8X", vp8xPayload(800, 600, 0x10)), chunk("ALPH", [0, 1]), chunk("VP8L", vp8lPayload(800, 600))]), w: 800, h: 600 },
    { name: "animated VP8X flag", bytes: riffWebp([chunk("VP8X", vp8xPayload(800, 600, 0x02)), chunk("VP8L", vp8lPayload(800, 600))]), w: 800, h: 600 },
    { name: "ANIM chunk", bytes: riffWebp([chunk("VP8X", vp8xPayload(800, 600)), chunk("ANIM", [0, 0, 0, 0, 0, 0]), chunk("VP8L", vp8lPayload(800, 600))]), w: 800, h: 600 },
    { name: "VP8X without VP8L", bytes: riffWebp([chunk("VP8X", vp8xPayload(800, 600)), chunk("ICCP", [1, 2, 3, 4])]), w: 800, h: 600 },
    { name: "duplicate VP8L", bytes: riffWebp([chunk("VP8X", vp8xPayload(800, 600)), chunk("VP8L", vp8lPayload(800, 600)), chunk("VP8L", vp8lPayload(800, 600))]), w: 800, h: 600 },
    { name: "trailing chunk after simple VP8L", bytes: riffWebp([chunk("VP8L", vp8lPayload(800, 600)), chunk("ICCP", [1, 2])]), w: 800, h: 600 },
    { name: "bad VP8L signature", bytes: riffWebp([chunk("VP8L", vp8lPayload(800, 600, { signature: 0x00 }))]), w: 800, h: 600 },
    { name: "non-zero VP8L version", bytes: riffWebp([chunk("VP8L", vp8lPayload(800, 600, { version: 1 }))]), w: 800, h: 600 },
    { name: "VP8L dimension mismatch", bytes: riffWebp([chunk("VP8L", vp8lPayload(640, 480))]), w: 800, h: 600 },
    { name: "VP8X dimension mismatch", bytes: riffWebp([chunk("VP8X", vp8xPayload(640, 480)), chunk("VP8L", vp8lPayload(800, 600))]), w: 800, h: 600 },
    { name: "truncated RIFF", bytes: riffWebp([chunk("VP8L", vp8lPayload(800, 600))]).slice(0, 22), w: 800, h: 600 },
    { name: "trailing bytes after RIFF", bytes: new Uint8Array([...riffWebp([chunk("VP8L", vp8lPayload(800, 600))]), 0, 1]), w: 800, h: 600 },
    { name: "not RIFF", bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(20).fill(0)]), w: 800, h: 600 },
    { name: "too short", bytes: new Uint8Array(12), w: 800, h: 600 },
  ];

  for (const { name, bytes, w, h } of cases) {
    expect({ name, ok: isLosslessWebp(bytes, w, h) }).toEqual({ name, ok: false });
  }
});

/** Mocks 2D scratch sampling + `createImageBitmap` so `encodeCapture` can be tested deterministically in unit tests. */
function stubPixelVerification({
  sourcePixels,
  decodedPixels,
  bitmapWidth = 800,
  bitmapHeight = 600,
  rejectDecode = false,
}: {
  sourcePixels: Uint8ClampedArray;
  decodedPixels: Uint8ClampedArray;
  bitmapWidth?: number;
  bitmapHeight?: number;
  rejectDecode?: boolean;
}) {
  let closed = 0;
  let lastSource: unknown = null;
  const fakeBitmap = {
    width: bitmapWidth,
    height: bitmapHeight,
    close() {
      closed++;
    },
  };
  globalThis.createImageBitmap = (async () => {
    if (rejectDecode) throw new Error("Invalid WebP bitstream");
    return fakeBitmap;
  }) as unknown as typeof createImageBitmap;

  HTMLCanvasElement.prototype.getContext = function () {
    return {
      imageSmoothingEnabled: true,
      clearRect() {},
      drawImage(img: unknown) {
        lastSource = img;
      },
      getImageData() {
        return { data: lastSource === fakeBitmap ? decodedPixels : sourcePixels };
      },
    };
  } as never;

  return { getClosed: () => closed };
}

function makeCanvas(width = 800, height = 600): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

test("encodeCapture returns verified lossless VP8L WebP when strictly smaller than PNG and pixel-identical", async () => {
  const pngBytes = new Uint8Array(200).fill(0x89);
  const webpBytes = riffWebp([chunk("VP8X", vp8xPayload(800, 600)), chunk("VP8L", vp8lPayload(800, 600))]);
  expect(webpBytes.byteLength).toBeLessThan(pngBytes.byteLength);

  const requested: [string | undefined, number | undefined][] = [];
  HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
    requested.push([type, quality]);
    if (type === "image/webp") callback(new Blob([webpBytes], { type: "image/webp" }));
    else callback(new Blob([pngBytes], { type: "image/png" }));
  };
  const pixels = new Uint8ClampedArray(8 * 8 * 4).fill(42);
  const { getClosed } = stubPixelVerification({ sourcePixels: pixels, decodedPixels: new Uint8ClampedArray(pixels) });

  const result = await encodeCapture(makeCanvas(800, 600));
  expect(requested).toEqual([
    ["image/png", undefined],
    ["image/webp", 1],
  ]);
  expect(result?.type).toBe("image/webp");
  expect(result?.size).toBe(webpBytes.byteLength);
  expect(getClosed()).toBe(1);
});

test("encodeCapture falls back to PNG on lossy VP8, equal/larger WebP, unsupported browser, decode error, or any pixel delta", async () => {
  const pngBytes = new Uint8Array(200).fill(0x89);
  const validVp8l = riffWebp([chunk("VP8L", vp8lPayload(800, 600))]);
  const lossyVp8 = riffWebp([chunk("VP8 ", [0x10, 0x00, 0x00, 0x9d, 0x01, 0x2a, 0x20, 0x03, 0x58, 0x02])]);
  const pixels = new Uint8ClampedArray(8 * 8 * 4).fill(100);

  // 1. Lossy VP8 bitstream (smaller than PNG!) -> MUST fall back to PNG (zero silent lossy).
  stubPixelVerification({ sourcePixels: pixels, decodedPixels: new Uint8ClampedArray(pixels) });
  HTMLCanvasElement.prototype.toBlob = function (cb, type) {
    cb(type === "image/webp" ? new Blob([lossyVp8], { type: "image/webp" }) : new Blob([pngBytes], { type: "image/png" }));
  };
  expect((await encodeCapture(makeCanvas()))?.type).toBe("image/png");

  // 2. WebP equal size or larger than PNG -> falls back to PNG.
  const hugeVp8l = riffWebp([chunk("VP8L", vp8lPayload(800, 600, { extra: new Array(250).fill(0) }))]);
  HTMLCanvasElement.prototype.toBlob = function (cb, type) {
    cb(type === "image/webp" ? new Blob([hugeVp8l], { type: "image/webp" }) : new Blob([pngBytes], { type: "image/png" }));
  };
  expect((await encodeCapture(makeCanvas()))?.type).toBe("image/png");

  // 3. Browser doesn't support WebP (Safari/WebKit returns image/png for image/webp) -> falls back to PNG.
  HTMLCanvasElement.prototype.toBlob = function (cb) {
    cb(new Blob([pngBytes], { type: "image/png" }));
  };
  expect((await encodeCapture(makeCanvas()))?.type).toBe("image/png");

  // 4. WebP toBlob returns null -> falls back to PNG.
  HTMLCanvasElement.prototype.toBlob = function (cb, type) {
    cb(type === "image/webp" ? null : new Blob([pngBytes], { type: "image/png" }));
  };
  expect((await encodeCapture(makeCanvas()))?.type).toBe("image/png");

  // 5. createImageBitmap rejects -> falls back to PNG.
  stubPixelVerification({ sourcePixels: pixels, decodedPixels: new Uint8ClampedArray(pixels), rejectDecode: true });
  HTMLCanvasElement.prototype.toBlob = function (cb, type) {
    cb(type === "image/webp" ? new Blob([validVp8l], { type: "image/webp" }) : new Blob([pngBytes], { type: "image/png" }));
  };
  expect((await encodeCapture(makeCanvas()))?.type).toBe("image/png");

  // 6. Decoded bitmap dimensions differ -> falls back to PNG and still closes bitmap.
  const wrongDims = stubPixelVerification({ sourcePixels: pixels, decodedPixels: new Uint8ClampedArray(pixels), bitmapWidth: 640, bitmapHeight: 480 });
  expect((await encodeCapture(makeCanvas()))?.type).toBe("image/png");
  expect(wrongDims.getClosed()).toBe(1);

  // 7. Single byte pixel delta (off by 1!) -> falls back to PNG.
  const offByOne = new Uint8ClampedArray(pixels);
  offByOne[12] = 101;
  stubPixelVerification({ sourcePixels: pixels, decodedPixels: offByOne });
  expect((await encodeCapture(makeCanvas()))?.type).toBe("image/png");

  // 8. createImageBitmap unavailable -> fails closed to PNG.
  globalThis.createImageBitmap = undefined as never;
  expect((await encodeCapture(makeCanvas()))?.type).toBe("image/png");

  // 9. PNG encoding fails -> returns null (never emits unverified WebP).
  HTMLCanvasElement.prototype.toBlob = function (cb, type) {
    cb(type === "image/webp" ? new Blob([validVp8l], { type: "image/webp" }) : null);
  };
  expect(await encodeCapture(makeCanvas())).toBeNull();
});

test("encodeCapture returns a finished PNG when WebP stalls or the capture deadline is nearly reached", async () => {
  const pngBytes = new Uint8Array(200).fill(0x89);
  const validVp8l = riffWebp([chunk("VP8L", vp8lPayload(800, 600))]);
  const pixels = new Uint8ClampedArray(8 * 8 * 4).fill(50);
  stubPixelVerification({ sourcePixels: pixels, decodedPixels: new Uint8ClampedArray(pixels) });

  // 1. WebP toBlob never calls back -> returns finished PNG once webpBudgetMs elapses.
  HTMLCanvasElement.prototype.toBlob = function (cb, type) {
    if (type === "image/png") cb(new Blob([pngBytes], { type: "image/png" }));
    // Never invokes callback for image/webp.
  };
  const t0 = performance.now();
  const stalled = await encodeCapture(makeCanvas(), { webpBudgetMs: 30 });
  expect(stalled?.type).toBe("image/png");
  expect(performance.now() - t0).toBeLessThan(500);

  // 2. Capture deadline is nearly reached when PNG finishes -> returns PNG immediately without waiting for slow WebP.
  HTMLCanvasElement.prototype.toBlob = function (cb, type) {
    if (type === "image/png") cb(new Blob([pngBytes], { type: "image/png" }));
    else setTimeout(() => cb(new Blob([validVp8l], { type: "image/webp" })), 200);
  };
  const t1 = performance.now();
  const nearDeadline = await encodeCapture(makeCanvas(), { deadline: performance.now() + 50, webpBudgetMs: 1_500 });
  expect(nearDeadline?.type).toBe("image/png");
  expect(performance.now() - t1).toBeLessThan(100);

  // 3. When PNG exceeds maxBytes, WebP may use remaining time past normal webpBudgetMs to rescue the capture.
  HTMLCanvasElement.prototype.toBlob = function (cb, type) {
    if (type === "image/png") cb(new Blob([pngBytes], { type: "image/png" }));
    else setTimeout(() => cb(new Blob([validVp8l], { type: "image/webp" })), 50);
  };
  const rescued = await encodeCapture(makeCanvas(), {
    deadline: performance.now() + 2_000,
    maxBytes: 100,
    webpBudgetMs: 10,
  });
  expect(rescued?.type).toBe("image/webp");
  expect(rescued?.size).toBe(validVp8l.byteLength);
});

test("encodeCapture preserves a completed PNG when optional WebP read/encode rejects, and avoids unhandled rejections when both fail", async () => {
  const pngBytes = new Uint8Array(200).fill(0x89);
  const validVp8l = riffWebp([chunk("VP8L", vp8lPayload(800, 600))]);
  const pixels = new Uint8ClampedArray(8 * 8 * 4).fill(50);
  stubPixelVerification({ sourcePixels: pixels, decodedPixels: new Uint8ClampedArray(pixels) });

  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);
  try {
    // 1. webp.arrayBuffer() rejects with NotReadableError -> MUST still return the completed PNG.
    HTMLCanvasElement.prototype.toBlob = function (cb, type) {
      if (type === "image/png") {
        cb(new Blob([pngBytes], { type: "image/png" }));
        return;
      }
      const unreadable = new Blob([validVp8l], { type: "image/webp" });
      unreadable.arrayBuffer = () => Promise.reject(new DOMException("Blob could not be read", "NotReadableError"));
      cb(unreadable);
    };
    const fromUnreadable = await encodeCapture(makeCanvas());
    expect(fromUnreadable?.type).toBe("image/png");
    expect(fromUnreadable?.size).toBe(pngBytes.byteLength);

    // 2. WebP toBlob throws synchronously while PNG succeeds -> MUST still return the completed PNG.
    HTMLCanvasElement.prototype.toBlob = function (cb, type) {
      if (type === "image/png") {
        cb(new Blob([pngBytes], { type: "image/png" }));
        return;
      }
      throw new Error("WebP encoder crashed");
    };
    const fromWebpThrow = await encodeCapture(makeCanvas());
    expect(fromWebpThrow?.type).toBe("image/png");
    expect(fromWebpThrow?.size).toBe(pngBytes.byteLength);

    // 3. Both PNG and WebP toBlob throw (e.g. tainted SecurityError canvas) -> rejects with the genuine PNG error and zero unhandled rejections.
    const taintError = new DOMException("Tainted canvases may not be exported.", "SecurityError");
    HTMLCanvasElement.prototype.toBlob = function (_cb, type) {
      if (type === "image/png") throw taintError;
      throw new DOMException("Tainted canvases may not be exported (webp).", "SecurityError");
    };
    await expect(encodeCapture(makeCanvas())).rejects.toThrow("Tainted canvases may not be exported.");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(unhandled).toEqual([]);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

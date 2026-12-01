import { afterEach, expect, test } from "bun:test";
import { THUMBNAIL_RULES } from "@critiqs/core";
import { scaleThumbnail } from "../src/thumbnail.ts";

// How a capture becomes a thumbnail: never wider than 1280 or taller than 4096, a JPEG, at most 500 KB.

const saved = { createImageBitmap: globalThis.createImageBitmap, getContext: HTMLCanvasElement.prototype.getContext, toBlob: HTMLCanvasElement.prototype.toBlob };
afterEach(() => {
  Object.assign(globalThis, { createImageBitmap: saved.createImageBitmap });
  HTMLCanvasElement.prototype.getContext = saved.getContext;
  HTMLCanvasElement.prototype.toBlob = saved.toBlob;
});

/** A browser whose captures decode at this size and whose JPEGs weigh `bytes(quality, width, height)`. */
function browser(width: number, height: number, bytes: (quality: number, width: number, height: number) => number) {
  const drawn: number[][] = [];
  const qualities: number[] = [];
  const painted: string[] = [];
  Object.assign(globalThis, { createImageBitmap: async () => ({ width, height, close() {} }) });
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
    const context = {
      fillStyle: "",
      fillRect: (x: number, y: number, w: number, h: number) => void painted.push(`${context.fillStyle} ${x},${y} ${w}x${h}`),
      drawImage: () => {
        painted.push("image");
        drawn.push([this.width, this.height]);
      },
    };
    return context as never;
  } as never;
  HTMLCanvasElement.prototype.toBlob = function (this: HTMLCanvasElement, callback: BlobCallback, type?: string, quality?: number) {
    qualities.push(quality!);
    callback(new Blob([new Uint8Array(bytes(quality!, this.width, this.height))], { type: type! }));
  };
  return { drawn, qualities, painted };
}

test("a wide capture is scaled to 1280 wide; a narrower one keeps its size", async () => {
  const wide = browser(2880, 1800, () => 1000);
  const image = await scaleThumbnail(new Blob(["png"]));
  expect(image?.type).toBe("image/jpeg");
  expect(wide.drawn).toEqual([[1280, 800]]);

  const narrow = browser(1100, 700, () => 1000);
  await scaleThumbnail(new Blob(["png"]));
  expect(narrow.drawn).toEqual([[1100, 700]]);
});

test("lower qualities are tried until the image fits", async () => {
  const fits = browser(1280, 800, (quality) => (quality > 0.6 ? THUMBNAIL_RULES.maxBytes + 1 : THUMBNAIL_RULES.maxBytes));
  expect((await scaleThumbnail(new Blob(["png"])))?.size).toBe(THUMBNAIL_RULES.maxBytes);
  expect(fits.qualities).toEqual([0.82, 0.7, 0.55]);
  expect(fits.drawn).toEqual([[1280, 800]]);
});

test("a picture too detailed for any quality is drawn smaller, keeping its shape, until it fits", async () => {
  // A full page of fine detail: even at 0.4 a JPEG weighs half a byte a pixel, so 1280 by 4096 is about 2.6 MB.
  const detailed = browser(1440, 8000, (quality, width, height) => Math.round(width * height * (quality + 0.1)));
  const image = await scaleThumbnail(new Blob(["png"]));
  expect(image!.size).toBeLessThanOrEqual(THUMBNAIL_RULES.maxBytes);
  const [first, ...smaller] = detailed.drawn;
  expect(first).toEqual([737, 4096]);
  expect(smaller.length).toBeGreaterThan(0);
  for (const [width, height] of smaller) expect(Math.abs(width! / height! - 1440 / 8000)).toBeLessThan(0.01);
});

test("bytes the browser can't decode, such as a truncated PNG or HTML named .png, save nothing", async () => {
  Object.assign(globalThis, {
    createImageBitmap: async () => {
      throw new DOMException("The source image could not be decoded.", "InvalidStateError");
    },
  });
  expect(await scaleThumbnail(new Blob(["<html>"], { type: "image/png" }))).toBeNull();
});

test("a browser that can't decode images saves nothing", async () => {
  Object.assign(globalThis, { createImageBitmap: undefined });
  expect(await scaleThumbnail(new Blob(["png"]))).toBeNull();
});

test("a page with no background of its own is drawn on white, not the black a JPEG gives transparency", async () => {
  const page = browser(1280, 800, () => 1000);
  await scaleThumbnail(new Blob(["png"]));
  expect(page.painted).toEqual(["#ffffff 0,0 1280x800", "image"]);
});

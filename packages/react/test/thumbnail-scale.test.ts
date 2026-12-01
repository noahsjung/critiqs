import { afterEach, expect, test } from "bun:test";
import { THUMBNAIL_RULES } from "@critiqs/core";
import { scaleThumbnail } from "../src/thumbnail.ts";

// How a capture becomes a thumbnail: never wider than 1280, a JPEG, at most 500 KB.

const saved = { createImageBitmap: globalThis.createImageBitmap, getContext: HTMLCanvasElement.prototype.getContext, toBlob: HTMLCanvasElement.prototype.toBlob };
afterEach(() => {
  Object.assign(globalThis, { createImageBitmap: saved.createImageBitmap });
  HTMLCanvasElement.prototype.getContext = saved.getContext;
  HTMLCanvasElement.prototype.toBlob = saved.toBlob;
});

/** A browser whose captures decode at this size and whose JPEGs weigh `bytes(quality)`. */
function browser(width: number, height: number, bytes: (quality: number) => number) {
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
  HTMLCanvasElement.prototype.toBlob = function (callback: BlobCallback, type?: string, quality?: number) {
    qualities.push(quality!);
    callback(new Blob([new Uint8Array(bytes(quality!))], { type: type! }));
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

test("lower qualities are tried until the image fits; none fitting saves nothing", async () => {
  const fits = browser(1280, 800, (quality) => (quality > 0.6 ? THUMBNAIL_RULES.maxBytes + 1 : THUMBNAIL_RULES.maxBytes));
  expect((await scaleThumbnail(new Blob(["png"])))?.size).toBe(THUMBNAIL_RULES.maxBytes);
  expect(fits.qualities).toEqual([0.82, 0.7, 0.55]);

  browser(1280, 800, () => THUMBNAIL_RULES.maxBytes + 1);
  expect(await scaleThumbnail(new Blob(["png"]))).toBeNull();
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

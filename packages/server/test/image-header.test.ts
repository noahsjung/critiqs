import { expect, test } from "bun:test";
import { IMAGE_HEADER_BYTES, readImageHeader } from "../src/image-header.ts";
import { jpegFile, pngFile } from "./images.ts";

const text = (value: string) => new TextEncoder().encode(value);

test("a PNG's or JPEG's type and size come from its header", () => {
  expect(readImageHeader(pngFile(1280, 800))).toEqual({ type: "image/png", width: 1280, height: 800 });
  expect(readImageHeader(jpegFile(1024, 3000))).toEqual({ type: "image/jpeg", width: 1024, height: 3000 });
});

test("a JPEG's size is found past its metadata, fill bytes and markers without a length", () => {
  const exif = [0xff, 0xe1, 0x10, 0x02, ...new Array(0x1000).fill(0)];
  const jpeg = jpegFile(640, 480);
  const file = new Uint8Array([0xff, 0xd8, ...exif, 0xff, 0xff, 0xd0, ...jpeg.slice(2)]);
  expect(readImageHeader(file)).toEqual({ type: "image/jpeg", width: 640, height: 480 });
});

test("anything else, a header cut short, or one with no size is no image", () => {
  for (const file of [
    text("plain text, not a picture"),
    text("GIF89a\x01\x00\x01\x00"),
    text("<svg xmlns='http://www.w3.org/2000/svg'/>"),
    new Uint8Array(0),
    pngFile().slice(0, 20),
    jpegFile().slice(0, 25),
    pngFile(0, 800),
    jpegFile(640, 0),
    // Image data before any frame.
    new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0x00, 0x08, 0, 0, 0, 0, 0, 0]),
  ]) {
    expect(readImageHeader(file)).toBeNull();
  }
});

test("a JPEG whose size comes only after the bytes read is no image", () => {
  const padding = [0xff, 0xe1, 0xff, 0xff, ...new Array(0xfffd).fill(0)];
  const file = new Uint8Array([0xff, 0xd8, ...padding, ...jpegFile(640, 480).slice(2)]);
  expect(file.byteLength).toBeGreaterThan(IMAGE_HEADER_BYTES);
  expect(readImageHeader(file)).toBeNull();
});

// Image files for tests: the first bytes of a real PNG or JPEG naming a size,
// padded with zeros to a given length. Enough for anything that reads an
// image's header (`readImageHeader`), not for drawing it.

function padded(head: number[], bytes: number): Uint8Array<ArrayBuffer> {
  const file = new Uint8Array(Math.max(bytes, head.length));
  file.set(head);
  return file;
}

const u32 = (value: number) => [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
const u16 = (value: number) => [(value >>> 8) & 0xff, value & 0xff];

/** A PNG of `width` by `height` pixels: its signature and IHDR chunk. */
export function pngFile(width = 1280, height = 800, bytes = 64): Uint8Array<ArrayBuffer> {
  return padded([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...u32(13), 0x49, 0x48, 0x44, 0x52, ...u32(width), ...u32(height), 8, 2, 0, 0, 0], bytes);
}

/** A JPEG of `width` by `height` pixels, as a browser's canvas writes one: start of image, a JFIF segment, then its frame. */
export function jpegFile(width = 1280, height = 800, bytes = 64): Uint8Array<ArrayBuffer> {
  const jfif = [0xff, 0xe0, ...u16(16), 0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, ...u16(1), ...u16(1), 0, 0];
  const frame = [0xff, 0xc0, ...u16(17), 8, ...u16(height), ...u16(width), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
  return padded([0xff, 0xd8, ...jfif, ...frame], bytes);
}

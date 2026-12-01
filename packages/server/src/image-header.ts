// What an uploaded image really is, read from its first bytes rather than
// taken from the type its upload declared. Each store records it where it
// has the bytes (Convex's upload routes, SQLite's stored file) and reports it
// with the file (`FileInfo.image`), so a rule that needs a real picture, such
// as a project's thumbnail, can check it.

/** A PNG or JPEG file's type and size in pixels, from its header. */
export interface ImageHeader {
  type: "image/png" | "image/jpeg";
  width: number;
  height: number;
}

/** How much of a file `readImageHeader` reads: a JPEG's size can follow some of its metadata. */
export const IMAGE_HEADER_BYTES = 64 * 1024;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * The header of a PNG or JPEG file starting at `bytes`, or null when it is
 * neither, its header is cut short, or it names no size. Reads at most
 * `IMAGE_HEADER_BYTES`.
 */
export function readImageHeader(bytes: Uint8Array): ImageHeader | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, IMAGE_HEADER_BYTES));
  const size = view.byteLength;
  const sized = (type: ImageHeader["type"], width: number, height: number) => (width > 0 && height > 0 ? { type, width, height } : null);
  // PNG: the signature, then the IHDR chunk, whose data starts with the width and height.
  if (size >= 24 && PNG_SIGNATURE.every((byte, index) => view.getUint8(index) === byte)) {
    if (String.fromCharCode(view.getUint8(12), view.getUint8(13), view.getUint8(14), view.getUint8(15)) !== "IHDR") return null;
    return sized("image/png", view.getUint32(16), view.getUint32(20));
  }
  // JPEG: start of image, then segments until a start of frame, which holds the height and width.
  if (size < 4 || view.getUint8(0) !== 0xff || view.getUint8(1) !== 0xd8) return null;
  let at = 2;
  while (at + 4 <= size) {
    if (view.getUint8(at) !== 0xff) return null;
    const marker = view.getUint8(at + 1);
    // Fill bytes, and markers without a length.
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    // The image data or its end before any frame: no size.
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = view.getUint16(at + 2);
    if (length < 2) return null;
    // Start of frame, any kind; C4, C8 and CC are other segments.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (at + 9 > size) return null;
      return sized("image/jpeg", view.getUint16(at + 7), view.getUint16(at + 5));
    }
    at += 2 + length;
  }
  return null;
}

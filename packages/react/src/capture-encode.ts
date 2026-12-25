/** High enough that small text stays as sharp as in the PNG; colored text and thin colored lines turn slightly duller. */
const JPEG_QUALITY = 0.92;
/** The least a JPEG must save to replace the exact PNG: about a third of a second at 2.5 Mbps. */
const JPEG_MIN_SAVING_BYTES = 100_000;

/**
 * A capture's canvas as an image to upload while the reviewer waits: a JPEG
 * where that saves at least `JPEG_MIN_SAVING_BYTES`, else the exact PNG, as
 * when the browser can't encode a JPEG. A JPEG has no transparency, so the
 * canvas must be painted opaque first. Null when it can't be encoded at all.
 *
 * Both are encoded at once: on a busy page the browser can take a second to
 * start encoding, which the two then share.
 */
export async function encodeCapture(canvas: HTMLCanvasElement): Promise<Blob | null> {
  const encode = (type: string, quality?: number) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
  const [png, jpeg] = await Promise.all([encode("image/png"), encode("image/jpeg", JPEG_QUALITY)]);
  // A browser that can't encode a type answers with a PNG instead.
  if (png === null || jpeg?.type !== "image/jpeg") return png;
  return png.size - jpeg.size >= JPEG_MIN_SAVING_BYTES ? jpeg : png;
}

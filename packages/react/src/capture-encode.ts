// Encodes a rendered capture canvas as pixel-exact lossless WebP (VP8L) when
// the browser supports it, the encoded bytes are provably lossless and match
// the canvas across a full-frame verification grid, and the result is strictly
// smaller than PNG within a bounded time budget. Otherwise falls back cleanly
// to PNG — never silently emitting lossy WebP or JPEG.

/** Minimum byte length of a RIFF/WEBP container carrying at least one chunk header. */
const MIN_WEBP_BYTES = 20;
/** VP8L bitstream signature byte (RFC 9649 §4.1). */
const VP8L_SIGNATURE = 0x2f;
/** VP8X extended-header animation flag bit (RFC 9649 §2.7). */
const VP8X_ANIMATION_FLAG = 0x02;
/** Grid size per axis used to verify decoded pixels against the source canvas. */
const VERIFY_GRID = 8;
/** Default extra time allowed for lossless WebP encode + verification after PNG finishes. */
const DEFAULT_WEBP_BUDGET_MS = 1_500;
/** Margin reserved before `deadline` so a finished PNG is returned instead of timing out. */
const DEADLINE_MARGIN_MS = 150;

export interface EncodeCaptureOptions {
  /** `performance.now()` timestamp after which the caller aborts the capture. */
  deadline?: number;
  /** Maximum uploadable byte size; when PNG exceeds this, WebP may use the remaining time to rescue the capture. */
  maxBytes?: number;
  /** Extra milliseconds to wait for lossless WebP once PNG finishes (default 1500 ms). */
  webpBudgetMs?: number;
}

/**
 * Encodes `canvas` as PNG and attempts lossless WebP (`quality = 1`) in
 * parallel. Returns the WebP blob ONLY when:
 * 1. PNG encoding succeeded (so we have a verified lossless baseline),
 * 2. WebP encoding and verification finish within the remaining time budget
 *    (a slow or stalled WebP encoder never discards a finished PNG),
 * 3. WebP encoding returned `image/webp` strictly smaller than PNG,
 * 4. the WebP container is provably a single lossless `VP8L` image matching
 *    `canvas.width × canvas.height` with no lossy (`VP8 `), `ALPH`,
 *    animation chunks, or trailing bytes, and
 * 5. the browser decodes the WebP blob cleanly to the exact dimensions with
 *    zero pixel delta against `canvas` on an 8×8 verification grid.
 *
 * In all other cases, falls back cleanly to `image/png`.
 */
export async function encodeCapture(canvas: HTMLCanvasElement, options?: EncodeCaptureOptions): Promise<Blob | null> {
  const encode = (type: string, quality?: number) =>
    new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
  const pngPromise = encode("image/png");
  // Optional WebP encoding must never cause an unhandled rejection when PNG
  // also rejects (e.g. a tainted canvas) or discard an already-finished PNG.
  const webpPromise = encode("image/webp", 1).catch(() => null);

  const png = await pngPromise;
  if (png === null) return null;

  const normalBudget = options?.webpBudgetMs ?? DEFAULT_WEBP_BUDGET_MS;
  const untilDeadline =
    options?.deadline === undefined ? Infinity : Math.max(0, options.deadline - performance.now() - DEADLINE_MARGIN_MS);
  const rescueOverLimit = options?.maxBytes !== undefined && png.size > options.maxBytes;
  const budgetMs = rescueOverLimit
    ? options?.deadline === undefined
      ? normalBudget * 2
      : untilDeadline
    : Math.min(normalBudget, untilDeadline);
  if (budgetMs <= 0) return png;

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const candidate = await Promise.race([
      verifyLosslessCandidate(canvas, png, webpPromise).catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), budgetMs);
      }),
    ]);
    return candidate ?? png;
  } finally {
    clearTimeout(timer);
  }
}

async function verifyLosslessCandidate(
  canvas: HTMLCanvasElement,
  png: Blob,
  webpPromise: Promise<Blob | null>,
): Promise<Blob | null> {
  const webp = await webpPromise;
  if (webp === null || webp.type !== "image/webp" || webp.size >= png.size) return null;
  const bytes = new Uint8Array(await webp.arrayBuffer());
  if (!isLosslessWebp(bytes, canvas.width, canvas.height)) return null;
  if (!(await decodesIdenticallyOnGrid(canvas, webp))) return null;
  return webp;
}

/**
 * Verifies that `bytes` is a well-formed RIFF/WEBP container whose sole image
 * payload is a lossless `VP8L` bitstream (RFC 9649) with version 0 and
 * dimensions matching `expectedWidth × expectedHeight` (when positive).
 *
 * Rejects lossy `VP8 `, `ALPH`, animated (`ANIM`/`ANMF` or `VP8X` animation
 * flag), malformed/truncated RIFF payloads, trailing bytes after the RIFF
 * container, duplicate `VP8L` chunks, and any unsupported container layout.
 */
export function isLosslessWebp(bytes: Uint8Array, expectedWidth?: number, expectedHeight?: number): boolean {
  if (bytes.byteLength < MIN_WEBP_BYTES) return false;
  if (expectedWidth !== undefined && (expectedWidth <= 0 || expectedWidth > 16_384)) return false;
  if (expectedHeight !== undefined && (expectedHeight <= 0 || expectedHeight > 16_384)) return false;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (fourcc(bytes, 0) !== "RIFF" || fourcc(bytes, 8) !== "WEBP") return false;
  const riffSize = view.getUint32(4, true);
  if (riffSize < 12 || 8 + riffSize !== bytes.byteLength) return false;

  const end = 8 + riffSize;
  let offset = 12;
  let sawVp8x = false;
  let sawVp8l = false;

  while (offset < end) {
    if (offset + 8 > end) return false;
    const tag = fourcc(bytes, offset);
    const size = view.getUint32(offset + 4, true);
    const payloadStart = offset + 8;
    const payloadEnd = payloadStart + size;
    if (payloadEnd > end) return false;

    if (offset === 12) {
      if (tag === "VP8X") {
        if (size !== 10) return false;
        // Reject animated extended WebP, which can contain lossy frames.
        if ((bytes[payloadStart]! & VP8X_ANIMATION_FLAG) !== 0) return false;
        const canvasWidth = (bytes[payloadStart + 4]! | (bytes[payloadStart + 5]! << 8) | (bytes[payloadStart + 6]! << 16)) + 1;
        const canvasHeight = (bytes[payloadStart + 7]! | (bytes[payloadStart + 8]! << 8) | (bytes[payloadStart + 9]! << 16)) + 1;
        if (expectedWidth !== undefined && canvasWidth !== expectedWidth) return false;
        if (expectedHeight !== undefined && canvasHeight !== expectedHeight) return false;
        sawVp8x = true;
      } else if (tag !== "VP8L") {
        // Simple WebP must start directly with VP8L (not lossy "VP8 ").
        return false;
      }
    } else if (tag === "VP8X") {
      return false;
    }

    if (tag === "VP8 " || tag === "ALPH" || tag === "ANIM" || tag === "ANMF") return false;

    if (tag === "VP8L") {
      if (sawVp8l || size < 5) return false;
      if (bytes[payloadStart] !== VP8L_SIGNATURE) return false;
      const header = view.getUint32(payloadStart + 1, true);
      const width = (header & 0x3fff) + 1;
      const height = ((header >>> 14) & 0x3fff) + 1;
      const version = (header >>> 29) & 0x07;
      if (version !== 0) return false;
      if (expectedWidth !== undefined && width !== expectedWidth) return false;
      if (expectedHeight !== undefined && height !== expectedHeight) return false;
      sawVp8l = true;
      // Simple VP8L has no other chunks after the bitstream.
      if (!sawVp8x && payloadEnd + (size & 1) < end) return false;
    }

    const nextOffset = payloadEnd + (size & 1);
    if (nextOffset > end) return false;
    offset = nextOffset;
  }

  return sawVp8l;
}

function fourcc(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(bytes[offset]!, bytes[offset + 1]!, bytes[offset + 2]!, bytes[offset + 3]!);
}

/**
 * Decodes `webp` via `createImageBitmap` and compares an 8×8 grid of pixels
 * spanning the entire frame against `source` (`canvas`) with smoothing disabled.
 * Fails closed (`false`) if `createImageBitmap` is unavailable, decoding fails,
 * dimensions differ, or any sampled R/G/B/A byte differs.
 */
async function decodesIdenticallyOnGrid(source: HTMLCanvasElement, webp: Blob): Promise<boolean> {
  if (typeof createImageBitmap !== "function") return false;
  if (source.width <= 0 || source.height <= 0) return false;
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(webp);
    if (bitmap.width !== source.width || bitmap.height !== source.height) return false;
    const scratch = document.createElement("canvas");
    scratch.width = VERIFY_GRID;
    scratch.height = VERIFY_GRID;
    const ctx = scratch.getContext("2d", { willReadFrequently: true });
    if (ctx === null || typeof ctx.getImageData !== "function") return false;
    ctx.imageSmoothingEnabled = false;

    const sample = (image: CanvasImageSource, width: number, height: number): Uint8Array => {
      ctx.clearRect(0, 0, VERIFY_GRID, VERIFY_GRID);
      for (let gy = 0; gy < VERIFY_GRID; gy++) {
        const sy = Math.min(height - 1, Math.floor(((gy + 0.5) * height) / VERIFY_GRID));
        for (let gx = 0; gx < VERIFY_GRID; gx++) {
          const sx = Math.min(width - 1, Math.floor(((gx + 0.5) * width) / VERIFY_GRID));
          ctx.drawImage(image, sx, sy, 1, 1, gx, gy, 1, 1);
        }
      }
      return new Uint8Array(ctx.getImageData(0, 0, VERIFY_GRID, VERIFY_GRID).data);
    };

    const expected = sample(source, source.width, source.height);
    const actual = sample(bitmap, bitmap.width, bitmap.height);
    if (expected.byteLength !== actual.byteLength) return false;
    for (let i = 0; i < expected.byteLength; i++) {
      if (expected[i] !== actual[i]) return false;
    }
    return true;
  } catch {
    return false;
  } finally {
    bitmap?.close();
  }
}

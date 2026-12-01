import { THUMBNAIL_RULES } from "@critiqs/core";
import { useEffect, useRef } from "react";
import { PAGE_CAPTURE_MS } from "./page-layer/deadlines.ts";
import type { PageLink } from "./page-layer/link.ts";
import type { CritiqsTransport } from "./transport.ts";

// A project's thumbnail, taken in the review page: the frame's view, captured
// the way a comment's is (the page layer's `capture`), made small, uploaded as
// a screenshot, and saved as the project's thumbnail (`setThumbnail`). The
// review page decides when and of which page (`ReviewSurface.captureThumbnail`);
// it is a courtesy, so a failure anywhere is dropped without a word.

/**
 * The review page's request for the project's thumbnail: of one page only,
 * and while the frame still suits it.
 */
export interface ThumbnailRequest {
  /** The page approved, its origin and path (`https://shop.example/home`), as the frame's mapped address names it: no other page is captured or saved. */
  page: string;
  /** Whether the frame still suits a thumbnail now, such as being wide enough; asked right before the capture and again before saving. */
  ready(): boolean;
}

/** Whether a mapped frame address shows the approved page: the same origin and path, whatever its query or fragment. */
function onPage(address: string, page: string): boolean {
  try {
    const shown = new URL(address);
    const approved = new URL(page);
    return shown.origin === approved.origin && shown.pathname === approved.pathname;
  } catch {
    return false;
  }
}

/** JPEG qualities tried in turn until the image fits `THUMBNAIL_RULES.maxBytes`. */
const QUALITIES = [0.82, 0.7, 0.55, 0.4];

/**
 * The capture as a thumbnail: at most `THUMBNAIL_RULES.maxWidth` wide and
 * `maxHeight` tall, as a JPEG of at most `maxBytes`; null when the browser
 * can't draw it or no quality fits.
 */
export async function scaleThumbnail(image: Blob): Promise<Blob | null> {
  if (typeof createImageBitmap !== "function") return null;
  const bitmap = await createImageBitmap(image);
  try {
    const scale = Math.min(1, THUMBNAIL_RULES.maxWidth / bitmap.width, THUMBNAIL_RULES.maxHeight / bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (context === null) return null;
    // A JPEG has no transparency: a page with no background of its own would turn black, hiding its text.
    // Paint what a browser shows behind such a page first.
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of QUALITIES) {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      if (blob !== null && blob.type === "image/jpeg" && blob.size <= THUMBNAIL_RULES.maxBytes) return blob;
    }
    return null;
  } finally {
    bitmap.close();
  }
}

/**
 * Takes the project's thumbnail once, the first time it is asked for
 * (`request`) while the reviewer is signed in with the project known and the
 * backend saves thumbnails. Only the approved page is taken: the frame's
 * address must show it, and the request be `ready`, right before the capture,
 * once it is back, and again right before saving; otherwise nothing is saved.
 */
export function useThumbnailCapture({ request, page, transport, projectId }: { request: ThumbnailRequest | null; page: PageLink; transport: CritiqsTransport; projectId: string | null }): void {
  const taken = useRef(false);
  useEffect(() => {
    const save = transport.setThumbnail;
    if (request === null || projectId === null || save === undefined || taken.current) return;
    const still = () => onPage(page.getState().url, request.page) && request.ready();
    if (!still()) return;
    taken.current = true;
    void (async () => {
      const captured = await page.request("capture", { marker: null, image: null }, { timeoutMs: PAGE_CAPTURE_MS });
      if (captured.status !== "captured" || !still()) return;
      const image = await scaleThumbnail(captured.image);
      if (image === null) return;
      const fileId = await transport.uploadImage(projectId, image);
      if (!still()) return;
      await save(projectId, fileId);
    })().catch(() => undefined);
  }, [request, page, transport, projectId]);
}

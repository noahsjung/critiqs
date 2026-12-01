import { type CaptureOutcome, type ProjectSite, THUMBNAIL_RULES, thumbnailStale } from "@critiqs/core";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { PageLink } from "./page-layer/link.ts";
import type { CritiqsTransport } from "./transport.ts";

// A project's thumbnail: the view of its landing page, captured the way a
// comment's is (from the extension's screenshot where it has one, else the
// page layer's `capture`), made small, uploaded as a screenshot, and saved as
// the project's thumbnail (`setThumbnail`). On the live site the panel
// decides when (`useLiveThumbnail`); in a review link's page the review page
// does (`ReviewSurface.captureThumbnail`). It is a courtesy, so a failure
// anywhere is dropped without a word.

/**
 * A request for the project's thumbnail: of one page only, and while the
 * view still suits it.
 */
export interface ThumbnailRequest {
  /** The page approved, its origin and path (`https://shop.example/home`), as the page's address names it: no other page is captured or saved. */
  page: string;
  /** Whether the view still suits a thumbnail now, such as being wide enough; asked right before the capture and again before saving. */
  ready(): boolean;
}

/** An address's origin and path (`https://shop.example/home`), whatever its query or fragment; null when it can't be read. */
function pageOf(address: string): string | null {
  try {
    const url = new URL(address);
    return `${url.origin}${url.pathname}`;
  } catch {
    return null;
  }
}

/** The primary site's origin with the review address's path (`https://shop.example/home`); null when either can't be read. */
function landingPage(origin: string, reviewUrl: string): string | null {
  try {
    return `${new URL(origin).origin}${new URL(reviewUrl).pathname}`;
  } catch {
    return null;
  }
}

/** JPEG qualities tried in turn, at each size, until the image fits `THUMBNAIL_RULES.maxBytes`. */
const QUALITIES = [0.82, 0.7, 0.55, 0.4];

/** The most a size shrinks in one step when no quality fits, so a size just over the limit isn't cut more than it needs. */
const MAX_SHRINK = 0.9;

/**
 * The capture as a thumbnail: at most `THUMBNAIL_RULES.maxWidth` wide and
 * `maxHeight` tall, as a JPEG of at most `maxBytes`. When no quality fits,
 * the picture is drawn smaller, keeping its shape, until one does, so any
 * image the browser can draw gives a thumbnail. Null when the browser can't
 * draw it: no `createImageBitmap` or canvas, or bytes it can't decode.
 */
export async function scaleThumbnail(image: Blob): Promise<Blob | null> {
  if (typeof createImageBitmap !== "function") return null;
  const bitmap = await createImageBitmap(image).catch(() => null);
  if (bitmap === null) return null;
  try {
    let scale = Math.min(1, THUMBNAIL_RULES.maxWidth / bitmap.width, THUMBNAIL_RULES.maxHeight / bitmap.height);
    for (;;) {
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
      let smallest = Infinity;
      for (const quality of QUALITIES) {
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
        if (blob === null || blob.type !== "image/jpeg") return null;
        if (blob.size <= THUMBNAIL_RULES.maxBytes) return blob;
        smallest = Math.min(smallest, blob.size);
      }
      if (canvas.width === 1 && canvas.height === 1) return null;
      // A JPEG's size follows its area: shrink each side by the square root of how far over it is, a little more to land under.
      scale *= Math.min(MAX_SHRINK, Math.sqrt(THUMBNAIL_RULES.maxBytes / smallest) * 0.95);
    }
  } finally {
    bitmap.close();
  }
}

/**
 * Takes the project's thumbnail once, the first time it is asked for
 * (`request`) while the reviewer is signed in with the project known and the
 * backend saves thumbnails. Right before the capture, the project's thumbnail
 * is read once more (`projectThumbnail`, where the transport has it): one
 * saved since the request was made, such as from another tab, that is still
 * fresh stops it, as does a failed read. Only the approved page is taken: the page's
 * address must show it, and the request be `ready`, right before the capture,
 * once it is back, and again right before saving; otherwise nothing is saved.
 * Once the page has shown another address, even for a moment, it is not taken
 * at all, whatever the page shows later. `capture` takes the view with no
 * marker, as a comment's capture does, once its turn comes (captures run one at
 * a time), and only if `wanted` still says so then.
 */
export function useThumbnailCapture({
  request,
  page,
  transport,
  projectId,
  capture,
}: {
  request: ThumbnailRequest | null;
  page: PageLink;
  transport: CritiqsTransport;
  projectId: string | null;
  capture: (wanted: () => boolean) => Promise<CaptureOutcome>;
}): void {
  const taken = useRef(false);
  useEffect(() => {
    const save = transport.setThumbnail;
    if (request === null || projectId === null || save === undefined || taken.current) return;
    let left = false;
    const onPage = () => pageOf(page.getState().url) === pageOf(request.page);
    const still = () => !left && onPage() && request.ready();
    if (!still()) return;
    taken.current = true;
    // Leaving the approved page, even for a moment, ends this thumbnail: a capture waiting its turn, or under way,
    // could otherwise be of the other page, or of the first one in another state.
    const stop = page.subscribe(() => {
      if (!onPage()) left = true;
    });
    void (async () => {
      const lookUp = transport.projectThumbnail;
      if (lookUp !== undefined && !thumbnailStale(await lookUp(projectId), Date.now())) return;
      if (!still()) return;
      const captured = await capture(still);
      if (captured.status !== "captured" || !still()) return;
      const image = await scaleThumbnail(captured.image);
      if (image === null) return;
      const fileId = await transport.uploadImage(projectId, image);
      if (!still()) return;
      await save(projectId, fileId);
    })()
      .catch(() => undefined)
      .finally(stop);
  }, [request, page, transport, projectId, capture]);
}

/** How long the first page must go without changing before its thumbnail is taken, and the longest a busy page is waited for. */
const SETTLE_MS = 1_500;
const SETTLE_LIMIT_MS = 6_000;

/**
 * The first page the panel showed, by origin and path, once it has settled:
 * gone `SETTLE_MS` without a change, or shown for `SETTLE_LIMIT_MS`. Null
 * until then, and for good once the page shows another path.
 */
function useFirstSettledPage(page: PageLink): string | null {
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    const first = pageOf(page.getState().url);
    if (first === null) return;
    const since = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = () => {
      clearTimeout(timer);
      const now = Date.now();
      timer = setTimeout(() => setSettled(first), Math.max(0, Math.min(now + SETTLE_MS, since + SETTLE_LIMIT_MS) - now));
    };
    wait();
    const stop = page.subscribe(() => {
      if (pageOf(page.getState().url) === first) return wait();
      clearTimeout(timer);
      stop();
      setSettled(null);
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [page]);
  return settled;
}

/**
 * The live site's request for the project's thumbnail, where the panel is on
 * the page itself (installed Critiqs, or the extension's Critiqs on the page), under
 * the rule the review page uses: for its owners and organization members
 * (those who get its `sites`), on its primary site at its review address's
 * path, once the first page the panel showed has settled there, while the
 * view is at least `THUMBNAIL_RULES.minFrameWidth` wide, when the project has
 * no thumbnail or one older than `staleMs`. Null otherwise. `projectId` is
 * null where the panel takes none.
 */
export function useLiveThumbnail({
  page,
  transport,
  projectId,
  sites,
  reviewUrl,
}: {
  page: PageLink;
  transport: CritiqsTransport;
  projectId: string | null;
  sites: ProjectSite[] | null;
  reviewUrl: string | null;
}): ThumbnailRequest | null {
  const first = useFirstSettledPage(page);
  const primary = sites?.find((site) => site.primary)?.origin ?? null;
  const approved = primary === null || reviewUrl === null ? null : landingPage(primary, reviewUrl);
  const lookUp = transport.projectThumbnail;
  // Asked once the first page has settled on the approved one: whether the project needs a new thumbnail.
  const asking = lookUp !== undefined && projectId !== null && approved !== null && first === approved ? projectId : null;
  const [needed, setNeeded] = useState<{ projectId: string; stale: boolean } | null>(null);
  useEffect(() => {
    if (asking === null || lookUp === undefined) return;
    let current = true;
    lookUp(asking).then(
      (thumbnail) => current && setNeeded({ projectId: asking, stale: thumbnailStale(thumbnail, Date.now()) }),
      () => current && setNeeded({ projectId: asking, stale: false }),
    );
    return () => {
      current = false;
    };
  }, [asking, lookUp]);
  const width = useSyncExternalStore(page.subscribe, () => page.getState().viewport.width);
  const wanted = asking !== null && needed?.projectId === asking && needed.stale && width >= THUMBNAIL_RULES.minFrameWidth ? approved : null;
  return useMemo(() => (wanted === null ? null : { page: wanted, ready: () => page.getState().viewport.width >= THUMBNAIL_RULES.minFrameWidth }), [wanted, page]);
}

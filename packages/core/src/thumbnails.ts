// A project's thumbnail: a saved picture of its landing page, shown on the
// website's Projects page. The panel takes it when an owner or organization
// member opens the project's primary site, live (installed Critiqs or the
// extension) or in a review link's page, and the backend keeps one per
// project (`projects:setThumbnail`).

/** A project's thumbnail as the workspace reports it: the image's protected address, read with the person's sign-in, and when it was taken. */
export interface ProjectThumbnail {
  url: string;
  capturedAt: number;
}

export const THUMBNAIL_RULES = {
  /** The image types a thumbnail may be. */
  types: ["image/jpeg", "image/png"] as readonly string[],
  /** The largest thumbnail the backend keeps. */
  maxBytes: 500 * 1024,
  /** The widest thumbnail the panel saves; a wider view is scaled down. */
  maxWidth: 1280,
  /** The tallest thumbnail the backend keeps; a taller view is scaled down to fit. */
  maxHeight: 4096,
  /** The narrowest view a thumbnail is taken from: narrower, the landing page shows its phone layout. */
  minFrameWidth: 1024,
  /** How old a thumbnail gets before a new one is taken. */
  staleMs: 24 * 60 * 60_000,
  /** The backend saves at most one thumbnail per project in this time. */
  intervalMs: 60 * 60_000,
} as const;

/** Whether a new thumbnail should be taken: there is none, or it is older than `staleMs`. */
export function thumbnailStale(thumbnail: Pick<ProjectThumbnail, "capturedAt"> | null, now: number): boolean {
  return thumbnail === null || now - thumbnail.capturedAt >= THUMBNAIL_RULES.staleMs;
}

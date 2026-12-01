// A project's thumbnail: a saved picture of its landing page, shown on the
// website's Projects page. The panel takes it when an owner or organization
// member opens the project's primary site, live (installed Critiqs or the
// extension) or in a review link's page, and the backend keeps one per
// project (`projects:setThumbnail`). Its owners may replace it with an image
// of their own (`custom`), which stays until they choose automatic again
// (`projects:resetThumbnail`); meanwhile no capture replaces it.

/** Where a project's thumbnail came from: the panel's capture of its landing page, or an image its owners uploaded. */
export type ThumbnailSource = "auto" | "custom";

/** A project's thumbnail as the workspace reports it: the image's protected address, read with the person's sign-in, when it was saved, and where it came from. */
export interface ProjectThumbnail {
  url: string;
  capturedAt: number;
  /** Absent from backends before custom thumbnails, whose thumbnails are all automatic. */
  source?: ThumbnailSource;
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
  /** The backend saves at most one automatic thumbnail per project in this time. */
  intervalMs: 60 * 60_000,
  /** How many custom thumbnails a project's owners may upload in `customWindowMs`. */
  customPerWindow: 10,
  customWindowMs: 60 * 60_000,
  /** The image types an owner may pick for a custom thumbnail; the browser scales it to a JPEG before upload. */
  pickTypes: ["image/png", "image/jpeg", "image/webp"] as readonly string[],
} as const;

/** Whether a new thumbnail should be taken: there is none, or an automatic one older than `staleMs`. A custom one never is. */
export function thumbnailStale(thumbnail: Pick<ProjectThumbnail, "capturedAt" | "source"> | null, now: number): boolean {
  if (thumbnail === null) return true;
  return thumbnail.source !== "custom" && now - thumbnail.capturedAt >= THUMBNAIL_RULES.staleMs;
}

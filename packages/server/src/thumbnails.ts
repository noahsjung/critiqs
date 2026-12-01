import { THUMBNAIL_RULES } from "@critiqs/core";
import { fail } from "./errors.ts";
import { currentReviewer, requireProject, requireUser, UPLOAD_MINUTES } from "./operations.ts";
import { mayGetReviewLinks } from "./organizations.ts";
import type { Identity, Store } from "./store.ts";

// A project's thumbnail: a picture of its landing page, which the review page
// takes and uploads as a screenshot (`authorizeUpload`, then the backend's
// upload route), then saves here. The image comes from a frame Critiqs doesn't
// trust: only what its stored bytes' header says (`FileInfo.image`) and its
// size are relied on, never the type its upload declared alone, and it is
// served only through the backend's protected capture route.

/**
 * Saves an uploaded image as the project's thumbnail, for its owners and its
 * organization's members (`mayGetReviewLinks`), the people the review page
 * takes one for. At most one per project every `THUMBNAIL_RULES.intervalMs`.
 * The image must be a fresh upload whose bytes are a PNG or JPEG of at most
 * `maxWidth` by `maxHeight` pixels and `maxBytes`, that nothing else uses;
 * the previous thumbnail's file is deleted.
 */
export async function setProjectThumbnail(store: Store, identity: Identity | null, args: { projectId: string; fileId: string }, now = Date.now()): Promise<void> {
  const user = await requireUser(store, identity);
  const project = await requireProject(store, user, args.projectId);
  if (!(await mayGetReviewLinks(store, project, user._id))) fail("forbidden", "Only the project's owners and its organization's members can set its thumbnail.");
  const previous = project.thumbnail ?? null;
  if (previous !== null && now - previous.capturedAt < THUMBNAIL_RULES.intervalMs) fail("limit", "This project's thumbnail was saved less than an hour ago.");
  const id = store.normalizeId("files", args.fileId);
  const file = id === null ? null : await store.files.info(id);
  if (id === null || file === null) fail("invalid", "The uploaded image was not found.");
  // Its bytes must be a PNG or JPEG with a size, of the type it is served as (uploads without a declared type are
  // served as downloads, never rendered), so the Projects page never gets something it can't show.
  const image = file.image;
  const declared = file.contentType?.split(";")[0]!.trim().toLowerCase();
  if (image === undefined || !THUMBNAIL_RULES.types.includes(image.type) || (declared !== undefined && declared !== image.type)) {
    fail("invalid", "A thumbnail must be a PNG or JPEG image.");
  }
  if (image.width > THUMBNAIL_RULES.maxWidth || image.height > THUMBNAIL_RULES.maxHeight) {
    fail("invalid", `Thumbnails are limited to ${THUMBNAIL_RULES.maxWidth} by ${THUMBNAIL_RULES.maxHeight} pixels.`);
  }
  if (file.size > THUMBNAIL_RULES.maxBytes) fail("invalid", "Thumbnails are limited to 500 KB.");
  if (file.createdAt < now - UPLOAD_MINUTES * 60_000) fail("invalid", "Upload the image again.");
  if ((await store.threads.byCaptureFile(id)) !== null) fail("invalid", "This image already belongs to a thread.");
  if ((await store.projects.byThumbnailFile(id)) !== null) fail("invalid", "This image is already a project's thumbnail.");
  await store.projects.patch(project._id, { thumbnail: { fileId: id, capturedAt: now } });
  if (previous !== null) await store.files.delete(previous.fileId);
}

/**
 * File ID of a project's thumbnail, for the people it is taken for: its
 * owners and its organization's members (`mayGetReviewLinks`), never every
 * reviewer of a project open to anyone. Null before its first.
 */
export async function authorizedThumbnail(store: Store, identity: Identity | null, args: { projectId: string }): Promise<string | null> {
  const { user } = await currentReviewer(store, identity);
  const project = await requireProject(store, user, args.projectId);
  if (user === null || !(await mayGetReviewLinks(store, project, user._id))) fail("forbidden", "Only the project's owners and its organization's members can see its thumbnail.");
  return project.thumbnail?.fileId ?? null;
}

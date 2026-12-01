import { afterEach, expect, setSystemTime, test } from "bun:test";
import { THUMBNAIL_RULES } from "@critiqs/core";
import * as ops from "../src/operations.ts";
import type { Identity } from "../src/store.ts";
import { authorizedThumbnail, setProjectThumbnail } from "../src/thumbnails.ts";
import { listWorkspace } from "../src/workspace.ts";
import { anchor, type ContractBackend, reviewer } from "./contract.ts";
import { jpegFile, pngFile } from "./images.ts";

/**
 * Project thumbnails on every backend: who may save one, how often, which
 * images it takes, what happens to the one it replaces, and how the
 * workspace reports it.
 */
export function defineThumbnailsContract(name: string, fresh: () => ContractBackend) {
  const dana = reviewer("Dana");
  const lee = reviewer("Lee");
  const riley = reviewer("Riley");
  const hour = THUMBNAIL_RULES.intervalMs;

  afterEach(() => setSystemTime());

  const thumbnailUrl = (projectId: string, capturedAt: number) => `https://backend.example/capture?thumbnail=${projectId}&at=${capturedAt}`;
  const save = (backend: ContractBackend, who: Identity, projectId: string, fileId: string) =>
    backend.run((store) => setProjectThumbnail(store, who, { projectId, fileId }));
  const listed = async (backend: ContractBackend, who: Identity, projectId: string, withThumbnails = true) =>
    (await backend.run((store) => listWorkspace(store, who, withThumbnails ? { thumbnailUrl } : {}))).projects.find((project) => project._id === projectId);
  async function project(backend: ContractBackend) {
    const projectId = await backend.run((store) => ops.createProject(store, dana, { name: "Acme" }));
    const organizationId = (await backend.run((store) => ops.getProject(store, dana, { projectId }))).organization!.id;
    await backend.run(async (store) => {
      const user = await ops.requireUser(store, lee);
      await store.memberships.insert({ organizationId, userId: user._id, role: "member", createdAt: Date.now() });
    });
    return projectId;
  }

  test(`${name}: owners and organization members save a thumbnail and read it, which the workspace reports; other reviewers do neither`, async () => {
    const backend = fresh();
    setSystemTime(new Date("2026-11-29T12:00:00Z"));
    const projectId = await project(backend);
    expect((await listed(backend, dana, projectId))!.thumbnail).toBeNull();
    // A backend that doesn't report thumbnails leaves the field out.
    expect(await listed(backend, dana, projectId, false)).not.toHaveProperty("thumbnail");

    // Riley may review the project, open to anyone, but isn't in its organization.
    await backend.run((store) => ops.createThread(store, riley, { projectId, anchor, body: "Hi", tags: [], capture: { status: "failed", failureReason: "Blocked" } }));
    await expect(save(backend, riley, projectId, await backend.saveFile("image/jpeg", jpegFile()))).rejects.toMatchObject({ code: "forbidden" });
    await expect(save(backend, reviewer("Nobody"), "not-a-project", await backend.saveFile("image/jpeg", jpegFile()))).rejects.toThrow();

    const first = await backend.saveFile("image/jpeg", jpegFile());
    await save(backend, lee, projectId, first);
    const capturedAt = Date.now();
    expect((await listed(backend, dana, projectId))!.thumbnail).toEqual({ url: thumbnailUrl(projectId, capturedAt), capturedAt });
    expect((await listed(backend, lee, projectId))!.thumbnail).toEqual({ url: thumbnailUrl(projectId, capturedAt), capturedAt });
    // Its owners and organization members get its image through the capture route; the file ID never leaves the backend otherwise.
    expect(await backend.run((store) => authorizedThumbnail(store, dana, { projectId }))).toBe(first);
    expect(await backend.run((store) => authorizedThumbnail(store, lee, { projectId }))).toBe(first);
    expect(JSON.stringify(await listed(backend, dana, projectId))).not.toContain(first);
    // Riley may review the project, open to anyone, but never reads its thumbnail: not by its address, nor in a workspace.
    await expect(backend.run((store) => authorizedThumbnail(store, riley, { projectId }))).rejects.toMatchObject({ code: "forbidden" });
    await expect(backend.run((store) => authorizedThumbnail(store, null, { projectId }))).rejects.toThrow();
    expect(await listed(backend, riley, projectId)).toBeUndefined();

    setSystemTime(new Date(capturedAt + hour));
    await save(backend, dana, projectId, await backend.saveFile("image/png", pngFile()));
    expect((await listed(backend, dana, projectId))!.thumbnail?.capturedAt).toBe(capturedAt + hour);
  });

  test(`${name}: one thumbnail an hour per project; a new one replaces the old and deletes its file`, async () => {
    const backend = fresh();
    setSystemTime(new Date("2026-11-29T12:00:00Z"));
    const projectId = await project(backend);
    const first = await backend.saveFile("image/jpeg", jpegFile());
    await save(backend, dana, projectId, first);

    setSystemTime(new Date(Date.now() + hour - 1));
    const early = await backend.saveFile("image/jpeg", jpegFile());
    await expect(save(backend, lee, projectId, early)).rejects.toMatchObject({ code: "limit" });
    expect(await backend.run((store) => authorizedThumbnail(store, dana, { projectId }))).toBe(first);
    expect(await backend.readFile(first)).not.toBeNull();

    setSystemTime(new Date(Date.now() + 1));
    await save(backend, lee, projectId, early);
    expect(await backend.run((store) => authorizedThumbnail(store, dana, { projectId }))).toBe(early);
    expect(await backend.readFile(first)).toBeNull();
    expect(await backend.readFile(early)).not.toBeNull();
  });

  test(`${name}: a thumbnail's bytes are a PNG or JPEG of at most 1280 by 4096 pixels, served as what it is`, async () => {
    const backend = fresh();
    setSystemTime(new Date("2026-11-29T12:00:00Z"));
    const projectId = await project(backend);
    const refused = async (type: string, content: Uint8Array<ArrayBuffer>, message: string) =>
      await expect(save(backend, dana, projectId, await backend.saveFile(type, content))).rejects.toThrow(message);
    // Whatever its upload declared, bytes that aren't a PNG or JPEG with a size never replace a thumbnail.
    await refused("image/jpeg", new TextEncoder().encode("plain text, not a picture"), "must be a PNG or JPEG image");
    await refused("image/png", new TextEncoder().encode("GIF89a\x01\x00\x01\x00"), "must be a PNG or JPEG image");
    await refused("image/jpeg", jpegFile(0, 800), "must be a PNG or JPEG image");
    await refused("image/jpeg", jpegFile().slice(0, 25), "must be a PNG or JPEG image");
    await refused("image/jpeg", jpegFile(THUMBNAIL_RULES.maxWidth + 1, 800), "limited to 1280 by 4096 pixels");
    await refused("image/png", pngFile(1280, THUMBNAIL_RULES.maxHeight + 1), "limited to 1280 by 4096 pixels");
    if (backend.recordsContentType !== false) {
      // Served as the type its upload declared, which must be what it is.
      await refused("image/jpeg", pngFile(), "must be a PNG or JPEG image");
      for (const type of ["image/svg+xml", "image/gif", "image/webp", "text/html"]) await refused(type, jpegFile(), "must be a PNG or JPEG image");
    }
    expect((await listed(backend, dana, projectId))!.thumbnail).toBeNull();

    // A real one of the largest size is kept, and a bad one later leaves it in place.
    const kept = await backend.saveFile("image/png", pngFile(THUMBNAIL_RULES.maxWidth, THUMBNAIL_RULES.maxHeight));
    await save(backend, dana, projectId, kept);
    setSystemTime(new Date(Date.now() + hour));
    await refused("image/jpeg", new TextEncoder().encode("plain text, not a picture"), "must be a PNG or JPEG image");
    expect(await backend.run((store) => authorizedThumbnail(store, dana, { projectId }))).toBe(kept);
    expect(await backend.readFile(kept)).not.toBeNull();
  });

  test(`${name}: a thumbnail is a fresh PNG or JPEG of at most 500 KB that nothing else uses`, async () => {
    const backend = fresh();
    setSystemTime(new Date("2026-11-29T12:00:00Z"));
    const projectId = await project(backend);
    const other = await backend.run((store) => ops.createProject(store, dana, { name: "Other" }));
    await expect(save(backend, dana, projectId, await backend.saveFile("image/jpeg", jpegFile(1280, 800, THUMBNAIL_RULES.maxBytes + 1)))).rejects.toThrow("limited to 500 KB");
    await expect(save(backend, dana, projectId, "not-a-file")).rejects.toThrow("not found");

    // A thread's image never becomes a thumbnail, and a thumbnail never becomes a thread's image or another project's thumbnail.
    const captured = await backend.saveFile("image/png", pngFile());
    await backend.run((store) => ops.createThread(store, dana, { projectId, anchor, body: "Look", tags: [], capture: { status: "captured", fileId: captured } }));
    await expect(save(backend, dana, projectId, captured)).rejects.toThrow("already belongs to a thread");
    const thumbnail = await backend.saveFile("image/jpeg", jpegFile(1280, 800, THUMBNAIL_RULES.maxBytes));
    await save(backend, dana, projectId, thumbnail);
    await expect(save(backend, dana, other, thumbnail)).rejects.toThrow("already a project's thumbnail");
    await expect(
      backend.run((store) => ops.createThread(store, dana, { projectId, anchor, body: "Again", tags: [], capture: { status: "captured", fileId: thumbnail } })),
    ).rejects.toThrow("already a project's thumbnail");

    // An upload left for longer than uploads stay attachable must be uploaded again.
    const stale = await backend.saveFile("image/jpeg", jpegFile());
    setSystemTime(new Date(Date.now() + ops.UPLOAD_MINUTES * 60_000 + 1));
    await expect(save(backend, dana, other, stale)).rejects.toThrow("Upload the image again");
  });
}

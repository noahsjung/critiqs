import { afterEach, expect, setSystemTime, test } from "bun:test";
import { THUMBNAIL_RULES } from "@critiqs/core";
import * as ops from "../src/operations.ts";
import type { Identity } from "../src/store.ts";
import { authorizedThumbnail, resetProjectThumbnail, setProjectThumbnail } from "../src/thumbnails.ts";
import { listWorkspace, thumbnailVersion } from "../src/workspace.ts";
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

  const thumbnailUrl = (projectId: string, version: string) => `https://backend.example/capture?thumbnail=${projectId}&v=${version}`;
  const save = (backend: ContractBackend, who: Identity, projectId: string, fileId: string) =>
    backend.run((store) => setProjectThumbnail(store, who, { projectId, fileId }));
  const choose = (backend: ContractBackend, who: Identity, projectId: string, fileId: string) =>
    backend.run((store) => setProjectThumbnail(store, who, { projectId, fileId, source: "custom" }));
  const reset = (backend: ContractBackend, who: Identity, projectId: string) => backend.run((store) => resetProjectThumbnail(store, who, { projectId }));
  const current = (backend: ContractBackend, projectId: string) => backend.run((store) => authorizedThumbnail(store, dana, { projectId }));
  // Limits count from the times a backend recorded, which on Convex can be a millisecond after the clock was set: a
  // transaction never runs before the last commit, so only the first one after the clock moves runs at its time.
  const savedAt = async (backend: ContractBackend, projectId: string) => (await listed(backend, dana, projectId))!.thumbnail!.capturedAt;
  const uploadedAt = async (backend: ContractBackend, fileId: string) =>
    Math.floor((await backend.run(async (store) => await store.files.info(store.normalizeId("files", fileId)!)))!.createdAt);
  const listed = async (backend: ContractBackend, who: Identity, projectId: string, withThumbnails = true) =>
    (await backend.run((store) => listWorkspace(store, who, withThumbnails ? { thumbnailUrl } : {}))).projects.find((project) => project._id === projectId);
  async function project(backend: ContractBackend) {
    const projectId = await backend.run((store) => ops.createProject(store, dana, { name: "Acme", reviewAccess: "anyone" }));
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
    // Saved a minute after its upload: a thumbnail's time is when it was saved.
    setSystemTime(new Date(Date.now() + 60_000));
    await save(backend, lee, projectId, first);
    const capturedAt = Date.now();
    const url = thumbnailUrl(projectId, await thumbnailVersion(first));
    expect((await listed(backend, dana, projectId))!.thumbnail).toEqual({ url, capturedAt, source: "auto" });
    expect((await listed(backend, lee, projectId))!.thumbnail).toEqual({ url, capturedAt, source: "auto" });
    expect(url).not.toContain(first);
    // Its owners and organization members get its image through the capture route; the file ID never leaves the backend otherwise.
    expect(await backend.run((store) => authorizedThumbnail(store, dana, { projectId }))).toBe(first);
    expect(await backend.run((store) => authorizedThumbnail(store, lee, { projectId }))).toBe(first);
    expect(JSON.stringify(await listed(backend, dana, projectId))).not.toContain(first);
    // Riley may review the project, open to anyone, but never reads its thumbnail: not by its address, nor in a workspace.
    await expect(backend.run((store) => authorizedThumbnail(store, riley, { projectId }))).rejects.toMatchObject({ code: "forbidden" });
    await expect(backend.run((store) => authorizedThumbnail(store, null, { projectId }))).rejects.toThrow();
    expect(await listed(backend, riley, projectId)).toBeUndefined();

    setSystemTime(new Date(capturedAt + hour - 60_000));
    const next = await backend.saveFile("image/png", pngFile());
    setSystemTime(new Date(capturedAt + hour));
    await save(backend, dana, projectId, next);
    expect((await listed(backend, dana, projectId))!.thumbnail?.capturedAt).toBe(capturedAt + hour);
  });

  test(`${name}: one thumbnail an hour per project; a new one replaces the old and deletes its file`, async () => {
    const backend = fresh();
    setSystemTime(new Date("2026-11-29T12:00:00Z"));
    const projectId = await project(backend);
    const first = await backend.saveFile("image/jpeg", jpegFile());
    await save(backend, dana, projectId, first);
    const firstAt = await savedAt(backend, projectId);

    setSystemTime(new Date(firstAt + hour - 60_000));
    const early = await backend.saveFile("image/jpeg", jpegFile());
    setSystemTime(new Date(firstAt + hour - 1));
    await expect(save(backend, lee, projectId, early)).rejects.toMatchObject({ code: "limit" });
    expect(await backend.run((store) => authorizedThumbnail(store, dana, { projectId }))).toBe(first);
    expect(await backend.readFile(first)).not.toBeNull();

    setSystemTime(new Date(firstAt + hour));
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
    // Served as the type its upload declared, which must be what it is.
    await refused("image/jpeg", pngFile(), "must be a PNG or JPEG image");
    for (const type of ["image/svg+xml", "image/gif", "image/webp", "text/html"]) await refused(type, jpegFile(), "must be a PNG or JPEG image");
    expect((await listed(backend, dana, projectId))!.thumbnail).toBeNull();

    // A real one of the largest size is kept, and a bad one later leaves it in place.
    const kept = await backend.saveFile("image/png", pngFile(THUMBNAIL_RULES.maxWidth, THUMBNAIL_RULES.maxHeight));
    await save(backend, dana, projectId, kept);
    setSystemTime(new Date((await savedAt(backend, projectId)) + hour));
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
    setSystemTime(new Date((await uploadedAt(backend, stale)) + ops.UPLOAD_MINUTES * 60_000 + 1));
    await expect(save(backend, dana, other, stale)).rejects.toThrow("Upload the image again");
  });

  test(`${name}: owners choose a custom thumbnail, which replaces the automatic one at once and stops automatic ones until they reset it`, async () => {
    const backend = fresh();
    setSystemTime(new Date("2026-11-29T12:00:00Z"));
    const projectId = await project(backend);
    const auto = await backend.saveFile("image/jpeg", jpegFile());
    await save(backend, lee, projectId, auto);

    // Organization members take automatic ones but don't choose; reviewers of a project open to anyone do neither.
    await backend.run((store) => ops.createThread(store, riley, { projectId, anchor, body: "Hi", tags: [], capture: { status: "failed", failureReason: "Blocked" } }));
    await expect(choose(backend, lee, projectId, await backend.saveFile("image/png", pngFile()))).rejects.toMatchObject({ code: "forbidden" });
    await expect(choose(backend, riley, projectId, await backend.saveFile("image/png", pngFile()))).rejects.toMatchObject({ code: "forbidden" });
    await expect(reset(backend, lee, projectId)).rejects.toMatchObject({ code: "forbidden" });
    await expect(reset(backend, riley, projectId)).rejects.toMatchObject({ code: "forbidden" });
    expect(await current(backend, projectId)).toBe(auto);

    // Within the hour automatic ones wait: a custom one doesn't, and deletes the automatic one's file.
    const custom = await backend.saveFile("image/png", pngFile());
    setSystemTime(new Date(Date.now() + 60_000));
    await choose(backend, dana, projectId, custom);
    expect(await current(backend, projectId)).toBe(custom);
    expect(await backend.readFile(auto)).toBeNull();
    expect((await listed(backend, lee, projectId))!.thumbnail).toEqual({ url: thumbnailUrl(projectId, await thumbnailVersion(custom)), capturedAt: Date.now(), source: "custom" });

    // However old it gets, no automatic capture replaces it, from a member or an owner.
    setSystemTime(new Date(Date.now() + 30 * THUMBNAIL_RULES.staleMs));
    const capture = await backend.saveFile("image/jpeg", jpegFile());
    await expect(save(backend, lee, projectId, capture)).rejects.toThrow("owners chose its thumbnail");
    await expect(save(backend, dana, projectId, capture)).rejects.toThrow("owners chose its thumbnail");
    expect(await current(backend, projectId)).toBe(custom);
    expect(await backend.readFile(custom)).not.toBeNull();

    // Resetting deletes the custom one; an automatic one is taken again at once.
    await reset(backend, dana, projectId);
    expect((await listed(backend, dana, projectId))!.thumbnail).toBeNull();
    expect(await backend.readFile(custom)).toBeNull();
    await save(backend, lee, projectId, capture);
    expect((await listed(backend, dana, projectId))!.thumbnail?.source).toBe("auto");
    // Resetting an automatic thumbnail, or none, changes nothing.
    await reset(backend, dana, projectId);
    expect(await current(backend, projectId)).toBe(capture);
    expect(await backend.readFile(capture)).not.toBeNull();

    // Custom ones chosen one after another in the same millisecond each get a new address, so an open Projects page loads the last.
    const first = await backend.saveFile("image/png", pngFile());
    await choose(backend, dana, projectId, first);
    const before = (await listed(backend, lee, projectId))!.thumbnail!;
    const replacement = await backend.saveFile("image/png", pngFile());
    await choose(backend, dana, projectId, replacement);
    const after = (await listed(backend, lee, projectId))!.thumbnail!;
    expect(after).toEqual({ url: thumbnailUrl(projectId, await thumbnailVersion(replacement)), capturedAt: before.capturedAt, source: "custom" });
    expect(after.url).not.toBe(before.url);
  });

  test(`${name}: a custom thumbnail passes the same image checks: no SVG, GIF, WebP or HTML, nothing over 1280 by 4096 pixels or 500 KB`, async () => {
    const backend = fresh();
    setSystemTime(new Date("2026-11-29T12:00:00Z"));
    const projectId = await project(backend);
    const refused = async (type: string, content: Uint8Array<ArrayBuffer>, message: string) =>
      await expect(choose(backend, dana, projectId, await backend.saveFile(type, content))).rejects.toThrow(message);
    const text = (value: string) => new TextEncoder().encode(value);
    await refused("image/svg+xml", text("<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>"), "must be a PNG or JPEG image");
    await refused("image/png", text("<svg xmlns='http://www.w3.org/2000/svg'/>"), "must be a PNG or JPEG image");
    await refused("image/jpeg", text("<html><script>alert(1)</script></html>"), "must be a PNG or JPEG image");
    await refused("image/png", text("GIF89a\x01\x00\x01\x00"), "must be a PNG or JPEG image");
    await refused("image/webp", text("RIFF\x24\x00\x00\x00WEBPVP8 "), "must be a PNG or JPEG image");
    await refused("image/jpeg", jpegFile(THUMBNAIL_RULES.maxWidth + 1, 800), "limited to 1280 by 4096 pixels");
    await refused("image/png", pngFile(1280, THUMBNAIL_RULES.maxHeight + 1), "limited to 1280 by 4096 pixels");
    await refused("image/jpeg", jpegFile(1280, 800, THUMBNAIL_RULES.maxBytes + 1), "limited to 500 KB");
    // Served as the type its upload declared, which must be what it is.
    for (const type of ["image/svg+xml", "image/gif", "image/webp", "text/html"]) await refused(type, jpegFile(), "must be a PNG or JPEG image");
    await expect(choose(backend, dana, projectId, "not-a-file")).rejects.toThrow("not found");
    const captured = await backend.saveFile("image/png", pngFile());
    await backend.run((store) => ops.createThread(store, dana, { projectId, anchor, body: "Look", tags: [], capture: { status: "captured", fileId: captured } }));
    await expect(choose(backend, dana, projectId, captured)).rejects.toThrow("already belongs to a thread");
    const stale = await backend.saveFile("image/jpeg", jpegFile());
    setSystemTime(new Date((await uploadedAt(backend, stale)) + ops.UPLOAD_MINUTES * 60_000 + 1));
    await expect(choose(backend, dana, projectId, stale)).rejects.toThrow("Upload the image again");
    expect((await listed(backend, dana, projectId))!.thumbnail).toBeNull();
  });

  test(`${name}: owners choose at most ${THUMBNAIL_RULES.customPerWindow} custom thumbnails per project an hour; refused images don't count`, async () => {
    const backend = fresh();
    setSystemTime(new Date("2026-11-29T12:00:00Z"));
    const projectId = await project(backend);
    await expect(choose(backend, dana, projectId, await backend.saveFile("image/jpeg", new TextEncoder().encode("not a picture")))).rejects.toThrow("must be a PNG or JPEG image");
    for (let index = 0; index < THUMBNAIL_RULES.customPerWindow; index += 1) await choose(backend, dana, projectId, await backend.saveFile("image/jpeg", jpegFile()));
    const kept = await current(backend, projectId);
    const late = await backend.saveFile("image/jpeg", jpegFile());
    await expect(choose(backend, dana, projectId, late)).rejects.toMatchObject({ code: "limit" });
    expect(await current(backend, projectId)).toBe(kept);
    setSystemTime(new Date(Date.now() + THUMBNAIL_RULES.customWindowMs));
    await choose(backend, dana, projectId, await backend.saveFile("image/jpeg", jpegFile()));
    expect(await current(backend, projectId)).not.toBe(kept);
    expect(await backend.readFile(kept!)).toBeNull();
  });
}

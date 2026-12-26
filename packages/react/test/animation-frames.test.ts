import { expect, test } from "bun:test";

test("animation frames come at a browser's pace, so a per-frame loop leaves the machine free", async () => {
  let frames = 0;
  let id = requestAnimationFrame(function next() {
    frames++;
    id = requestAnimationFrame(next);
  });
  await Bun.sleep(200);
  cancelAnimationFrame(id);
  const drawn = frames;
  expect(drawn).toBeGreaterThan(0);
  expect(drawn).toBeLessThanOrEqual(13);

  await Bun.sleep(50);
  expect(frames).toBe(drawn);
});

test("cancelling a frame still stops it when a test replaces clearTimeout", async () => {
  const realClearTimeout = globalThis.clearTimeout;
  let fired = 0;
  try {
    globalThis.clearTimeout = (() => {}) as typeof clearTimeout;
    const id = requestAnimationFrame(() => {
      fired++;
    });
    cancelAnimationFrame(id);
  } finally {
    globalThis.clearTimeout = realClearTimeout;
  }
  await Bun.sleep(60);
  expect(fired).toBe(0);
});

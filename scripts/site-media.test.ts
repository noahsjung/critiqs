// The landing page's clips show a poster until they play, and browsers fetch all of them on a first visit.
// They are WebP because the same frames as JPEG are about twice the size.
import { expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const SITE = join(import.meta.dir, "../site");
const html = await Bun.file(join(SITE, "index.html")).text();

/** The pixel size in a lossy WebP file's header, or null for any other format. */
function webpSize(bytes: Uint8Array): { width: number; height: number } | null {
  const text = (from: number) => String.fromCharCode(...bytes.subarray(from, from + 4));
  if (text(0) !== "RIFF" || text(8) !== "WEBP" || text(12) !== "VP8 ") return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
}

test("every clip's poster is a small WebP with the size its video tag reserves", async () => {
  const videos = html.match(/<video\b[^>]*>/g) ?? [];
  expect(videos).toHaveLength(4);
  let total = 0;
  for (const tag of videos) {
    const attribute = (name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1] ?? "";
    const bytes = await Bun.file(join(SITE, attribute("poster"))).bytes();
    expect(webpSize(bytes)).toEqual({ width: Number(attribute("width")), height: Number(attribute("height")) });
    total += bytes.byteLength;
  }
  // 314 KB today; the JPEGs were 648 KB.
  expect(total).toBeLessThan(400_000);
});

test("every media file the landing page names exists, and no unused one is deployed", () => {
  const named = new Set([...html.matchAll(/"\/media\/([^"]+)"/g)].map((match) => match[1]!));
  expect([...named].filter((name) => !existsSync(join(SITE, "media", name)))).toEqual([]);
  expect(readdirSync(join(SITE, "media")).filter((name) => !named.has(name))).toEqual([]);
});

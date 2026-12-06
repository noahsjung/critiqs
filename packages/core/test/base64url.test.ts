import { describe, expect, test } from "bun:test";
import { decodeBase64Url, decodeBase64UrlText, encodeBase64Url } from "../src/base64url.ts";

describe("base64url", () => {
  test("round-trips empty, short, URL-unsafe (+ and /), and UTF-8 payloads", () => {
    const samples = [
      new Uint8Array([]),
      new Uint8Array([0]),
      new Uint8Array([0xfb, 0xff, 0xfe]),
      new TextEncoder().encode("Café — naïve façade 🚀"),
    ];
    for (const bytes of samples) {
      const encoded = encodeBase64Url(bytes);
      expect(encoded).not.toMatch(/[+/=]/);
      expect(decodeBase64Url(encoded)).toEqual(bytes);
    }
    expect(decodeBase64UrlText(encodeBase64Url(new TextEncoder().encode("Café 🚀")))).toBe("Café 🚀");
  });

  test("handles large buffers without overflowing the call stack", () => {
    const large = new Uint8Array(200_000);
    for (let i = 0; i < large.length; i++) large[i] = i & 0xff;
    const encoded = encodeBase64Url(large);
    expect(encoded.length).toBeGreaterThan(260_000);
    expect(decodeBase64Url(encoded)).toEqual(large);
  });

  test("rejects malformed characters, bad lengths, and invalid UTF-8", () => {
    expect(decodeBase64Url("abc+def")).toBeNull();
    expect(decodeBase64Url("abc/def")).toBeNull();
    expect(decodeBase64Url("a")).toBeNull();
    expect(decodeBase64Url("abc=def")).toBeNull();
    expect(decodeBase64Url("YQ=")).toBeNull();
    expect(decodeBase64Url("YQ==")).toEqual(new Uint8Array([97]));
    expect(decodeBase64UrlText(encodeBase64Url(new Uint8Array([0xff, 0xfe])))).toBeNull();
  });
});

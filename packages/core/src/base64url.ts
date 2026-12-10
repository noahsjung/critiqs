// Base64url (RFC 4648 §5, unpadded) encoding and decoding for every runtime
// Critiqs runs in: browsers, Convex, Bun, and Node.

/** Encodes bytes as unpadded base64url without spread-argument stack limits. */
export function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Decodes a base64url string (unpadded, or validly padded to a multiple of 4)
 * into bytes, or null when the input carries invalid characters or padding.
 */
export function decodeBase64Url(value: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*={0,2}$/.test(value)) return null;
  if (value.includes("=") && value.length % 4 !== 0) return null;
  const unpadded = value.replace(/=+$/, "");
  if (unpadded.length % 4 === 1) return null;
  const padded = unpadded.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(unpadded.length / 4) * 4, "=");
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

/** Decodes a base64url string as strict UTF-8 text, or null when invalid. */
export function decodeBase64UrlText(value: string): string | null {
  const bytes = decodeBase64Url(value);
  if (bytes === null) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

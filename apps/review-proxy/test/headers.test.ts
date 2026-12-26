import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { DEFAULT_LIMITS, parseProxyConfig, proxyPolicy } from "../src/config.ts";
import { createEgress } from "../src/egress.ts";
import { contentType, contentTypeHeader, inboundHeaders, outboundHeaders, requestHeaderBytes, type RequestClass } from "../src/headers.ts";
import { cachedReputation, fixtureReputation } from "../src/reputation.ts";
import { close, listen, PUBLIC_A, recordingServer, testWeb, text, v4 } from "./fixtures.ts";

// AT-7: no header the browser sends reaches upstream, and the upstream
// headers that could harm a lease host never reach the browser.

const config = parseProxyConfig({
  CRITIQS_PROXY_DOMAIN: "http://review.localhost:5120",
  CRITIQS_WEB_ORIGINS: "http://web.localhost:5110",
  CRITIQS_PROXY_BACKEND: "http://convex.localhost:5111",
  CRITIQS_PROXY_SECRET: "a-test-secret-that-is-long-enough-to-pass",
});

const upstream = recordingServer((_request, response) => {
  response.writeHead(200, [
    ["Content-Type", "text/html; charset=utf-8"],
    ["Set-Cookie", "session=1; Domain=review.localhost; Path=/"],
    ["Set-Cookie", "other=2"],
    ["Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload"],
    ["Clear-Site-Data", '"*"'],
    ["Alt-Svc", 'h3=":443"'],
    ["Cache-Control", "public, max-age=60"],
  ]);
  response.end("<html>ok</html>");
});
let port = 0;
beforeAll(async () => {
  port = await listen(upstream.server);
});
afterAll(() => close(upstream.server));

describe("AT-7: outbound headers are built from scratch", () => {
  test("the upstream request carries only the proxy's own headers", async () => {
    const web = testWeb({ "proto.example.com": [v4(PUBLIC_A)] }, { [PUBLIC_A]: port });
    const egress = createEgress({ web, policy: proxyPolicy(config), reputation: cachedReputation(fixtureReputation()), userAgent: config.userAgent, limits: DEFAULT_LIMITS });
    // There is no way to hand the egress a browser's headers; the request it builds is checked on the wire.
    const outcome = await egress.fetch({ url: new URL("http://proto.example.com/page"), method: "GET", class: "document", origin: "http://proto.example.com", signal: AbortSignal.timeout(5_000) });
    expect(outcome.kind).toBe("response");
    if (outcome.kind === "response") await text(outcome.body);
    const seen = upstream.requests.at(-1)!;
    expect(Object.keys(seen.headers).sort()).toEqual(["accept", "accept-encoding", "connection", "host", "user-agent"]);
    expect(seen.headers["user-agent"]).toBe("Critiqs-Review/1 (+http://web.localhost:5110/allow-critiqs)");
    expect(seen.headers.connection).toBe("close");
    expect(seen.headers.host).toBe(`proto.example.com:${port}`);
    for (const name of ["cookie", "authorization", "x-forwarded-for", "x-real-ip", "forwarded", "via", "origin", "referer", "sec-fetch-site", "x-custom"]) expect(seen.headers[name]).toBeUndefined();
  });

  test("each class asks for what it needs; only rewritten classes accept deflate", () => {
    const classes: RequestClass[] = ["document", "style", "script", "image", "font", "media", "data"];
    for (const requestClass of classes) {
      const headers = outboundHeaders(requestClass, "Critiqs-Asset/1");
      expect(Object.keys(headers)).toEqual(["User-Agent", "Accept", "Accept-Encoding"]);
      expect(headers["User-Agent"]).toBe("Critiqs-Asset/1");
      expect(headers["Accept-Encoding"]).toBe(requestClass === "document" || requestClass === "style" ? "gzip, br, deflate" : "gzip, br");
    }
  });
});

describe("AT-7: inbound headers are an allow list", () => {
  const dangerous = {
    "set-cookie": "session=1; Domain=review.localhost",
    "clear-site-data": '"*"',
    "strict-transport-security": "max-age=63072000; includeSubDomains",
    "alt-svc": 'h3=":443"',
    "report-to": '{"group":"x"}',
    "reporting-endpoints": 'x="https://evil.example/r"',
    nel: '{"report_to":"x"}',
    link: "</evil.js>; rel=preload",
    "content-location": "https://evil.example/",
    "access-control-allow-origin": "*",
    "access-control-allow-credentials": "true",
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-embedder-policy": "require-corp",
    "cross-origin-resource-policy": "same-origin",
    "service-worker-allowed": "/",
    "set-login": "logged-in",
    "content-security-policy": "frame-ancestors *",
    "content-security-policy-report-only": "default-src 'none'",
    "x-frame-options": "DENY",
    location: "https://evil.example/",
    refresh: "0; url=https://evil.example/",
    "content-disposition": "attachment; filename=evil.exe",
    "content-length": "999",
    "content-encoding": "gzip",
    "transfer-encoding": "chunked",
    "x-powered-by": "Express",
  };

  test("every dangerous header is dropped; content type and caching stay", () => {
    const headers = inboundHeaders({ ...dangerous, "content-type": "text/html; charset=utf-8", etag: '"abc"', "last-modified": "Wed, 21 Oct 2026 07:28:00 GMT" });
    expect([...headers.keys()].sort()).toEqual(["cache-control", "content-type", "etag", "last-modified"]);
    for (const name of Object.keys(dangerous)) expect(headers.get(name)).toBeNull();
  });

  test("caching is always private", () => {
    expect(inboundHeaders({ "cache-control": "public, max-age=60, s-maxage=600" }).get("cache-control")).toBe("private, max-age=60");
    expect(inboundHeaders({}).get("cache-control")).toBe("private, no-cache");
    expect(inboundHeaders({ "cache-control": "no-store" }).get("cache-control")).toBe("private, no-store");
  });

  test("the upstream's Set-Cookie, HSTS, Clear-Site-Data and Alt-Svc from a real response never pass", async () => {
    const web = testWeb({ "proto.example.com": [v4(PUBLIC_A)] }, { [PUBLIC_A]: port });
    const egress = createEgress({ web, policy: proxyPolicy(config), reputation: cachedReputation(fixtureReputation()), userAgent: config.userAgent, limits: DEFAULT_LIMITS });
    const outcome = await egress.fetch({ url: new URL("http://proto.example.com/"), method: "GET", class: "document", origin: "http://proto.example.com", signal: AbortSignal.timeout(5_000) });
    if (outcome.kind !== "response") throw new Error("expected a response");
    await text(outcome.body);
    expect(outcome.headers["set-cookie"]).toContain("session=1");
    const passed = inboundHeaders(outcome.headers);
    for (const name of ["set-cookie", "strict-transport-security", "clear-site-data", "alt-svc"]) expect(passed.get(name)).toBeNull();
    expect(passed.get("content-type")).toBe("text/html; charset=utf-8");
  });

  test("a header value with a line break is dropped", () => {
    expect(inboundHeaders({ "content-type": "text/html\r\nSet-Cookie: x=1" }).get("content-type")).toBeNull();
  });
});

test("request header size leaves Cookie out", () => {
  const headers = new Headers({ "user-agent": "x".repeat(100), cookie: "c=".concat("y".repeat(32 * 1024)) });
  expect(requestHeaderBytes(headers)).toBeLessThan(200);
});

describe("a multipart type keeps its boundary, and nothing else does", () => {
  test("multipart boundaries are kept, quoted, when they are valid", () => {
    expect(contentTypeHeader(contentType('multipart/x-mixed-replace; boundary="frame 1"; foo=bar')!)).toBe('multipart/x-mixed-replace; boundary="frame 1"');
    expect(contentTypeHeader(contentType("multipart/byteranges; boundary=THIS_STRING_SEPARATES")!)).toBe('multipart/byteranges; boundary="THIS_STRING_SEPARATES"');
  });
  test("a boundary that isn't one, or on a type that isn't multipart, is dropped", () => {
    expect(contentTypeHeader(contentType('multipart/mixed; boundary="a\\"b"')!)).toBe("multipart/mixed");
    expect(contentTypeHeader(contentType(`multipart/mixed; boundary=${"x".repeat(71)}`)!)).toBe("multipart/mixed");
    expect(contentTypeHeader(contentType("text/html; boundary=x")!)).toBe("text/html");
  });
});

describe("of a list of types, the last valid one wins", () => {
  test("as a browser reads it", () => {
    expect(contentType("text/html, image/png")?.essence).toBe("image/png");
    expect(contentType("image/png, text/html")?.essence).toBe("text/html");
    expect(contentType("image/png, text/html, nonsense, */*")?.essence).toBe("text/html");
    expect(contentType("text/html; charset=latin1, text/html")).toEqual({ essence: "text/html", charset: "latin1" });
    expect(contentType("text/html; charset=latin1, text/plain")).toEqual({ essence: "text/plain", charset: null });
  });
});

describe("quoted parameters and safe charset serialization", () => {
  test("semicolons and escaped quotes inside quoted parameter values do not split parameters", () => {
    expect(contentType('text/plain; foo="a; charset=utf-8"')).toEqual({ essence: "text/plain", charset: null });
    expect(contentType('text/plain; foo="a\\"b; charset=latin1"; charset="UTF-8"')).toEqual({ essence: "text/plain", charset: "utf-8" });
    expect(contentType('multipart/mixed; foo="a; boundary=fake"; boundary="real-1"')).toEqual({
      essence: "multipart/mixed",
      charset: null,
      boundary: "real-1",
    });
    expect(contentType('text/plain; charset="utf-8" trailing; foo=bar')).toEqual({ essence: "text/plain", charset: "utf-8" });
  });

  test("invalid charsets with commas, semicolons, or control characters are dropped instead of smuggled or throwing in Headers.set", () => {
    const smuggled = contentType('image/png; charset="utf-8, text/html"')!;
    expect(smuggled).toEqual({ essence: "image/png", charset: null });
    expect(contentTypeHeader(smuggled)).toBe("image/png");
    expect(contentType(contentTypeHeader(smuggled))?.essence).toBe("image/png");

    // First valid quoted-string charset wins per MIME Sniffing even when rejected by the charset allowlist.
    expect(contentType('text/plain; charset="utf-8, text/html"; charset=latin1')).toEqual({ essence: "text/plain", charset: null });

    for (const raw of [
      'text/plain; charset="utf-8\x00"',
      'text/plain; charset="utf-8\r\nX-Injected: 1"',
      'text/plain; charset="utf-8\x7f"',
      'text/plain; charset="utf-8\u0100"',
      'text/plain; charset="utf-8;foo=bar"',
    ]) {
      const parsed = contentType(raw)!;
      expect(parsed).toEqual({ essence: "text/plain", charset: null });
      const emitted = contentTypeHeader(parsed);
      expect(emitted).toBe("text/plain");
      expect(() => new Headers().set("content-type", emitted)).not.toThrow();
    }

    // Direct callers passing an unsafe charset or boundary to contentTypeHeader are sanitized too.
    expect(contentTypeHeader({ essence: "image/png", charset: "utf-8, text/html" })).toBe("image/png");
    expect(contentTypeHeader({ essence: "text/plain", charset: "utf-8\r\nX-Bad: 1" })).toBe("text/plain");
    expect(contentTypeHeader({ essence: "text/plain", charset: "utf-8", boundary: "not-multipart" })).toBe("text/plain; charset=utf-8");
  });

  test("valid charset labels including colon-containing IANA labels round-trip safely", () => {
    const parsed = contentType('text/plain; charset="ISO_8859-1:1987"')!;
    expect(parsed).toEqual({ essence: "text/plain", charset: "iso_8859-1:1987" });
    const emitted = contentTypeHeader(parsed);
    expect(emitted).toBe('text/plain; charset="iso_8859-1:1987"');
    expect(() => new Headers().set("content-type", emitted)).not.toThrow();
    expect(contentType(emitted)).toEqual(parsed);
  });

  test("leading and trailing ASCII spaces and tabs in charset values are trimmed before allowlist validation", () => {
    const cases: readonly [string, string, string][] = [
      ["text/javascript; charset= iso-8859-1", "iso-8859-1", "text/javascript; charset=iso-8859-1"],
      ['text/javascript; charset=" shift_jis"', "shift_jis", "text/javascript; charset=shift_jis"],
      ['text/javascript; charset="shift_jis "', "shift_jis", "text/javascript; charset=shift_jis"],
      ["text/javascript; charset=iso-8859-1   ", "iso-8859-1", "text/javascript; charset=iso-8859-1"],
      ["text/javascript; charset=\tiso-8859-1\t", "iso-8859-1", "text/javascript; charset=iso-8859-1"],
      ['text/javascript; charset=" \t shift_jis \t "', "shift_jis", "text/javascript; charset=shift_jis"],
      ['text/javascript; charset=" ISO_8859-1:1987 "', "iso_8859-1:1987", 'text/javascript; charset="iso_8859-1:1987"'],
    ];

    for (const [raw, expectedCharset, expectedHeader] of cases) {
      const parsed = contentType(raw)!;
      expect(parsed).toEqual({ essence: "text/javascript", charset: expectedCharset });
      const emitted = contentTypeHeader(parsed);
      expect(emitted).toBe(expectedHeader);
      expect(() => new Headers().set("content-type", emitted)).not.toThrow();
      expect(contentType(emitted)).toEqual(parsed);
    }

    expect(contentTypeHeader({ essence: "text/javascript", charset: " iso-8859-1 " })).toBe("text/javascript; charset=iso-8859-1");
    expect(contentTypeHeader({ essence: "text/javascript", charset: "\tShift_JIS\t" })).toBe("text/javascript; charset=shift_jis");
    expect(contentTypeHeader({ essence: "text/javascript", charset: " ISO_8859-1:1987 " })).toBe('text/javascript; charset="iso_8859-1:1987"');
  });

  test("whitespace-only charsets and charsets with internal whitespace, controls, or commas are dropped", () => {
    for (const raw of [
      "text/javascript; charset=   ",
      'text/javascript; charset="   "',
      'text/javascript; charset="\t \t"',
      'text/javascript; charset="   "; charset=utf-8',
      'text/javascript; charset="utf 8"',
      "text/javascript; charset=utf 8",
      'text/javascript; charset="utf\t8"',
      'text/javascript; charset=" \rutf-8"',
      'text/javascript; charset="utf-8\n "',
      'text/javascript; charset=" \x00utf-8"',
      "text/javascript; charset=\r\nutf-8",
    ]) {
      const parsed = contentType(raw)!;
      expect(parsed).toEqual({ essence: "text/javascript", charset: null });
      expect(contentTypeHeader(parsed)).toBe("text/javascript");
    }

    // Unquoted all-whitespace is empty after trailing HTTP whitespace removal, so a later charset still applies per MIME Sniffing.
    expect(contentType("text/javascript; charset=   ; charset=utf-8")).toEqual({ essence: "text/javascript", charset: "utf-8" });

    const smuggled = contentType('image/png; charset=" utf-8, text/html "')!;
    expect(smuggled).toEqual({ essence: "image/png", charset: null });
    expect(contentTypeHeader(smuggled)).toBe("image/png");

    for (const badCharset of ["   ", "\t \t", "utf 8", "utf\t8", "\r\nutf-8", "utf-8\n", "utf-8\x00", " utf-8, text/html "]) {
      expect(contentTypeHeader({ essence: "text/javascript", charset: badCharset })).toBe("text/javascript");
    }
  });

  test("long runs of internal whitespace in quoted or unquoted parameters trim in linear time", () => {
    const padded = `a${" ".repeat(60_000)}a`;
    const started = performance.now();
    expect(contentType(`image/png; charset=${padded}`)).toEqual({ essence: "image/png", charset: null });
    expect(contentType(`image/png; charset="${padded}"`)).toEqual({ essence: "image/png", charset: null });
    expect(contentType(`image/png; foo=${padded}; charset=utf-8`)).toEqual({ essence: "image/png", charset: "utf-8" });
    expect(contentTypeHeader({ essence: "image/png", charset: padded })).toBe("image/png");
    expect(performance.now() - started).toBeLessThan(200);
  });
});

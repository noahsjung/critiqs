import { expect, test } from "bun:test";
import { siteKeyOf, siteLabel } from "../src/sites.ts";

test("a public address's site is its exact origin", () => {
  expect(siteKeyOf("https://qa.acme.com/patients/12?tab=notes#top")).toBe("https://qa.acme.com");
  expect(siteKeyOf("https://QA.Acme.com:443/x")).toBe("https://qa.acme.com");
  expect(siteKeyOf("https://acme.com:8443/x")).toBe("https://acme.com:8443");
  // Another scheme or subdomain is another site.
  expect(siteKeyOf("http://acme.com/x")).toBe("http://acme.com");
  expect(siteKeyOf("https://admin.acme.com/x")).toBe("https://admin.acme.com");
});

test("every address on this computer or a private network is one site, whatever its port", () => {
  for (const address of [
    "http://localhost:3000/x",
    "http://localhost:5173/",
    "http://127.0.0.1:8080/",
    "http://192.168.1.4/",
    "http://[::1]:3000/",
    "https://devbox/",
    "https://app.localhost/",
    "https://mac.tail1234.ts.net/",
  ]) {
    expect(siteKeyOf(address)).toBe("local");
  }
});

test("an address that can't be read, or isn't a web page, has no site", () => {
  for (const address of ["", "not a url", "/relative/path", "about:blank", "file:///Users/dana/index.html", "blob:https://acme.com/1"]) {
    expect(siteKeyOf(address)).toBeNull();
  }
});

test("a site is named by its owners, else Local or its host", () => {
  expect(siteLabel("local")).toBe("Local");
  expect(siteLabel("https://qa.acme.com")).toBe("qa.acme.com");
  expect(siteLabel("https://acme.com:8443")).toBe("acme.com:8443");
  const names = new Map([
    ["https://acme.com", "Production"],
    ["local", "My laptop"],
  ]);
  expect(siteLabel("https://acme.com", names)).toBe("Production");
  expect(siteLabel("https://qa.acme.com", names)).toBe("qa.acme.com");
  // Local is always Local.
  expect(siteLabel("local", names)).toBe("Local");
});

test("every shared build is one site, since each share of the same app gets a new address", () => {
  expect(siteKeyOf("https://baaaaaaaaaaaaaaaaaaa2.build.invalid/pricing")).toBe("builds");
  expect(siteKeyOf("https://bzzzzzzzzzzzzzzzzzzz7.build.invalid/")).toBe("builds");
  expect(siteLabel("builds")).toBe("Shared builds");
  // Only a build's own address shape: a look-alike host is its own site.
  expect(siteKeyOf("https://evil.build.invalid.example.com/")).toBe("https://evil.build.invalid.example.com");
});

test("a host written with its final dot is the same site", () => {
  expect(siteKeyOf("https://app.acme.com./x")).toBe("https://app.acme.com");
  expect(siteKeyOf("https://app.acme.com.:8443/x")).toBe("https://app.acme.com:8443");
});

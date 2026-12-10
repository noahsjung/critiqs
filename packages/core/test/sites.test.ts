import { expect, test } from "bun:test";
import { canonicalOrigin } from "../src/host.ts";
import { isPublicSuffix } from "../src/public-suffix.ts";
import { isWebSite, originalSiteLink, type SiteKey, siteHost, siteKeyIn, siteKeyOf, siteLabel } from "../src/sites.ts";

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

test("by its address alone, a www. host is its own site: only the server's forms join it to the bare host", () => {
  expect(siteKeyOf("https://www.acme.com/pricing")).toBe("https://www.acme.com");
  expect(siteKeyOf("https://WWW.Acme.com./")).toBe("https://www.acme.com");
  expect(siteKeyOf("https://www.github.io/")).toBe("https://www.github.io");
});

test("a www. host and the bare host share a key only where the project's sites list them as one site's forms", () => {
  const sites = [
    { origin: "https://www.acme.com", forms: ["https://www.acme.com", "https://acme.com"] },
    { origin: "https://github.io", forms: ["https://github.io"] },
  ];
  expect(["https://acme.com/cart", "https://WWW.Acme.com./", "https://www.acme.com/x"].map((url) => siteKeyIn(url, sites))).toEqual([
    "https://www.acme.com",
    "https://www.acme.com",
    "https://www.acme.com",
  ]);
  // The server keeps www. before a public suffix apart, so an origin no site covers keys by itself.
  expect([siteKeyIn("https://www.github.io/", sites), siteKeyIn("https://github.io/", sites)]).toEqual(["https://www.github.io", "https://github.io"]);
  // No sites, as for someone outside the organization, or a backend from before forms: exact origins.
  expect([siteKeyIn("https://acme.com/", null), siteKeyIn("https://acme.com/", [{ origin: "https://www.acme.com" }])]).toEqual(["https://acme.com", "https://acme.com"]);
  expect([siteKeyIn("http://localhost:3000/", sites), siteKeyIn("not an address", sites)]).toEqual(["local", null]);
});

test("a host as its site knows it keeps www. before a public suffix", () => {
  expect(siteHost("WWW.Acme.COM.", isPublicSuffix)).toBe("acme.com");
  expect(siteHost("www.co.uk", isPublicSuffix)).toBe("www.co.uk");
  expect(siteHost("www.acme.github.io", isPublicSuffix)).toBe("acme.github.io");
});

test("only https sites are public web sites", () => {
  expect(["https://acme.com", "http://acme.com", "local", "builds", null].map((site) => isWebSite(site as SiteKey | null))).toEqual([true, false, false, false, false]);
});

test("an origin is compared in one form: case, a default port and a final dot are the same origin", () => {
  for (const address of ["https://WWW.Acme.com./billing?q=1#cart", "https://www.acme.com:443/", "https://www.acme.com"]) {
    expect(canonicalOrigin(new URL(address))).toBe("https://www.acme.com");
  }
  expect(canonicalOrigin(new URL("https://acme.com.:8443/x"))).toBe("https://acme.com:8443");
  expect(siteKeyOf("https://baaaaaaaaaaaaaaaaaaa2.build.invalid./pricing")).toBe("builds");
});

test("originalSiteLink builds a thread link only for real public http(s) addresses", () => {
  expect(originalSiteLink("https://qa.acme.com/pricing?plan=pro#cta", "thr_1")).toBe("https://qa.acme.com/pricing?plan=pro&critiqs=thr_1#cta");
  expect(originalSiteLink("http://staging.acme.com:8080/app", "thr_2")).toBe("http://staging.acme.com:8080/app?critiqs=thr_2");
  for (const blocked of [
    "http://localhost:5173/pricing",
    "http://127.0.0.1:3000/pricing",
    "https://mac.tail1234.ts.net/pricing",
    "https://baaaaaaaaaaaaaaaaaaa2.build.invalid/pricing",
    "https://other.build.invalid/pricing",
    "javascript:alert(1)",
    "not a url",
  ]) {
    expect(originalSiteLink(blocked, "thr_1")).toBeNull();
  }
});

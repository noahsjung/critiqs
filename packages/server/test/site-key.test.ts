import { siteKeyOf } from "@critiqs/core";
import { expect, test } from "bun:test";
import { siteForms, siteOf } from "../src/site-key.ts";

test("a host with www. and the bare host are one site", () => {
  expect(siteOf("https://www.acme.com/pricing")).toBe("https://acme.com");
  expect(siteOf("https://WWW.Acme.com./")).toBe("https://acme.com");
  expect(siteOf("https://acme.com/")).toBe("https://acme.com");
  // Only a leading www. is dropped; another subdomain stays its own site.
  expect(siteOf("https://www.qa.acme.com/")).toBe("https://qa.acme.com");
  expect(siteOf("https://wwwacme.com/")).toBe("https://wwwacme.com");
  expect([siteOf("http://localhost:3000/"), siteOf("not an address")]).toEqual(["local", null]);
});

test("www. before a public suffix is a site of its own, not the suffix's", () => {
  expect(siteOf("https://www.github.io/")).toBe("https://www.github.io");
  expect(siteOf("https://www.co.uk/")).toBe("https://www.co.uk");
  expect(siteOf("https://WWW.vercel.app./x")).toBe("https://www.vercel.app");
  expect(siteOf("https://github.io/")).toBe("https://github.io");
  // A name under a suffix is a site like any other.
  expect(siteOf("https://www.acme.github.io/")).toBe("https://acme.github.io");
  expect(siteOf("https://www.acme.co.uk/")).toBe("https://acme.co.uk");
});

test("a site's forms are every origin it covers, the given one first", () => {
  expect(siteForms("https://acme.com")).toEqual(["https://acme.com", "https://www.acme.com"]);
  expect(siteForms("https://www.acme.com")).toEqual(["https://www.acme.com", "https://acme.com"]);
  expect(siteForms("https://qa.acme.com:8443")).toEqual(["https://qa.acme.com:8443", "https://www.qa.acme.com:8443"]);
  expect(siteForms("https://github.io")).toEqual(["https://github.io"]);
  // www.github.io is a site of its own, so it has a www. form of its own, as siteOf says.
  expect(siteForms("https://www.github.io")).toEqual(["https://www.github.io", "https://www.www.github.io"]);
  expect(siteOf("https://www.www.github.io")).toBe("https://www.github.io");
});

test("www.www. is the www. host's site, never the bare host's", () => {
  expect(siteForms("https://www.www.acme.com")).toEqual(["https://www.www.acme.com"]);
  expect(siteForms("https://www.acme.com")).toEqual(["https://www.acme.com", "https://acme.com"]);
  expect(siteForms("https://WWW.Acme.com.")).toEqual(["https://www.acme.com", "https://acme.com"]);
});

/** Hosts written every way the rule meets them: `www.` chains, public suffixes, IDNs, case, a final dot, ports. */
function generatedOrigins(): string[] {
  const names = ["acme.com", "qa.acme.com", "wwwacme.com", "acme.co.uk", "co.uk", "com", "github.io", "acme.github.io", "vercel.app", "bücher.de", "xn--bcher-kva.de", "例え.jp"];
  const origins: string[] = [];
  for (const name of names) {
    for (const www of ["", "www.", "WWW.", "www.www.", "www.www.www."]) {
      for (const dot of ["", "."]) {
        for (const port of ["", ":443", ":8443"]) origins.push(`https://${www}${name}${dot}${port}`);
      }
    }
  }
  return origins.filter((origin) => siteOf(origin)?.startsWith("https://"));
}

test("site forms partition hosts: each host is in its own site's forms, and in no other site's", () => {
  const origins = generatedOrigins();
  expect(origins.length).toBeGreaterThan(300);
  for (const a of origins) {
    const forms = siteForms(a);
    // The host itself, as compared, comes first.
    expect(forms[0]).toBe(siteKeyOf(a)!);
    for (const b of origins) {
      // b is one of a's forms exactly when a and b have the same site, so forms never overlap.
      expect([a, b, forms.includes(siteKeyOf(b)!)]).toEqual([a, b, siteOf(a) === siteOf(b)]);
    }
    for (const form of forms) expect([a, form, siteOf(form)]).toEqual([a, form, siteOf(a)]);
  }
});

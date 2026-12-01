import { describe, expect, test } from "bun:test";
import type { AddressCheck } from "@critiqs/core";
import type { AllowCritiqsSetup, ReviewLinksCapability } from "../src/backend.ts";
import { headerRules, readHostConfig, rewriteFor } from "../../../site-src/host-rules.ts";
import { routeOf } from "../src/route.ts";
import { AllowCritiqsPage } from "../src/ui/AllowCritiqs.tsx";
import { checkFor } from "../src/flow.ts";
import { OtherWays } from "../src/ui/Onboarding.tsx";
import { button, click, fakeAuth, fakeBackend, render, settle, text } from "./render.tsx";

// Allow Critiqs on the website: its page, onboarding's ways to review
// without installing as the deployment offers them, and Check again.

const ALL: ReviewLinksCapability = { version: 1, live: true, builds: true, allowCritiqs: true };
const ORIGIN = "https://staging.acme.com";
const setupOf = (token: string, verifiedAt: number | null = null): AllowCritiqsSetup => ({
  projectId: "p1",
  origin: ORIGIN,
  header: "Critiqs-Allow",
  token,
  proofPath: "/.well-known/critiqs-allow.txt",
  proofLine: `critiqs-allow-proof=${"p".repeat(32)}`,
  userAgent: "Critiqs-Review/1",
  wellKnownUrl: "https://critiqs-review.net/.well-known/critiqs-review.json",
  verifiedAt,
  lastCheck: null,
});

test("/allow-critiqs names a project's origin in its query", () => {
  expect(routeOf("/allow-critiqs", `?project=p1&origin=${encodeURIComponent(ORIGIN)}`)).toEqual({ page: "allow-critiqs", projectId: "p1", origin: ORIGIN });
  expect(routeOf("/allow-critiqs/", "")).toEqual({ page: "allow-critiqs", projectId: null, origin: null });
});

test("the website's host serves /allow-critiqs from the app, with the rest of the site's headers", () => {
  const host = readHostConfig();
  expect(rewriteFor(host, "/allow-critiqs")).toBe("/app");
  // The page shows an owner's token: never framed by another site.
  expect(headerRules(host, "/allow-critiqs").get("x-frame-options")?.value).toBe("DENY");
  expect(headerRules(host, "/allow-critiqs").get("referrer-policy")?.value).toBe("strict-origin-when-cross-origin");
});

describe("the Allow Critiqs page", () => {
  test("anyone can read how it works and why a token, never a token; the owner's part needs sign-in", async () => {
    const backend = fakeBackend({ reviewLinks: ALL });
    const page = await render(<AllowCritiqsPage projectId="p1" origin={ORIGIN} />, { backend, auth: fakeAuth(null) });
    expect(text(page)).toContain("Every Critiqs customer's review links come from the same proxy");
    expect(text(page)).toContain("Sign in as one of the project's owners");
    expect(backend.calls.map((call) => call.name)).not.toContain("issueAllowCritiqs");
  });

  test("an owner sees the token, the rules, the proof file; Check again goes from blocked to allowed", async () => {
    const results = [{ result: "blocked", verified: false }, { result: "public", verified: true }] as const;
    let checks = 0;
    const backend = fakeBackend({ reviewLinks: ALL, useAllowCritiqs: () => ({ status: "ready", data: setupOf("t".repeat(43)) }), checkAllowCritiqs: async () => results[checks++]! });
    const page = await render(<AllowCritiqsPage projectId="p1" origin={ORIGIN} />, { backend, auth: fakeAuth() });
    await settle();
    expect(page.querySelector(".allow-token")?.textContent).toBe(`Critiqs-Allow: ${"t".repeat(43)}`);
    expect(text(page)).toContain(`(http.request.headers["critiqs-allow"][0] eq "${"t".repeat(43)}")`);
    expect(page.querySelector(".allow-proof")?.textContent).toBe(`critiqs-allow-proof=${"p".repeat(32)}`);
    expect(text(page)).toContain(`${ORIGIN}/.well-known/critiqs-allow.txt`);
    // What a site's owner needs beyond the rule: what to skip, what reads nginx's variable, one proof line per project, the hourly re-check.
    for (const line of ["Super Bot Fight Mode", "if ($critiqs_allowed = 0)", "one line per project", "again on its own every hour"]) expect([line, text(page).includes(line)]).toEqual([line, true]);
    await click(button(page, "Check again"));
    await settle();
    expect(page.querySelector(".allow-result")?.textContent).toContain("Still blocked");
    await click(button(page, "Check again"));
    await settle();
    expect(page.querySelector(".allow-result")?.textContent).toContain("Allowed.");
    expect(page.querySelector('.allow-result a')?.getAttribute("href")).toBe("/review-links/p1");
    expect(backend.calls.filter((call) => call.name === "checkAllowCritiqs").map((call) => call.args)).toEqual([["p1", ORIGIN], ["p1", ORIGIN]]);
  });

  test("opening the page from a link changes nothing: the token is made, and the address added, only when the owner presses the button", async () => {
    const backend = fakeBackend({ reviewLinks: ALL, issueAllowCritiqs: async () => setupOf("t".repeat(43)) });
    const page = await render(<AllowCritiqsPage projectId="p1" origin={ORIGIN} />, { backend, auth: fakeAuth() });
    await settle();
    expect(backend.calls.map((call) => call.name)).not.toContain("issueAllowCritiqs");
    expect(page.querySelector(".allow-token") === null).toBe(true);
    expect(text(page)).toContain(`Nothing changes until you press the button.`);
    await click(button(page, "Set up Allow Critiqs for this address"));
    await settle();
    expect(backend.calls.filter((call) => call.name === "issueAllowCritiqs").map((call) => call.args)).toEqual([["p1", ORIGIN]]);
    expect(page.querySelector(".allow-token")?.textContent).toBe(`Critiqs-Allow: ${"t".repeat(43)}`);
  });

  test("where the deployment doesn't offer it, nothing is issued", async () => {
    const backend = fakeBackend({ reviewLinks: { ...ALL, allowCritiqs: false } });
    const page = await render(<AllowCritiqsPage projectId="p1" origin={ORIGIN} />, { backend, auth: fakeAuth() });
    expect(text(page)).toContain("Open this page from a project you own");
    expect(backend.calls.map((call) => call.name)).not.toContain("issueAllowCritiqs");
  });
});

describe("onboarding's ways to review without installing", () => {
  // The ways under the chosen one on onboarding's setup screen, once the address check has answered `check`.
  const ways = async (check: AddressCheck | null, reviewLinks: ReviewLinksCapability | null, who: "me" | "developer" | "extension" = "developer", url: string | null = `${ORIGIN}/`) => {
    const backend = fakeBackend({ reviewLinks });
    const page = await render(<OtherWays projectId="p1" who={who} check={checkFor(url, check)} checked onSwitch={() => {}} />, { backend, auth: fakeAuth() });
    await settle();
    const list = () => [...page.querySelectorAll(".other-ways > *")].map((each) => each.getAttribute("data-way") ?? each.textContent);
    return { page, backend, list, offered: [...page.querySelectorAll(".way-card")].map((card) => card.getAttribute("data-way")) };
  };

  test("no review link and no Allow Critiqs, whatever the address check found; one with no address, or a local one, gets a shared build", async () => {
    for (const found of [{ kind: "public", stack: null }, { kind: "blocked" }] as const) expect((await ways(found, ALL)).offered).toEqual([]);
    const none = await ways(null, ALL, "developer", null);
    expect(none.offered).toEqual(["share-build"]);
    expect(none.page.querySelector(".command")?.textContent).toBe("npx critiqs share dist/ --project p1");
    expect((await ways({ kind: "local" }, ALL)).offered).toEqual(["share-build"]);
    expect((await ways({ kind: "local" }, null)).offered).toEqual([]);
  });

  test("they share one list with the other ways, in recommend's order, the recommended way first; none in place before the check answers", async () => {
    // Choosing to add it yourself on a public prototype: the extension, then a developer.
    expect((await ways({ kind: "public", stack: null }, ALL, "me")).list()).toEqual(["Review it with the extension instead", "Someone else will add it"]);
    // Behind a sign-in, sharing a build sits after the extension, where recommend places it.
    expect((await ways({ kind: "sign-in", via: "redirect", host: null, stack: null }, ALL, "developer")).list()).toEqual(["Review it with the extension instead", "share-build", "I'll add it myself"]);
    // The extension chosen: the default order, installing first.
    expect((await ways({ kind: "blocked" }, ALL, "extension")).list()).toEqual(["I'll add it myself", "Someone else will add it"]);
    const backend = fakeBackend({ reviewLinks: ALL });
    const pending = await render(<OtherWays projectId="p1" who="developer" check={checkFor(null, null)} checked={false} onSwitch={() => {}} />, { backend, auth: fakeAuth() });
    expect(pending.querySelectorAll(".way-card").length).toBe(0);
  });
});

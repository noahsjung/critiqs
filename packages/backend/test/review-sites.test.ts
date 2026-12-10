import { afterEach, beforeEach, expect, test } from "bun:test";
import { REVIEW_LINK_LIMITS } from "@critiqs/server";
import { api } from "../convex/_generated/api";
import { reviewer, setup } from "./harness";

// A project's sites on Convex, beyond the shared contract (`defineSitesContract`):
// which sites have a review link served to the viewer (`linked`), and the one
// link `reviewLinks:forSite` hands out for a site, to the project's owners and
// its organization's members only.

const SECRET = "proxy-secret-for-tests-0123456789abcdefghij";
const ENV: Record<string, string> = {
  CRITIQS_REVIEW_PROXY_URL: "http://review.localhost:5260",
  CRITIQS_PROXY_SECRET: SECRET,
  CRITIQS_WEB_URL: "https://critiqs.example",
  CONVEX_SITE_URL: "https://test.convex.site",
  CRITIQS_AUTH_ISSUER: "https://test.convex.site",
};
const saved = new Map<string, string | undefined>();
beforeEach(() => {
  for (const name of [...Object.keys(ENV), "CRITIQS_WEB_RISK_API_KEY"]) saved.set(name, process.env[name]);
  Object.assign(process.env, ENV);
  delete process.env.CRITIQS_WEB_RISK_API_KEY;
});
afterEach(() => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

async function fixture() {
  const t = setup();
  const dana = t.withIdentity(reviewer("Dana"));
  const riley = t.withIdentity(reviewer("Riley"));
  const lee = t.withIdentity(reviewer("Lee"));
  const projectId = await dana.mutation(api.projects.create, { name: "Pilot", reviewUrl: "https://app.acme.com/home", reviewAccess: "anyone" });
  const [organization] = await dana.query(api.organizations.mine, {});
  await dana.mutation(api.organizations.invite, { organizationId: organization!.id, email: "riley@example.com", role: "member" });
  await riley.mutation(api.users.sync, {});
  await lee.mutation(api.users.sync, {});
  return { t, dana, riley, lee, projectId };
}

test("forSite gives owners and organization members one link for the site, at the path after #; anyone else gets null", async () => {
  const { t, dana, riley, lee, projectId } = await fixture();
  const forSite = (who: typeof dana, origin: string, path: string) => who.query(api.reviewLinks.forSite, { projectId, origin, path });
  expect(await forSite(dana, "https://app.acme.com", "/pricing")).toBeNull();

  const app = await dana.mutation(api.reviewLinks.createLive, { projectId, address: "https://app.acme.com/" });
  const qa = await dana.mutation(api.reviewLinks.createLive, { projectId, address: "https://qa.acme.com/" });
  await t.finishAllScheduledFunctions(() => undefined);
  expect(await forSite(dana, "https://app.acme.com", "/pricing")).toBe(`${app.url}#/pricing`);
  expect(await forSite(riley, "https://app.acme.com", "/pricing")).toBe(`${app.url}#/pricing`);
  // The root too: without it the review page would open the link's own start, which may be another page.
  expect(await forSite(dana, "https://qa.acme.com", "/")).toBe(`${qa.url}#/`);
  // A path the proxy would read as another site's address opens as the review page shows it.
  expect(await forSite(dana, "https://qa.acme.com", "//evil.example/x")).toBe(`${qa.url}#/.//evil.example/x`);
  // Lee may review this project, open to anyone, but isn't in its organization.
  expect(await forSite(lee, "https://app.acme.com", "/pricing")).toBeNull();
  // An origin with no link of its own gets none, not another site's.
  expect(await forSite(dana, "https://admin.acme.com", "/")).toBeNull();
  expect(await forSite(dana, "https://app.acme.com:443", "/")).toBeNull();
});

test("a link on either form of a site, www. or not, links the site and is the one forSite gives", async () => {
  const { t, dana, riley } = await fixture();
  const projectId = await dana.mutation(api.projects.create, { name: "Marketing", reviewUrl: "https://www.acme.com/home", reviewAccess: "anyone" });
  const bare = await dana.mutation(api.reviewLinks.createLive, { projectId, address: "https://acme.com/" });
  await dana.mutation(api.reviewLinks.createLive, { projectId, address: "https://qa.acme.com/" });
  await t.finishAllScheduledFunctions(() => undefined);
  expect((await riley.query(api.projects.sites, { projectId }))?.map((site) => [site.origin, site.linked])).toEqual([
    ["https://www.acme.com", true],
    ["https://qa.acme.com", true],
  ]);
  expect(await riley.query(api.reviewLinks.forSite, { projectId, origin: "https://www.acme.com", path: "/pricing" })).toBe(`${bare.url}#/pricing`);
});

test("a site is linked only while its link is served: a paused or revoked link isn't used", async () => {
  const { t, dana, riley, lee, projectId } = await fixture();
  await dana.mutation(api.projects.addAddress, { projectId, address: "https://admin.acme.com" });
  const app = await dana.mutation(api.reviewLinks.createLive, { projectId, address: "https://app.acme.com/" });
  const qa = await dana.mutation(api.reviewLinks.createLive, { projectId, address: "https://qa.acme.com/" });
  await t.finishAllScheduledFunctions(() => undefined);
  const linked = async (who: typeof dana) => (await who.query(api.projects.sites, { projectId }))?.map((site) => [site.origin, site.linked]);
  const expected = [
    ["https://app.acme.com", true],
    ["https://admin.acme.com", false],
    ["https://qa.acme.com", true],
  ];
  expect(await linked(dana)).toEqual(expected);
  expect(await linked(riley)).toEqual(expected);
  expect(await lee.query(api.projects.sites, { projectId })).toBeNull();

  // Today's usage ceiling pauses the QA link.
  const usage = await t.fetch("/internal/review/v1/usage", {
    method: "POST",
    headers: { Authorization: `Bearer ${SECRET}`, "Content-Type": "application/json" },
    body: JSON.stringify({ reports: [{ linkId: qa.linkId, requests: REVIEW_LINK_LIMITS.requestsPerLinkPerDay, bytes: 10 }] }),
  });
  expect(await usage.json()).toEqual({ paused: [qa.linkId] });
  expect(await linked(dana)).toEqual([
    ["https://app.acme.com", true],
    ["https://admin.acme.com", false],
    ["https://qa.acme.com", false],
  ]);
  expect(await dana.query(api.reviewLinks.forSite, { projectId, origin: "https://qa.acme.com", path: "/" })).toBeNull();

  await dana.mutation(api.reviewLinks.revoke, { linkId: app.linkId });
  expect((await linked(dana))?.[0]).toEqual(["https://app.acme.com", false]);
  expect(await dana.query(api.reviewLinks.forSite, { projectId, origin: "https://app.acme.com", path: "/" })).toBeNull();
});

test("without review links set up, sites are still listed, none linked, and forSite answers null", async () => {
  const { dana, projectId } = await fixture();
  delete process.env.CRITIQS_REVIEW_PROXY_URL;
  expect(await dana.query(api.projects.sites, { projectId })).toEqual([{ origin: "https://app.acme.com", forms: ["https://app.acme.com", "https://www.app.acme.com"], name: null, primary: true, linked: false, installed: false }]);
  expect(await dana.query(api.reviewLinks.forSite, { projectId, origin: "https://app.acme.com", path: "/" })).toBeNull();
});

test("projects:sites and forSite answer a malformed project ID as a missing project, and owners name sites through updateAddress", async () => {
  const { dana, projectId } = await fixture();
  const missing = { code: "not-found", message: "This project does not exist." };
  const refusal = (error: { data?: unknown }) => error.data;
  expect(await dana.query(api.projects.sites, { projectId: "not-a-project-id" }).catch(refusal)).toEqual(missing);
  expect(await dana.query(api.reviewLinks.forSite, { projectId: "not-a-project-id", origin: "https://app.acme.com", path: "/" }).catch(refusal)).toEqual(missing);

  await dana.mutation(api.projects.addAddress, { projectId, address: "https://app.acme.com" });
  expect(await dana.mutation(api.projects.updateAddress, { projectId, address: "https://app.acme.com", name: "Production", hidden: false })).toEqual({
    address: "https://app.acme.com",
    name: "Production",
    hidden: false,
    site: true,
    forms: ["https://app.acme.com", "https://www.app.acme.com"],
  });
  expect(await dana.query(api.projects.addressEntries, { projectId })).toEqual([{ address: "https://app.acme.com", name: "Production", hidden: false, site: true, forms: ["https://app.acme.com", "https://www.app.acme.com"] }]);
  expect(await dana.query(api.projects.sites, { projectId })).toEqual([{ origin: "https://app.acme.com", forms: ["https://app.acme.com", "https://www.app.acme.com"], name: "Production", primary: true, linked: false, installed: false }]);
  // Critiqs's own website is never a site.
  await dana.mutation(api.projects.addAddress, { projectId, address: "https://critiqs.example" });
  expect((await dana.query(api.projects.addressEntries, { projectId }))[1]).toEqual({ address: "https://critiqs.example", name: null, hidden: false, site: false });
  await expect(dana.mutation(api.projects.updateAddress, { projectId, address: "https://critiqs.example", name: "Us", hidden: false })).rejects.toThrow();
});

test("Critiqs's own website is never a site, even while review links are off", async () => {
  const { dana, projectId } = await fixture();
  delete process.env.CRITIQS_REVIEW_PROXY_URL;
  const address = "https://critiqs.example";
  await dana.mutation(api.projects.addAddress, { projectId, address });
  expect((await dana.query(api.projects.sites, { projectId }))?.map((site) => site.origin)).not.toContain(address);
  expect((await dana.query(api.projects.addressEntries, { projectId })).find((entry) => entry.address === address)?.site).toBe(false);
});

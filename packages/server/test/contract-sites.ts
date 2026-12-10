import { expect, test } from "bun:test";
import { MAX_SITE_NAME_LENGTH } from "@critiqs/core";
import { clearConnected, CONNECTION_WRITE_MS, reportConnected } from "../src/onboarding.ts";
import * as ops from "../src/operations.ts";
import { ORGANIZATION_ONLY } from "../src/organizations.ts";
import {
  addProjectAddress,
  getProjectAddressEntries,
  removeProjectAddress,
  setProjectAddresses,
  updateProjectAddress,
} from "../src/project-addresses.ts";
import { INSTALLED_MS } from "../src/installs.ts";
import { listProjectSites } from "../src/sites.ts";
import type { Identity } from "../src/store.ts";
import { anchor, type ContractBackend, reviewer } from "./contract.ts";

/**
 * A project's sites on every backend: the places its comments can be opened
 * in the review page, which its owners name and hide on its address list, and
 * who may see them. Whether a review link serves a site (`linked`) is the
 * backend's; one without review links reports none.
 */
export function defineSitesContract(name: string, fresh: () => ContractBackend) {
  const dana = reviewer("Dana");
  const lee = reviewer("Lee");
  const kim = reviewer("Kim");

  const create = (backend: ContractBackend, who: Identity, projectName: string, reviewUrl?: string) =>
    backend.run((store) => ops.createProject(store, who, { name: projectName, ...(reviewUrl === undefined ? {} : { reviewUrl }) }));
  const setList = (backend: ContractBackend, projectId: string, addresses: string[]) =>
    backend.run((store) => setProjectAddresses(store, dana, { projectId, addresses }));
  const sites = (backend: ContractBackend, who: Identity, projectId: string) => backend.run((store) => listProjectSites(store, who, { projectId }));
  const update = (backend: ContractBackend, who: Identity, projectId: string, address: string, name: string | null, hidden = false) =>
    backend.run((store) => updateProjectAddress(store, who, { projectId, address, name, hidden }));
  const entries = (backend: ContractBackend, projectId: string) => backend.run((store) => getProjectAddressEntries(store, dana, { projectId }));
  async function join(backend: ContractBackend, who: Identity, projectId: string, role: "admin" | "member") {
    const organizationId = (await backend.run((store) => ops.getProject(store, dana, { projectId }))).organization!.id;
    await backend.run(async (store) => {
      const user = await ops.requireUser(store, who);
      await store.memberships.insert({ organizationId, userId: user._id, role, createdAt: Date.now() });
    });
  }
  /** A site's forms where no public suffix is involved: its origin first, then its other form, `www.` or not. */
  const bothForms = (origin: string) => [origin, origin.includes("://www.") ? origin.replace("://www.", "://") : origin.replace("://", "://www.")];
  const site = (origin: string, siteName: string | null = null, primary = false, installed = false) => ({ origin, forms: bothForms(origin), name: siteName, primary, linked: false, installed });

  test(`${name}: sites are the review address's origin first, then the list's public https origins in order, once each`, async () => {
    const backend = fresh();
    const projectId = await create(backend, dana, "Acme", "https://app.acme.com/dashboard?tab=1");
    await setList(backend, projectId, [
      "https://qa.acme.com",
      "http://localhost:5173",
      "http://192.168.1.4:3000",
      "https://*-acme.vercel.app",
      "https://staging.acme.com:8443",
      "https://app.acme.com",
      "https://admin.acme.com",
    ]);
    expect(await sites(backend, dana, projectId)).toEqual([
      site("https://app.acme.com", null, true),
      site("https://qa.acme.com"),
      site("https://admin.acme.com"),
    ]);
  });

  test(`${name}: a review address with a * in its page part is still the primary site`, async () => {
    const backend = fresh();
    const projectId = await create(backend, dana, "Acme", "https://app.acme.com/files?pattern=*.png");
    expect(await sites(backend, dana, projectId)).toEqual([site("https://app.acme.com", null, true)]);
  });

  test(`${name}: a project whose review address is local, or that has none, has no primary site`, async () => {
    const backend = fresh();
    const local = await create(backend, dana, "Local", "http://localhost:3000/");
    await setList(backend, local, ["https://acme.com"]);
    expect(await sites(backend, dana, local)).toEqual([site("https://acme.com")]);
    const none = await create(backend, dana, "None");
    expect(await sites(backend, dana, none)).toEqual([]);
  });

  test(`${name}: owners name sites and hide them from Open review; names survive replacing, adding to, and removing from the list`, async () => {
    const backend = fresh();
    const projectId = await create(backend, dana, "Acme", "https://app.acme.com/");
    await setList(backend, projectId, ["https://app.acme.com", "https://qa.acme.com", "https://admin.acme.com"]);
    expect(await update(backend, dana, projectId, "https://APP.acme.com/", "  Production  ")).toEqual({
      address: "https://app.acme.com",
      name: "Production",
      hidden: false,
      site: true,
      forms: bothForms("https://app.acme.com"),
    });
    await update(backend, dana, projectId, "https://qa.acme.com", "QA");
    await update(backend, dana, projectId, "https://admin.acme.com", "Admin", true);
    expect(await sites(backend, dana, projectId)).toEqual([site("https://app.acme.com", "Production", true), site("https://qa.acme.com", "QA")]);

    // Reordered and with one more address, every address that stays keeps its name and whether it is hidden.
    await setList(backend, projectId, ["https://beta.acme.com", "https://admin.acme.com", "https://qa.acme.com", "https://app.acme.com"]);
    await backend.run((store) => addProjectAddress(store, dana, { projectId, address: "https://new.acme.com" }));
    await backend.run((store) => removeProjectAddress(store, dana, { projectId, address: "https://beta.acme.com" }));
    expect(await entries(backend, projectId)).toEqual([
      { address: "https://admin.acme.com", name: "Admin", hidden: true, site: true, forms: bothForms("https://admin.acme.com") },
      { address: "https://qa.acme.com", name: "QA", hidden: false, site: true, forms: bothForms("https://qa.acme.com") },
      { address: "https://app.acme.com", name: "Production", hidden: false, site: true, forms: bothForms("https://app.acme.com") },
      { address: "https://new.acme.com", name: null, hidden: false, site: true, forms: bothForms("https://new.acme.com") },
    ]);
    expect(await sites(backend, dana, projectId)).toEqual([
      site("https://app.acme.com", "Production", true),
      site("https://qa.acme.com", "QA"),
      site("https://new.acme.com"),
    ]);

    // Removed and listed again, an address starts over.
    await setList(backend, projectId, ["https://app.acme.com"]);
    await setList(backend, projectId, ["https://app.acme.com", "https://qa.acme.com"]);
    expect((await entries(backend, projectId)).map((entry) => entry.name)).toEqual(["Production", null]);

    // Hiding the review address's own entry leaves it out too.
    await update(backend, dana, projectId, "https://app.acme.com", "Production", true);
    expect(await sites(backend, dana, projectId)).toEqual([site("https://qa.acme.com")]);
  });

  test(`${name}: a name is trimmed, an empty one clears it, and a long one is refused`, async () => {
    const backend = fresh();
    const projectId = await create(backend, dana, "Acme");
    await setList(backend, projectId, ["https://qa.acme.com"]);
    await update(backend, dana, projectId, "https://qa.acme.com", "QA");
    expect((await update(backend, dana, projectId, "https://qa.acme.com", "   ")).name).toBeNull();
    await update(backend, dana, projectId, "https://qa.acme.com", "QA");
    expect((await update(backend, dana, projectId, "https://qa.acme.com", null)).name).toBeNull();
    expect((await update(backend, dana, projectId, "https://qa.acme.com", ` ${"q".repeat(MAX_SITE_NAME_LENGTH)} `)).name).toBe("q".repeat(MAX_SITE_NAME_LENGTH));
    await expect(update(backend, dana, projectId, "https://qa.acme.com", "q".repeat(MAX_SITE_NAME_LENGTH + 1))).rejects.toMatchObject({ code: "invalid" });
    expect((await entries(backend, projectId))[0]!.name).toBe("q".repeat(MAX_SITE_NAME_LENGTH));
    for (const bad of ["Q\u0000A", "Q\nA", "Q\tA", "Q\u007fA"]) {
      await expect(update(backend, dana, projectId, "https://qa.acme.com", bad)).rejects.toMatchObject({ code: "invalid" });
    }
    expect((await entries(backend, projectId))[0]!.name).toBe("q".repeat(MAX_SITE_NAME_LENGTH));
  });

  test(`${name}: only a site already on the list can be named or hidden`, async () => {
    const backend = fresh();
    const projectId = await create(backend, dana, "Acme");
    await setList(backend, projectId, ["https://qa.acme.com", "http://localhost:5173", "https://*-acme.vercel.app", "https://staging.acme.com:8443"]);
    await expect(update(backend, dana, projectId, "https://other.acme.com", "Other")).rejects.toMatchObject({ code: "invalid" });
    await expect(update(backend, dana, projectId, "not an address", "Other")).rejects.toMatchObject({ code: "invalid" });
    for (const address of ["http://localhost:5173", "https://*-acme.vercel.app", "https://staging.acme.com:8443"]) {
      await expect(update(backend, dana, projectId, address, "Local")).rejects.toMatchObject({ code: "invalid" });
    }
    expect(await entries(backend, projectId)).toEqual([
      { address: "https://qa.acme.com", name: null, hidden: false, site: true, forms: bothForms("https://qa.acme.com") },
      { address: "http://localhost:5173", name: null, hidden: false, site: false },
      { address: "https://*-acme.vercel.app", name: null, hidden: false, site: false },
      { address: "https://staging.acme.com:8443", name: null, hidden: false, site: false },
    ]);
  });

  test(`${name}: owners and organization members see the sites; another reviewer gets none, and an outsider is refused`, async () => {
    const backend = fresh();
    const projectId = await backend.run((store) => ops.createProject(store, dana, { name: "Acme", reviewUrl: "https://app.acme.com/", reviewAccess: "anyone" }));
    await join(backend, lee, projectId, "member");
    await join(backend, kim, projectId, "admin");
    const riley = reviewer("Riley");
    const expected = [site("https://app.acme.com", null, true)];
    expect(await sites(backend, dana, projectId)).toEqual(expected);
    expect(await sites(backend, kim, projectId)).toEqual(expected);
    expect(await sites(backend, lee, projectId)).toEqual(expected);
    // Riley may review a project open to anyone, but isn't in its organization.
    await backend.run((store) => ops.syncReviewer(store, riley));
    expect(await sites(backend, riley, projectId)).toBeNull();
    await expect(sites(backend, null as unknown as Identity, projectId)).rejects.toMatchObject({ code: "unauthenticated" });

    await backend.run((store) => ops.setReviewAccess(store, dana, { projectId, reviewAccess: "organization" }));
    await expect(sites(backend, riley, projectId)).rejects.toMatchObject({ code: "forbidden", message: ORGANIZATION_ONLY });
    expect(await sites(backend, lee, projectId)).toEqual(expected);
  });

  test(`${name}: only the project's owners name or hide a site, or read the names on its list`, async () => {
    const backend = fresh();
    const projectId = await create(backend, dana, "Acme");
    await setList(backend, projectId, ["https://qa.acme.com"]);
    await join(backend, lee, projectId, "member");
    await join(backend, kim, projectId, "admin");
    for (const who of [lee, reviewer("Riley")]) {
      await expect(update(backend, who, projectId, "https://qa.acme.com", "Mine")).rejects.toMatchObject({ code: "forbidden" });
      await expect(backend.run((store) => getProjectAddressEntries(store, who, { projectId }))).rejects.toMatchObject({ code: "forbidden" });
    }
    expect((await update(backend, kim, projectId, "https://qa.acme.com", "QA")).name).toBe("QA");
    expect(await sites(backend, lee, projectId)).toEqual([site("https://qa.acme.com", "QA")]);
  });

  test(`${name}: a host with www. and the bare host are one site, in the review address's form, else the list's first`, async () => {
    const backend = fresh();
    const projectId = await create(backend, dana, "Acme", "https://www.acme.com/start");
    await setList(backend, projectId, ["https://acme.com", "https://qa.acme.com", "https://www.qa.acme.com"]);
    await update(backend, dana, projectId, "https://acme.com", "Production");
    expect(await sites(backend, dana, projectId)).toEqual([site("https://www.acme.com", "Production", true), site("https://qa.acme.com")]);
    // Hiding the list's form hides the one site.
    await update(backend, dana, projectId, "https://acme.com", "Production", true);
    expect(await sites(backend, dana, projectId)).toEqual([site("https://qa.acme.com")]);
  });

  test(`${name}: a listed site whose key starts with www. records its install (www.www.acme.com)`, async () => {
    const backend = fresh();
    const projectId = await create(backend, dana, "Acme", "https://qa.acme.com/");
    await setList(backend, projectId, ["https://www.www.acme.com"]);
    const day = Date.UTC(2026, 10, 30);
    await backend.run((store) => reportConnected(store, { projectId, origin: "https://qa.acme.com" }, day));
    await backend.run((store) => reportConnected(store, { projectId, origin: "https://www.www.acme.com" }, day + 1_000));
    const listed = await backend.run((store) => listProjectSites(store, dana, { projectId }, { now: day + 2_000 }));
    expect(listed!.map((entry) => [entry.origin, entry.installed])).toEqual([
      ["https://qa.acme.com", true],
      ["https://www.www.acme.com", true],
    ]);
  });

  test(`${name}: each site says whether Critiqs loaded there in the last 30 days, recorded per site, www. and the bare host as one`, async () => {
    const backend = fresh();
    const projectId = await create(backend, dana, "Acme", "https://app.acme.com/");
    await setList(backend, projectId, ["https://qa.acme.com", "https://acme.com", "https://*-acme.vercel.app"]);
    await join(backend, lee, projectId, "member");
    const report = (origin: string, at: number) => backend.run((store) => reportConnected(store, { projectId, origin }, at));
    const at = (who: Identity, now: number) => backend.run((store) => listProjectSites(store, who, { projectId }, { now }));
    const day = Date.UTC(2026, 10, 30);
    await report("https://qa.acme.com", day);
    // Another site's load right after records that site too: the project's Connected record isn't one overwritten origin.
    await report("https://www.acme.com", day + 1_000);
    // A pattern on the list, a stranger's origin, and a computer of one's own are no site.
    await report("https://pr-1-acme.vercel.app", day + 2_000);
    await report("https://evil.example", day + 3_000);
    await report("http://localhost:3000", day + 4_000);
    expect(await at(lee, day + 5_000)).toEqual([site("https://app.acme.com", null, true), site("https://qa.acme.com", null, false, true), site("https://acme.com", null, false, true)]);
    // Thirty days later the sites that haven't loaded since are no longer installed.
    const later = day + INSTALLED_MS + 5_000;
    await report("https://app.acme.com", later - 1);
    expect(await at(dana, later)).toEqual([site("https://app.acme.com", null, true, true), site("https://qa.acme.com"), site("https://acme.com")]);
    // Each site writes at most once per interval.
    const installs = async () => new Map((await backend.run((store) => store.projects.get(projectId)))?.installs?.map((install) => [install.site, install.at]));
    await report("https://qa.acme.com", later);
    await report("https://qa.acme.com", later + CONNECTION_WRITE_MS - 1);
    expect((await installs()).get("https://qa.acme.com")).toBe(later);
    // A site taken off the list leaves the record when the next site loads.
    await setList(backend, projectId, ["https://acme.com"]);
    await report("https://acme.com", later + 1);
    expect([...(await installs()).keys()].sort()).toEqual(["https://acme.com", "https://app.acme.com"]);
    // Clearing Connected clears every site's install.
    await backend.run((store) => clearConnected(store, dana, { projectId }));
    expect((await at(dana, later + 2))!.map((entry) => entry.installed)).toEqual([false, false]);
  });

  test(`${name}: a site's name and whether it is hidden come from every form of it on the list`, async () => {
    const backend = fresh();
    const projectId = await create(backend, dana, "Acme", "https://app.acme.com/");
    await setList(backend, projectId, ["https://www.acme.com", "https://acme.com"]);
    // Named on its second form, the site has that name, in its first form.
    await update(backend, dana, projectId, "https://acme.com", "Marketing");
    expect(await sites(backend, dana, projectId)).toEqual([site("https://app.acme.com", null, true), site("https://www.acme.com", "Marketing")]);
    // Hidden on any form, the whole site is hidden.
    await update(backend, dana, projectId, "https://acme.com", "Marketing", true);
    expect(await sites(backend, dana, projectId)).toEqual([site("https://app.acme.com", null, true)]);
    // Its entries still say they are one site, so its owners see it as one.
    expect((await entries(backend, projectId)).map((entry) => [entry.address, entry.hidden, entry.forms])).toEqual([
      ["https://www.acme.com", false, ["https://www.acme.com", "https://acme.com"]],
      ["https://acme.com", true, ["https://acme.com", "https://www.acme.com"]],
    ]);
    // The review address's site hidden through its other form on the list is hidden too.
    const other = await create(backend, dana, "Billing", "https://www.billing.acme.com/start");
    await setList(backend, other, ["https://billing.acme.com", "https://qa.acme.com"]);
    await update(backend, dana, other, "https://billing.acme.com", null, true);
    expect(await sites(backend, dana, other)).toEqual([site("https://qa.acme.com")]);
  });

  test(`${name}: www. before a public suffix is a site of its own: named, hidden, linked, and installed apart`, async () => {
    const backend = fresh();
    const projectId = await create(backend, dana, "Pages", "https://github.io/");
    await setList(backend, projectId, ["https://www.github.io"]);
    await update(backend, dana, projectId, "https://www.github.io", "Someone else's");
    const now = Date.UTC(2026, 10, 30);
    await backend.run((store) => reportConnected(store, { projectId, origin: "https://www.github.io" }, now));
    const listed = await backend.run((store) => listProjectSites(store, dana, { projectId }, { now: now + 1, linkedOrigins: async () => new Set(["https://www.github.io"]) }));
    expect(listed!.map((entry) => [entry.origin, entry.forms, entry.name, entry.linked, entry.installed])).toEqual([
      ["https://github.io", ["https://github.io"], null, false, false],
      ["https://www.github.io", ["https://www.github.io", "https://www.www.github.io"], "Someone else's", true, true],
    ]);
    // The address list says the same of each entry, hidden or not, so clients group them as the server does.
    expect((await entries(backend, projectId)).map((entry) => [entry.address, entry.forms])).toEqual([["https://www.github.io", ["https://www.github.io", "https://www.www.github.io"]]]);
    await update(backend, dana, projectId, "https://www.github.io", null, true);
    expect((await sites(backend, dana, projectId))!.map((entry) => entry.origin)).toEqual(["https://github.io"]);
  });

  test(`${name}: www.www. and www. are two sites, and no form is on both, so each row names and hides its own`, async () => {
    const backend = fresh();
    const projectId = await create(backend, dana, "Two sites", "https://www.www.acme.com/");
    await setList(backend, projectId, ["https://www.acme.com", "https://www.www.acme.com"]);
    await update(backend, dana, projectId, "https://www.acme.com", "Marketing");
    expect((await sites(backend, dana, projectId))!.map((entry) => [entry.origin, entry.forms, entry.name])).toEqual([
      ["https://www.www.acme.com", ["https://www.www.acme.com"], null],
      ["https://www.acme.com", ["https://www.acme.com", "https://acme.com"], "Marketing"],
    ]);
    expect((await entries(backend, projectId)).map((entry) => [entry.address, entry.forms])).toEqual([
      ["https://www.acme.com", ["https://www.acme.com", "https://acme.com"]],
      ["https://www.www.acme.com", ["https://www.www.acme.com"]],
    ]);
    // Hiding one leaves the other.
    await update(backend, dana, projectId, "https://www.acme.com", "Marketing", true);
    expect((await sites(backend, dana, projectId))!.map((entry) => entry.origin)).toEqual(["https://www.www.acme.com"]);
  });

  test(`${name}: a review link on either form of a site counts for the site`, async () => {
    const backend = fresh();
    const projectId = await create(backend, dana, "Acme", "https://www.acme.com/start");
    await setList(backend, projectId, ["https://qa.acme.com"]);
    const linked = await backend.run((store) => listProjectSites(store, dana, { projectId }, { linkedOrigins: async () => new Set(["https://acme.com"]) }));
    expect(linked!.map((entry) => [entry.origin, entry.linked])).toEqual([
      ["https://www.acme.com", true],
      ["https://qa.acme.com", false],
    ]);
  });

  test(`${name}: a project connected before installs per site counts as installed on its site for the same 30 days`, async () => {
    const backend = fresh();
    const projectId = await create(backend, dana, "Acme", "https://www.acme.com/start");
    await setList(backend, projectId, ["https://qa.acme.com"]);
    const day = Date.UTC(2026, 10, 30);
    // As an older Critiqs recorded it: one Connected origin and time, no installs.
    await backend.run((store) => store.projects.patch(projectId, { connection: { at: day, origin: "https://acme.com" } }));
    const at = (now: number) => backend.run((store) => listProjectSites(store, dana, { projectId }, { now }));
    expect((await at(day + 1_000))!.map((entry) => [entry.origin, entry.installed])).toEqual([
      ["https://www.acme.com", true],
      ["https://qa.acme.com", false],
    ]);
    expect((await at(day + INSTALLED_MS + 1))!.map((entry) => entry.installed)).toEqual([false, false]);
    // QA's first load writes installs per site, and replaces the Connected record: production's load stays.
    const later = day + CONNECTION_WRITE_MS + 1;
    await backend.run((store) => reportConnected(store, { projectId, origin: "https://qa.acme.com" }, later));
    expect((await at(later + 1))!.map((entry) => [entry.origin, entry.installed])).toEqual([
      ["https://www.acme.com", true],
      ["https://qa.acme.com", true],
    ]);
    // So does a load that replaces the record without being a site's, from an address the list matches by pattern.
    const other = await create(backend, dana, "Other", "https://www.other.example/start");
    await setList(backend, other, ["https://*-other.vercel.app"]);
    await backend.run((store) => store.projects.patch(other, { connection: { at: day, origin: "https://other.example" } }));
    await backend.run((store) => reportConnected(store, { projectId: other, origin: "https://pr-1-other.vercel.app" }, later));
    expect((await backend.run((store) => listProjectSites(store, dana, { projectId: other }, { now: later + 1 })))!.map((entry) => entry.installed)).toEqual([true]);
  });

  test(`${name}: a thread page says whether Critiqs is installed on the site the thread was left on`, async () => {
    const backend = fresh();
    const projectId = await create(backend, dana, "Acme", "https://app.acme.com/");
    await setList(backend, projectId, ["https://qa.acme.com"]);
    const onQa = { ...anchor, evidence: { ...anchor.evidence, url: "https://www.qa.acme.com/users/alex" } };
    const threadId = await backend.run((store) => ops.createThread(store, dana, { projectId, anchor: onQa, body: "On QA", tags: [], capture: { status: "failed", failureReason: "Blocked" } }));
    const key = await backend.run((store) => ops.threadPageKey(store, dana, { threadId }));
    const installed = async () => (await backend.run((store) => ops.getThreadPage(store, dana, { key }, { numItems: 10, cursor: null }))).prototype.installed;
    expect(await installed()).toBe(false);
    // Production installed says nothing about QA.
    await backend.run((store) => reportConnected(store, { projectId, origin: "https://app.acme.com" }, Date.now()));
    expect(await installed()).toBe(false);
    await backend.run((store) => reportConnected(store, { projectId, origin: "https://qa.acme.com" }, Date.now()));
    expect(await installed()).toBe(true);
  });

  test(`${name}: a load reported from a local address, a shared build, or plain http reads nothing, and a stranger's origin never reads the address list`, async () => {
    const backend = fresh();
    const projectId = await create(backend, dana, "Acme", "https://app.acme.com/");
    await setList(backend, projectId, Array.from({ length: 20 }, (_, index) => `https://s${index}.acme.com`));
    const day = Date.UTC(2026, 10, 30);
    await backend.run((store) => reportConnected(store, { projectId, origin: "https://app.acme.com" }, day));
    let reads = 0;
    const origins = ["http://localhost:3000", "http://192.168.1.4:3000", "https://bcdefghijklmnopqrstuv.build.invalid", "http://acme.com", "https://evil.example"];
    for (const [index, origin] of origins.entries()) {
      await backend.run((store) => {
        const forProject = store.projectAddresses.forProject.bind(store.projectAddresses);
        store.projectAddresses.forProject = async (...args) => {
          reads++;
          return await forProject(...args);
        };
        return reportConnected(store, { projectId, origin }, day + 1_000 + index);
      });
    }
    expect(reads).toBe(0);
  });
}

import { expect, test } from "bun:test";
import { MAX_SITE_NAME_LENGTH } from "@critiqs/core";
import * as ops from "../src/operations.ts";
import { ORGANIZATION_ONLY } from "../src/organizations.ts";
import {
  addProjectAddress,
  getProjectAddressEntries,
  removeProjectAddress,
  setProjectAddresses,
  updateProjectAddress,
} from "../src/project-addresses.ts";
import { listProjectSites } from "../src/sites.ts";
import type { Identity } from "../src/store.ts";
import { type ContractBackend, reviewer } from "./contract.ts";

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
  const site = (origin: string, siteName: string | null = null, primary = false) => ({ origin, name: siteName, primary, linked: false });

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
    });
    await update(backend, dana, projectId, "https://qa.acme.com", "QA");
    await update(backend, dana, projectId, "https://admin.acme.com", "Admin", true);
    expect(await sites(backend, dana, projectId)).toEqual([site("https://app.acme.com", "Production", true), site("https://qa.acme.com", "QA")]);

    // Reordered and with one more address, every address that stays keeps its name and whether it is hidden.
    await setList(backend, projectId, ["https://beta.acme.com", "https://admin.acme.com", "https://qa.acme.com", "https://app.acme.com"]);
    await backend.run((store) => addProjectAddress(store, dana, { projectId, address: "https://new.acme.com" }));
    await backend.run((store) => removeProjectAddress(store, dana, { projectId, address: "https://beta.acme.com" }));
    expect(await entries(backend, projectId)).toEqual([
      { address: "https://admin.acme.com", name: "Admin", hidden: true, site: true },
      { address: "https://qa.acme.com", name: "QA", hidden: false, site: true },
      { address: "https://app.acme.com", name: "Production", hidden: false, site: true },
      { address: "https://new.acme.com", name: null, hidden: false, site: true },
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
      { address: "https://qa.acme.com", name: null, hidden: false, site: true },
      { address: "http://localhost:5173", name: null, hidden: false, site: false },
      { address: "https://*-acme.vercel.app", name: null, hidden: false, site: false },
      { address: "https://staging.acme.com:8443", name: null, hidden: false, site: false },
    ]);
  });

  test(`${name}: owners and organization members see the sites; another reviewer gets none, and an outsider is refused`, async () => {
    const backend = fresh();
    const projectId = await create(backend, dana, "Acme", "https://app.acme.com/");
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
}

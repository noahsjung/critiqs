import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import type { ProjectAddressEntry, ProjectSite } from "@critiqs/core";
import type { ReviewLinkSummary } from "../src/backend.ts";
import { existingSite, siteRows } from "../src/sites.ts";
import { SitesPage } from "../src/ui/Sites.tsx";
import { button, click, fakeAuth, fakeBackend, labelled, render, settle, text, type } from "./render.tsx";

// A project's Sites page (/sites/<id>, first at /review-links/<id>): the
// places the project runs, one of them the default, each opened live, for
// the project's owners.

const KEY = "e3wpz767dgupur6kns2ox725mg";
const LIVE = { version: 1, live: true, builds: true, allowCritiqs: false };
const PROJECT = { _id: "p1", name: "Checkout", reviewUrl: "https://shop.acme.com/cart", isOwner: true };

function link(origin: string, overrides: Partial<ReviewLinkSummary> = {}): ReviewLinkSummary {
  return {
    linkId: `link-${origin}`,
    kind: "site",
    origin,
    startPath: "/",
    assetOrigins: [],
    status: "active",
    paused: false,
    createdAt: 1,
    createdByName: "Dana",
    usageToday: { requests: 0, bytes: 0 },
    build: null,
    ...overrides,
  };
}

/** A site's forms as the server sends them where no public suffix is involved: the origin, then its other form, `www.` or not. */
const forms = (origin: string) => [origin, origin.includes("://www.") ? origin.replace("://www.", "://") : origin.replace("://", "://www.")];
const SITES: ProjectSite[] = [
  { origin: "https://shop.acme.com", forms: forms("https://shop.acme.com"), name: "Production", primary: true, linked: true, installed: true },
  { origin: "https://qa.acme.com", forms: forms("https://qa.acme.com"), name: "QA", primary: false, linked: false, installed: false },
];
const ENTRIES: ProjectAddressEntry[] = [
  { address: "https://shop.acme.com", name: "Production", hidden: false, site: true, forms: forms("https://shop.acme.com") },
  { address: "https://qa.acme.com", name: "QA", hidden: false, site: true, forms: forms("https://qa.acme.com") },
  { address: "https://admin.acme.com", name: null, hidden: true, site: true, forms: forms("https://admin.acme.com") },
  { address: "http://localhost:5173", name: null, hidden: false, site: false },
];

function sitesBackend(overrides: Parameters<typeof fakeBackend>[0] = {}) {
  return fakeBackend({
    reviewLinks: LIVE,
    sites: true,
    addressEdits: true,
    project: PROJECT as never,
    projectSites: { p1: SITES },
    addressEntries: { p1: ENTRIES },
    useReviewLinks: () => ({ status: "ready", data: [link("https://shop.acme.com")] }),
    ...overrides,
  });
}

const rowsOf = (page: HTMLElement) => [...page.querySelectorAll<HTMLElement>(".site-row")];
const rowNamed = (page: HTMLElement, name: string) => rowsOf(page).find((row) => row.querySelector("strong")?.textContent === name)!;

async function choose(page: HTMLElement, site: string, item: string) {
  await click(button(page, `More for ${site}`));
  await click(button(page, item));
  await settle();
}

async function menuItems(page: HTMLElement, site: string): Promise<string[]> {
  await click(button(page, `More for ${site}`));
  const items = [...page.querySelectorAll(".menu [role='menuitem']")].map((item) => item.textContent ?? "");
  await click(button(page, `More for ${site}`));
  return items;
}

const confirm = window.confirm;
afterEach(() => {
  window.confirm = confirm;
});

describe("what the page shows", () => {
  test("a back link to Projects, the title with the project's name, and the one line", async () => {
    const page = await render(<SitesPage projectId="p1" />, { backend: sitesBackend() });
    await settle();
    const back = page.querySelector<HTMLAnchorElement>("a.sites-back");
    expect([back?.getAttribute("href"), back?.textContent]).toEqual(["/projects", "Projects"]);
    expect(page.querySelector("h1")?.textContent).toBe("Sites · Checkout");
    expect(text(page)).toContain("The places this project runs, such as production and QA. Open site opens the default site.");
  });

  test("each site with its name or host, its address, Default on the primary, Installed where Critiqs loaded, and hidden ones marked", async () => {
    const page = await render(<SitesPage projectId="p1" />, { backend: sitesBackend() });
    await settle();
    const badges = (row: Element) => [...row.querySelectorAll(".site-default")].map((badge) => badge.textContent).join(", ");
    expect(rowsOf(page).map((row) => [row.querySelector("strong")?.textContent, badges(row), row.querySelector(".note")?.textContent])).toEqual([
      ["Production", "Default, Installed", "https://shop.acme.com/cart"],
      ["QA", "", "https://qa.acme.com"],
      ["admin.acme.com", "", "https://admin.acme.com · Hidden from Open site"],
    ]);
  });

  test("a review link's status is no longer shown: a site is opened live", async () => {
    const backend = sitesBackend({
      useReviewLinks: () => ({ status: "ready", data: [link("https://shop.acme.com", { status: "checking" }), link("https://qa.acme.com", { paused: true }), link("https://admin.acme.com", { status: "blocked" })] }),
    });
    const page = await render(<SitesPage projectId="p1" />, { backend });
    await settle();
    expect(rowsOf(page).map((row) => row.querySelector(".note")?.textContent)).toEqual(["https://shop.acme.com/cart", "https://qa.acme.com", "https://admin.acme.com · Hidden from Open site"]);
    expect(text(page)).not.toContain("Copy review link");
  });

  test("Share a build sits below the sites, folded away, with the builds already shared", async () => {
    const build = link("https://bkkkkkkkkkkkkkkkkkkkk.build.invalid", { linkId: "build-link", kind: "share", build: { buildId: "b1", fileCount: 2, bytes: 2048, expiresAt: Date.UTC(2099, 0, 5) } });
    const backend = sitesBackend({ useReviewLinks: () => ({ status: "ready", data: [link("https://shop.acme.com"), build] }) });
    const page = await render(<SitesPage projectId="p1" />, { backend });
    await settle();
    const fold = page.querySelector<HTMLDetailsElement>("details.share-build");
    expect([fold?.open, fold?.querySelector("summary")?.textContent]).toEqual([false, "Share a build instead · 1 shared"]);
    expect(fold?.querySelector(".command")?.textContent).toBe("npx critiqs share dist/ --project p1");
    expect(fold?.querySelector(".review-link-row strong")?.textContent).toStartWith("Shared build · 2 files");
    // A build is not a site.
    expect(rowsOf(page).length).toBe(3);
  });
});

/** Clicks `link`; true when the page let the browser follow it, which it never does here. */
async function follows(link: Element | null | undefined): Promise<boolean> {
  let followed = false;
  const after = (event: Event) => {
    followed = !event.defaultPrevented;
    event.preventDefault();
  };
  document.addEventListener("click", after);
  await act(async () => void link?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
  document.removeEventListener("click", after);
  return followed;
}

describe("Open", () => {
  test("opens the site live in a new tab with no referrer: the review address on its own origin, else the site's root; it asks nothing of the backend", async () => {
    const backend = sitesBackend();
    const page = await render(<SitesPage projectId="p1" />, { backend });
    await settle();
    const opens = rowsOf(page).map((row) => row.querySelector<HTMLAnchorElement>(".site-row-actions a.btn"));
    expect(opens.map((open) => [open?.textContent, open?.getAttribute("aria-label"), open?.getAttribute("href"), open?.target, open?.rel])).toEqual([
      ["Open", "Open Production", "https://shop.acme.com/cart", "_blank", "noopener noreferrer"],
      ["Open", "Open QA", "https://qa.acme.com/", "_blank", "noopener noreferrer"],
      ["Open", "Open admin.acme.com", "https://admin.acme.com/", "_blank", "noopener noreferrer"],
    ]);
    // Installed on Production: it opens at once.
    expect(await follows(opens[0])).toBe(true);
    expect(page.querySelector("[role='dialog']")).toBeNull();
    // Not on QA: the setup dialog first, with Install on the site, since only owners see this page.
    expect(await follows(opens[1])).toBe(false);
    const dialog = page.querySelector("[role='dialog']");
    expect(dialog?.querySelector("h3")?.textContent).toBe("Comment on qa.acme.com");
    expect([...(dialog?.querySelectorAll("a") ?? [])].map((action) => action.textContent)).toEqual(["Install on the site", "Get the extension", "Open site anyway"]);
    expect(backend.calls.filter((call) => /ReviewLink/.test(call.name))).toEqual([]);
  });
});

describe("Add site", () => {
  test("creates the address's review link and names the site", async () => {
    const backend = sitesBackend({ createReviewLink: async () => ({ linkId: "new" as never, key: KEY, url: `https://critiqs.app/r/${KEY}`, status: "checking" as const }) });
    const page = await render(<SitesPage projectId="p1" />, { backend });
    await settle();
    await click(button(page, "Add site"));
    const dialog = page.querySelector<HTMLElement>("[role='dialog']")!;
    expect(button(dialog, "Add site")?.disabled).toBe(true);
    await type(labelled(dialog, "Address"), "https://staging.acme.com/");
    await type(labelled(dialog, "Name Optional"), " Staging ");
    await click(button(dialog, "Add site"));
    await settle();
    expect(backend.calls.filter((call) => call.name === "createReviewLink").map((call) => call.args.slice(0, 2))).toEqual([["p1", "https://staging.acme.com/"]]);
    expect(backend.calls.filter((call) => call.name === "updateAddress").map((call) => call.args)).toEqual([["p1", "https://staging.acme.com", "Staging", false]]);
    expect(page.querySelector("[role='dialog']")).toBeNull();
    expect(page.querySelector(".sites-notice")?.textContent).toBe("Added Staging.");
  });

  test("keeps the dialog open with the backend's reason when the address is refused", async () => {
    const backend = sitesBackend({
      createReviewLink: async () => {
        throw new Error("refused");
      },
    });
    const page = await render(<SitesPage projectId="p1" />, { backend });
    await settle();
    await click(button(page, "Add site"));
    await type(labelled(page, "Address"), "https://staging.acme.com/");
    await click(button(page.querySelector("[role='dialog']")!, "Add site"));
    await settle();
    expect(page.querySelector("[role='dialog'] .error")?.textContent).toBe("The site couldn't be added. Try again.");
    expect(backend.calls.some((call) => call.name === "updateAddress")).toBe(false);
  });

  async function addSite(page: HTMLElement, address: string, name: string) {
    await click(button(page, "Add site"));
    const dialog = page.querySelector<HTMLElement>("[role='dialog']")!;
    await type(labelled(dialog, "Address"), address);
    await type(labelled(dialog, "Name Optional"), name);
    await click(button(dialog, "Add site"));
    await settle();
  }

  test("a name that fails after the link is made says so, and adding again returns that link instead of a second", async () => {
    let names = 0;
    const backend = sitesBackend({
      createReviewLink: async () => ({ linkId: "new" as never, key: KEY, url: `https://critiqs.app/r/${KEY}`, status: "checking" as const }),
      updateAddress: async () => {
        if (names++ === 0) throw new Error("network");
      },
    });
    const page = await render(<SitesPage projectId="p1" />, { backend });
    await settle();
    await addSite(page, "https://staging.acme.com/", "Staging");
    expect(page.querySelector("[role='dialog']")).toBeNull();
    expect(page.querySelector(".sites-notice")?.textContent).toBe("Added staging.acme.com, but its name couldn't be saved. Use Rename in its menu to try again.");
    await addSite(page, "https://staging.acme.com/", "Staging");
    const keys = backend.calls.filter((call) => call.name === "createReviewLink").map((call) => call.args[2]);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    expect(page.querySelector(".sites-notice")?.textContent).toBe("Added Staging.");
  });

  test("a retry after the link's answer is lost sends the same key; a finished add's key isn't reused", async () => {
    let creates = 0;
    const backend = sitesBackend({
      createReviewLink: async () => {
        if (creates++ === 0) throw new Error("network");
        return { linkId: "new" as never, key: KEY, url: `https://critiqs.app/r/${KEY}`, status: "checking" as const };
      },
    });
    const page = await render(<SitesPage projectId="p1" />, { backend });
    await settle();
    await addSite(page, "https://staging.acme.com/", "");
    expect(page.querySelector("[role='dialog'] .error")?.textContent).toBe("The site couldn't be added. Try again.");
    await click(button(page.querySelector<HTMLElement>("[role='dialog']")!, "Add site"));
    await settle();
    expect(page.querySelector("[role='dialog']")).toBeNull();
    await addSite(page, "https://staging.acme.com/", "");
    const keys = backend.calls.filter((call) => call.name === "createReviewLink").map((call) => call.args[2]);
    expect(keys).toHaveLength(3);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });
});

describe("a site's More menu", () => {
  test("offers Make default and Remove only on other sites, and Show on a hidden one", async () => {
    const page = await render(<SitesPage projectId="p1" />, { backend: sitesBackend() });
    await settle();
    expect(await menuItems(page, "Production")).toEqual(["Rename", "Hide from Open site"]);
    expect(await menuItems(page, "QA")).toEqual(["Rename", "Make default", "Hide from Open site", "Remove"]);
    expect(await menuItems(page, "admin.acme.com")).toEqual(["Rename", "Make default", "Show in Open site", "Remove"]);
  });

  test("Make default sets the review address to the site's root: the old path stays with its own origin", async () => {
    const backend = sitesBackend();
    const page = await render(<SitesPage projectId="p1" />, { backend });
    await settle();
    await choose(page, "QA", "Make default");
    expect(backend.calls.filter((call) => call.name === "setReviewUrl").map((call) => call.args)).toEqual([["p1", "https://qa.acme.com/"]]);
    // Production is already on the address list, so it stays a site with nothing added.
    expect(backend.calls.some((call) => call.name === "addProjectAddress")).toBe(false);
  });

  test("Make default keeps the old default a site when only the review address named it, and shows a hidden site again", async () => {
    const backend = sitesBackend({ addressEntries: { p1: ENTRIES.filter((entry) => entry.address !== "https://shop.acme.com") } });
    const page = await render(<SitesPage projectId="p1" />, { backend });
    await settle();
    await choose(page, "admin.acme.com", "Make default");
    expect(backend.calls.filter((call) => ["addProjectAddress", "updateAddress", "setReviewUrl"].includes(call.name)).map((call) => [call.name, ...call.args])).toEqual([
      ["addProjectAddress", "p1", "https://shop.acme.com"],
      ["updateAddress", "p1", "https://admin.acme.com", null, false],
      ["setReviewUrl", "p1", "https://admin.acme.com/"],
    ]);
  });

  test("Rename saves the name, keeping whether the site is hidden", async () => {
    const backend = sitesBackend();
    const page = await render(<SitesPage projectId="p1" />, { backend });
    await settle();
    await choose(page, "admin.acme.com", "Rename");
    const dialog = page.querySelector<HTMLElement>("[role='dialog']")!;
    expect(dialog.getAttribute("aria-label")).toBe("Rename admin.acme.com");
    await type(labelled(dialog, "Name Optional"), "Admin");
    await click(button(dialog, "Save"));
    await settle();
    expect(backend.calls.filter((call) => call.name === "updateAddress").map((call) => call.args)).toEqual([["p1", "https://admin.acme.com", "Admin", true]]);
    expect(page.querySelector("[role='dialog']")).toBeNull();
  });

  test("Hide and Show change only whether Open site offers the site", async () => {
    const backend = sitesBackend();
    const page = await render(<SitesPage projectId="p1" />, { backend });
    await settle();
    await choose(page, "QA", "Hide from Open site");
    await choose(page, "admin.acme.com", "Show in Open site");
    expect(backend.calls.filter((call) => call.name === "updateAddress").map((call) => call.args)).toEqual([
      ["p1", "https://qa.acme.com", "QA", true],
      ["p1", "https://admin.acme.com", null, false],
    ]);
  });

  test("Remove says comments stay, then revokes the site's links and takes it off the address list", async () => {
    const asked: string[] = [];
    window.confirm = (message?: string) => {
      asked.push(message ?? "");
      return true;
    };
    const backend = sitesBackend({ useReviewLinks: () => ({ status: "ready", data: [link("https://qa.acme.com", { linkId: "qa-1" })] }) });
    const page = await render(<SitesPage projectId="p1" />, { backend });
    await settle();
    await choose(page, "QA", "Remove");
    expect(asked).toEqual(["Remove QA? Open site no longer offers it, and its review links stop opening. Comments left on it stay."]);
    expect(backend.calls.filter((call) => ["revokeReviewLink", "removeProjectAddress"].includes(call.name)).map((call) => [call.name, ...call.args])).toEqual([
      ["revokeReviewLink", "qa-1"],
      ["removeProjectAddress", "p1", "https://qa.acme.com"],
    ]);
  });

  test("Remove does nothing when the question is declined", async () => {
    window.confirm = () => false;
    const backend = sitesBackend();
    const page = await render(<SitesPage projectId="p1" />, { backend });
    await settle();
    await choose(page, "QA", "Remove");
    expect(backend.calls.some((call) => call.name === "removeProjectAddress" || call.name === "revokeReviewLink")).toBe(false);
  });

  test("a failed change says so on its row", async () => {
    const backend = sitesBackend({
      updateAddress: async () => {
        throw new Error("nope");
      },
    });
    const page = await render(<SitesPage projectId="p1" />, { backend });
    await settle();
    await choose(page, "QA", "Hide from Open site");
    expect(rowNamed(page, "QA").querySelector(".error")?.textContent).toBe("That didn't work. Try again.");
  });
});

describe("who sees it", () => {
  test("someone signed out is asked to sign in", async () => {
    const page = await render(<SitesPage projectId="p1" />, { backend: sitesBackend(), auth: fakeAuth(null) });
    expect(text(page)).toContain("Sign in to manage this project's sites.");
    expect(page.querySelector(".site-row")).toBeNull();
  });

  test("a member gets the backend's refusal, and never the project's name or sites", async () => {
    const asked: (string | null)[] = [];
    const backend = sitesBackend({
      useReviewLinks: () => ({ status: "error", code: "forbidden", message: "Only the project's owners can manage its review links." }),
      useProject: (projectId: string | null) => {
        asked.push(projectId);
        return projectId === null ? { status: "loading" } : { status: "ready", data: PROJECT as never };
      },
    });
    const page = await render(<SitesPage projectId="p1" />, { backend });
    await settle();
    expect(asked.every((id) => id === null)).toBe(true);
    expect(text(page)).toContain("Only the project's owners can manage its review links.");
    expect(text(page)).not.toContain("Checkout");
    expect(page.querySelector(".site-row")).toBeNull();
  });
});

describe("a site in both forms, www. and the bare host", () => {
  const BOTH: ProjectAddressEntry[] = [...ENTRIES, { address: "https://www.qa.acme.com", name: null, hidden: false, site: true, forms: forms("https://www.qa.acme.com") }];
  const both = (overrides: Parameters<typeof fakeBackend>[0] = {}) => sitesBackend({ addressEntries: { p1: BOTH }, ...overrides });

  test("is one row, its other form mentioned under it", async () => {
    const page = await render(<SitesPage projectId="p1" />, { backend: both() });
    await settle();
    expect(rowsOf(page).map((row) => row.querySelector("strong")?.textContent)).toEqual(["Production", "QA", "admin.acme.com"]);
    expect(rowNamed(page, "QA").querySelector(".note")?.textContent).toBe("https://qa.acme.com · Also www.qa.acme.com");
  });

  test("Rename, Hide and Show change every form; Remove takes every form and its links off", async () => {
    window.confirm = () => true;
    const backend = both({ useReviewLinks: () => ({ status: "ready", data: [link("https://qa.acme.com", { linkId: "qa-1" }), link("https://www.qa.acme.com", { linkId: "qa-www" })] }) });
    const page = await render(<SitesPage projectId="p1" />, { backend });
    await settle();
    await choose(page, "QA", "Rename");
    await type(labelled(page.querySelector<HTMLElement>("[role='dialog']")!, "Name Optional"), "Staging");
    await click(button(page.querySelector<HTMLElement>("[role='dialog']")!, "Save"));
    await settle();
    await choose(page, "QA", "Hide from Open site");
    await choose(page, "QA", "Remove");
    expect(backend.calls.filter((call) => ["updateAddress", "revokeReviewLink", "removeProjectAddress"].includes(call.name)).map((call) => [call.name, ...call.args])).toEqual([
      ["updateAddress", "p1", "https://qa.acme.com", "Staging", false],
      ["updateAddress", "p1", "https://www.qa.acme.com", "Staging", false],
      ["updateAddress", "p1", "https://qa.acme.com", "QA", true],
      ["updateAddress", "p1", "https://www.qa.acme.com", "QA", true],
      ["revokeReviewLink", "qa-1"],
      ["revokeReviewLink", "qa-www"],
      ["removeProjectAddress", "p1", "https://qa.acme.com"],
      ["removeProjectAddress", "p1", "https://www.qa.acme.com"],
    ]);
  });

  test("Add site refuses another form of a site already here, naming it, and asks nothing of the backend", async () => {
    const backend = sitesBackend();
    const page = await render(<SitesPage projectId="p1" />, { backend });
    await settle();
    await click(button(page, "Add site"));
    const dialog = page.querySelector<HTMLElement>("[role='dialog']")!;
    await type(labelled(dialog, "Address"), "https://www.qa.acme.com/");
    await click(button(dialog, "Add site"));
    await settle();
    expect(page.querySelector("[role='dialog'] .error")?.textContent).toBe("www.qa.acme.com is already here, as QA. With www. or without, it's one site.");
    await type(labelled(dialog, "Address"), "https://qa.acme.com");
    await click(button(dialog, "Add site"));
    await settle();
    expect(page.querySelector("[role='dialog'] .error")?.textContent).toBe("qa.acme.com is already here, as QA.");
    expect(backend.calls.some((call) => call.name === "createReviewLink" || call.name === "updateAddress")).toBe(false);
  });

  test("a backend from before forms keeps each form its own row, as it lists them", async () => {
    const bare = (list: readonly { forms?: string[] }[]) => list.map(({ forms: _, ...rest }) => rest);
    const page = await render(<SitesPage projectId="p1" />, { backend: both({ projectSites: { p1: bare(SITES) as ProjectSite[] }, addressEntries: { p1: bare(BOTH) as ProjectAddressEntry[] } }) });
    await settle();
    expect(rowsOf(page).map((row) => row.querySelector("strong")?.textContent)).toEqual(["Production", "QA", "admin.acme.com", "www.qa.acme.com"]);
  });
});

describe("the sites as rows", () => {
  test("a hidden default stays first and marked default; a live link off the address list still shows; installed is the site's, www. and the bare host as one", () => {
    const rows = siteRows({
      sites: [{ origin: "https://qa.acme.com", forms: forms("https://qa.acme.com"), name: null, primary: false, linked: false, installed: true }],
      entries: [
        { address: "https://qa.acme.com", name: null, hidden: false, site: true, forms: forms("https://qa.acme.com") },
        { address: "https://shop.acme.com", name: "Production", hidden: true, site: true, forms: forms("https://shop.acme.com") },
      ],
      links: [link("https://old.acme.com")],
      reviewUrl: "https://shop.acme.com/cart",
    });
    expect(rows.map((row) => [row.origin, row.primary, row.hidden, row.installed, row.entries, row.links.length])).toEqual([
      ["https://shop.acme.com", true, true, false, ["https://shop.acme.com"], 0],
      ["https://qa.acme.com", false, false, true, ["https://qa.acme.com"], 0],
      ["https://old.acme.com", false, false, false, [], 1],
    ]);
  });

  test("one row per site: www. and the bare host are one, in the default's form first, named and hidden by any of its entries, with every entry and link", () => {
    const rows = siteRows({
      sites: [
        { origin: "https://www.acme.com", forms: forms("https://www.acme.com"), name: null, primary: true, linked: false, installed: true },
        { origin: "https://shop.acme.com", forms: forms("https://shop.acme.com"), name: null, primary: false, linked: false, installed: false },
      ],
      entries: [
        { address: "https://shop.acme.com", name: null, hidden: false, site: true, forms: forms("https://shop.acme.com") },
        { address: "https://www.shop.acme.com", name: "Shop", hidden: true, site: true, forms: forms("https://www.shop.acme.com") },
        { address: "https://acme.com", name: "Marketing", hidden: false, site: true, forms: forms("https://acme.com") },
      ],
      links: [link("https://acme.com"), link("https://www.shop.acme.com", { linkId: "shop-www" })],
      reviewUrl: "https://www.acme.com/",
    });
    expect(rows.map((row) => [row.origin, row.otherForms, row.name, row.primary, row.hidden, row.installed, row.entries, row.links.map((each) => each.origin)])).toEqual([
      ["https://www.acme.com", ["https://acme.com"], "Marketing", true, false, true, ["https://acme.com"], ["https://acme.com"]],
      ["https://shop.acme.com", ["https://www.shop.acme.com"], "Shop", false, true, false, ["https://shop.acme.com", "https://www.shop.acme.com"], ["https://www.shop.acme.com"]],
    ]);
    expect(existingSite(rows, "https://shop.acme.com/cart")?.origin).toBe("https://shop.acme.com");
    expect(existingSite(rows, "https://www.acme.com")?.origin).toBe("https://www.acme.com");
    expect(existingSite(rows, "https://qa.acme.com")).toBeNull();
  });

  test("www. before a public suffix is a site of its own: www.github.io and github.io stay two rows, as the server's forms say, and Add site takes the other", () => {
    for (const suffix of ["github.io", "co.uk"]) {
      const bare = `https://${suffix}`, www = `https://www.${suffix}`;
      // The server, which knows the public suffixes, lists each as a site of its own.
      const own = (origin: string) => (origin === bare ? [bare] : [www, `https://www.${www.slice("https://".length)}`]);
      const rows = siteRows({
        sites: [{ origin: bare, forms: own(bare), name: "Primary", primary: true, linked: false }],
        entries: [bare, www].map((address) => ({ address, name: null, hidden: false, site: true, forms: own(address) })),
        links: [],
        reviewUrl: bare,
      });
      expect(rows.map((row) => [row.origin, row.otherForms, row.entries])).toEqual([
        [bare, [], [bare]],
        [www, [], [www]],
      ]);
      expect(existingSite(rows.slice(0, 1), www)).toBeNull();
    }
  });
});

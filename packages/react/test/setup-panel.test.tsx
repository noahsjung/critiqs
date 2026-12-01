import type { ProjectAddressEntry, ProjectInfo, ProjectSite, ProjectUsage, TicketsConfig, TrackerAccountView } from "@critiqs/core";
import { expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TransportContext } from "../src/transport.ts";
import { OpenBillingContext } from "../src/ui/BillingDialog.tsx";
import { Setup } from "../src/ui/Setup.tsx";
import { type FakeBackend, fakeTransport } from "./fake-transport.tsx";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const MB = 1024 * 1024;
const project: ProjectInfo = { _id: "project", name: "Pilot", tags: [], createdAt: 1, reviewUrl: null, isOwner: true };
const free: ProjectUsage = {
  plan: "Free",
  rows: [
    { metric: "aiCredits", period: "month", used: 184, max: 200 },
    { metric: "projects", period: "total", used: 1, max: 1 },
    { metric: "messages", period: "month", used: 500, max: 500 },
    { metric: "captureBytes", period: "total", used: 12 * MB, max: 500 * MB },
  ],
};
const plus: ProjectUsage = {
  plan: "Plus",
  rows: [
    { metric: "aiCredits", period: "month", used: 3_000, max: 2_000, overage: { cap: 2_000 } },
    { metric: "projects", period: "total", used: 1, max: 10 },
    { metric: "messages", period: "month", used: 412, max: 5_000 },
  ],
  unlimited: [{ metric: "mentionEmails", period: "day", used: 12 }],
};

async function renderSetup(
  backend: Partial<FakeBackend>,
  {
    billing = null,
    configured = true,
    reviewLinksAt = null,
    addressEdits = false,
    sites = false,
  }: { billing?: ((organizationId?: string) => void) | null; configured?: boolean; reviewLinksAt?: ((projectId: string) => string) | null; addressEdits?: boolean; sites?: boolean } = {},
) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const copied: string[] = [];
  const transport = fakeTransport({ project, threads: [], ...backend });
  await act(async () =>
    root.render(
      <TransportContext.Provider value={transport}>
        <OpenBillingContext.Provider value={billing === null ? null : { open: billing, organizationId: "acme" }}>
          <Setup
            backLabel="Back to comments"
            reviewer={{ id: "u_dana", name: "Dana", email: "dana@example.com", pictureUrl: null }}
            signedIn
            onSignIn={() => {}}
            configuredProjectId={configured ? "project" : null}
            browserProjectId={configured ? null : "project"}
            onUseProject={() => {}}
            onDone={() => {}}
            notify={(message) => copied.push(message)}
            reviewLinksAt={reviewLinksAt}
            addressEdits={addressEdits}
            sites={sites}
          />
        </OpenBillingContext.Provider>
      </TransportContext.Provider>,
    ),
  );
  const plan = () => host.querySelector<HTMLElement>('section[aria-label="Plan"]');
  const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((entry) => entry.textContent === label);
  return {
    host,
    plan,
    button,
    copied,
    rows: () =>
      [...plan()!.querySelectorAll(".usage-meter, .usage-unlimited")].map((row) => {
        const meter = row.querySelector('[role="meter"]');
        return [row.textContent, meter?.className ?? null];
      }),
    meters: () => [...plan()!.querySelectorAll('[role="meter"]')].map((meter) => [meter.getAttribute("aria-label"), meter.getAttribute("aria-valuetext")]),
    click: async (target: HTMLElement) => await act(async () => target.click()),
    done: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

test("the plan shows its credits and what is near its limit, leaving out projects and what has room", async () => {
  const setup = await renderSetup({ usage: free });
  expect(setup.plan()!.querySelector("strong")?.textContent).toBe("Free plan");
  expect(setup.rows()).toEqual([
    ["Critiqs AI credits this month184 of 200", "ds-meter high"],
    ["Comments this month500 of 500, limit reached", "ds-meter full"],
  ]);
  expect(setup.meters()).toEqual([
    ["Critiqs AI credits this month", "184 of 200"],
    ["Comments this month", "500 of 500, limit reached"],
  ]);
  expect(setup.plan()!.querySelector(".error")?.textContent).toBe("500 of 500, limit reached");
  await setup.done();
});

test("All usage lists every limit and what is unlimited, and hides them again", async () => {
  const setup = await renderSetup({ usage: plus });
  const all = setup.button("All usage")!;
  expect(all.getAttribute("aria-expanded")).toBe("false");
  expect(setup.rows()).toEqual([["Critiqs AI credits this month3,000 of 2,000 · 1,000 extra, 1,000 left", "ds-meter high"]]);
  await setup.click(all);
  expect(all.getAttribute("aria-expanded")).toBe("true");
  expect(all.textContent).toBe("Less");
  expect(setup.host.querySelector(`[id="${all.getAttribute("aria-controls")}"]`)).not.toBeNull();
  expect(setup.rows()).toEqual([
    ["Critiqs AI credits this month3,000 of 2,000 · 1,000 extra, 1,000 left", "ds-meter high"],
    ["Projects1 of 10", "ds-meter"],
    ["Comments this month412 of 5,000", "ds-meter"],
    ["Mention emails today12 · Unlimited", null],
  ]);
  expect(setup.plan()!.textContent).toContain("Projects, images, and Critiqs AI credits count for the whole organization.");
  await setup.click(all);
  expect(setup.rows()).toHaveLength(1);
  // No upgrade page named, no link.
  expect(setup.plan()!.querySelector("a")).toBeNull();
  await setup.done();
});

test("without billing, the plan links to the deployment's upgrade page when it names one", async () => {
  const setup = await renderSetup({ usage: { ...free, upgradeUrl: "https://critiqs.example/plans" } });
  const link = setup.plan()!.querySelector<HTMLAnchorElement>("a")!;
  expect(link.textContent).toBe("Upgrade");
  expect(link.getAttribute("href")).toBe("https://critiqs.example/plans");
  expect(link.getAttribute("target")).toBe("_blank");
  await setup.done();
});

test("with billing, Plan and billing opens it on the project's organization in place of Upgrade; All usage still lists the project's limits", async () => {
  const opened: (string | undefined)[] = [];
  const setup = await renderSetup({ usage: { ...plus, upgradeUrl: "https://critiqs.example/plans" } }, { billing: (organizationId) => opened.push(organizationId) });
  expect(setup.plan()!.querySelector("a")).toBeNull();
  await setup.click(setup.button("Plan and billing")!);
  expect(opened).toEqual([undefined]);
  await setup.click(setup.button("All usage")!);
  expect(setup.rows().map(([text]) => text)).toContain("Comments this month412 of 5,000");
  await setup.done();
});

test("extra credits say how many are left before the cap, warn in words near it, and say when AI stops, with billing on or off", async () => {
  const credits = plus.rows[0]!;
  const at = async (row: ProjectUsage["rows"][number], billing: (() => void) | null) => {
    const setup = await renderSetup({ usage: { plan: "Plus", rows: [row, ...plus.rows.slice(1)] } }, { billing });
    const summary = setup.rows()[0];
    await setup.click(setup.button("All usage")!);
    const all = setup.rows()[0];
    const text = setup.plan()!.querySelector(".usage-meter .row span:last-child")!;
    const seen = [all, setup.meters()[0]![1], text.className];
    await setup.done();
    expect(summary).toEqual(all!);
    return seen;
  };
  for (const billing of [null, () => {}]) {
    expect(await at({ ...credits, used: 1_500 }, billing)).toEqual([["Critiqs AI credits this month1,500 of 2,000", "ds-meter"], "1,500 of 2,000", "note"]);
    expect(await at({ ...credits, used: 2_000 }, billing)).toEqual([
      ["Critiqs AI credits this month2,000 of 2,000 · included credits used, extra allowed", "ds-meter high"],
      "2,000 of 2,000 · included credits used, extra allowed",
      "note",
    ]);
    expect(await at({ ...credits, used: 3_000 }, billing)).toEqual([
      ["Critiqs AI credits this month3,000 of 2,000 · 1,000 extra, 1,000 left", "ds-meter high"],
      "3,000 of 2,000 · 1,000 extra, 1,000 left",
      "note",
    ]);
    expect(await at({ ...credits, used: 3_950 }, billing)).toEqual([
      ["Critiqs AI credits this month3,950 of 2,000 · 1,950 extra, 50 left, near cap", "ds-meter high"],
      "3,950 of 2,000 · 1,950 extra, 50 left, near cap",
      "caution",
    ]);
    expect(await at({ ...credits, used: 4_000 }, billing)).toEqual([
      ["Critiqs AI credits this month4,000 of 2,000 · 2,000 extra, cap reached", "ds-meter full"],
      "4,000 of 2,000 · 2,000 extra, cap reached",
      "error",
    ]);
    expect(await at({ ...credits, used: 2_000, overage: { cap: 0 } }, billing)).toEqual([
      ["Critiqs AI credits this month2,000 of 2,000, cap reached", "ds-meter full"],
      "2,000 of 2,000, cap reached",
      "error",
    ]);
    expect(await at({ ...credits, used: 9_000, overage: { cap: null } }, billing)).toEqual([
      ["Critiqs AI credits this month9,000 of 2,000 · 7,000 extra, no cap", "ds-meter high"],
      "9,000 of 2,000 · 7,000 extra, no cap",
      "note",
    ]);
  }
});

test("an older backend's AI requests are always in the summary, like credits", async () => {
  const setup = await renderSetup({ usage: { plan: "Free", rows: [{ metric: "aiRequests", period: "day", used: 3, max: 50 }] } });
  expect(setup.rows()).toEqual([["Critiqs AI credits today3 of 50", "ds-meter"]]);
  await setup.done();
});

test("unlimited AI credits are in the summary, so it is never empty", async () => {
  const setup = await renderSetup({
    usage: {
      plan: "Pro",
      rows: [{ metric: "messages", period: "month", used: 12, max: 5_000 }],
      unlimited: [
        { metric: "aiCredits", period: "month", used: 1_234 },
        { metric: "mentionEmails", period: "day", used: 4 },
      ],
    },
  });
  expect(setup.rows()).toEqual([["Critiqs AI credits this month1,234 · Unlimited", null]]);
  await setup.done();
});

test("no plan without plans, or for people who don't manage the project", async () => {
  for (const backend of [{ usage: null }, { project: { ...project, isOwner: false }, usage: free }]) {
    const setup = await renderSetup(backend);
    expect(setup.plan()).toBeNull();
    expect(setup.host.textContent).toContain("Project is set up");
    await setup.done();
  }
});

test("a finished setup is one line; Details shows the project ID to copy", async () => {
  const setup = await renderSetup({ usage: null });
  expect(setup.host.querySelector("code")).toBeNull();
  const details = setup.button("Details")!;
  expect(details.getAttribute("aria-expanded")).toBe("false");
  expect(details.hasAttribute("aria-controls")).toBe(false);
  await setup.click(details);
  expect(details.getAttribute("aria-expanded")).toBe("true");
  expect(details.textContent).toBe("Hide details");
  const shown = setup.host.querySelector(`[id="${details.getAttribute("aria-controls")}"]`)!;
  expect(shown.querySelector("code")?.textContent).toBe("project");
  await setup.click(setup.button("Copy")!);
  expect(setup.copied).toEqual(["Project ID copied"]);
  await setup.done();
});

test("a project used only in this browser leads with adding its ID, by command or by the ID itself", async () => {
  const setup = await renderSetup({ usage: null }, { configured: false });
  expect([...setup.host.querySelectorAll("code")].map((code) => code.textContent)).toEqual(["npx critiqs init project", "project"]);
  expect(setup.button("Use a different project")).toBeDefined();
  expect([...setup.host.querySelectorAll(".step .num")].map((step) => step.textContent)).toEqual(["✓", "2"]);
  expect(setup.host.textContent).toContain("Until then, only this browser uses the project.");
  await setup.done();
});

const sitesAt = (id: string) => `https://critiqs.example/review-links/${id}`;
const acme: ProjectInfo = {
  ...project,
  reviewUrl: "https://acme.com/app/",
  organization: { id: "org", name: "Acme", role: "admin" },
  reviewAccess: "anyone",
};
const acmeSites: ProjectSite[] = [
  { origin: "https://acme.com", name: "Production", primary: true, linked: true },
  { origin: "https://qa.acme.com", name: null, primary: false, linked: true },
];
const sitesOf = (host: HTMLElement) => [...host.querySelectorAll('section[aria-label="Sites"] .site-rows li')].map((row) => row.textContent);
const manageSites = (host: HTMLElement) => [...host.querySelectorAll<HTMLAnchorElement>("a")].find((entry) => entry.textContent === "Manage sites");

test("a connected project shows its status, Sites, Who can review, and the way back, and nothing else to read", async () => {
  const setup = await renderSetup({ project: acme, sites: acmeSites, usage: null }, { reviewLinksAt: sitesAt, sites: true });
  const sections = [...setup.host.querySelector(".setup")!.children].map((part) => part.getAttribute("aria-label") ?? part.textContent);
  expect(sections).toEqual(["Connected to Pilot", "✓Project is set upDetails", "Sites", "Who can review", "Back to comments"]);
  // Each site by its name, else its host; the default marked.
  expect(sitesOf(setup.host)).toEqual(["Production acme.comDefault", "qa.acme.com"]);
  const link = manageSites(setup.host)!;
  expect(link.href).toBe("https://critiqs.example/review-links/project");
  expect(link.target).toBe("_blank");
  expect(link.rel).toContain("noreferrer");
  const who = setup.host.querySelector('section[aria-label="Who can review"]')!;
  expect(who.querySelector(".ds-select")!.textContent).toBe("Anyone signed in with the link");
  expect(who.querySelector(".note")!.textContent).toBe("Members of Acme can always review its projects.");
  // Names and hiding are on the Sites page; the long explanations are gone.
  expect(setup.host.querySelector("input")).toBeNull();
  for (const removed of ["Review links", "Manage review links", "Review address", "Extension addresses", "Anyone who can open the prototype", "Send reviewers a link", "More addresses"]) {
    expect([removed, setup.host.textContent!.includes(removed)]).toEqual([removed, false]);
  }
  await setup.done();
});

test("members see the sites without Manage sites; anyone else sees the review address as the default", async () => {
  const member = await renderSetup({ project: { ...acme, isOwner: false }, sites: acmeSites }, { reviewLinksAt: sitesAt, sites: true });
  expect(sitesOf(member.host)).toEqual(["Production acme.comDefault", "qa.acme.com"]);
  expect(manageSites(member.host)).toBeUndefined();
  await member.done();
  // Outside the organization, the backend gives no sites.
  const reviewer = await renderSetup({ project: { ...acme, isOwner: false }, sites: null }, { reviewLinksAt: sitesAt, sites: true });
  expect(sitesOf(reviewer.host)).toEqual(["acme.comDefault"]);
  await reviewer.done();
  const none = await renderSetup({ project: { ...acme, reviewUrl: null }, sites: [] }, { reviewLinksAt: sitesAt, sites: true });
  expect(none.host.querySelector('section[aria-label="Sites"]')!.textContent).toBe("SitesManage sitesNone yet.No review address yet, so mention emails can't link to comments.Add the address");
  await none.done();
});

const entry = (address: string, site: boolean, hidden = false): ProjectAddressEntry => ({ address, name: null, hidden, site });

test("an owner's addresses that can't be sites, such as patterns and local ones, wait under More addresses, where each can be removed", async () => {
  const calls: { name: string; args: unknown }[] = [];
  const addressEntries = [entry("https://acme.com", true), entry("https://*-acme.vercel.app", false), entry("http://localhost:5173", false), entry("https://qa.acme.com", true)];
  const setup = await renderSetup({ project: acme, sites: acmeSites, addressEntries, calls }, { reviewLinksAt: sitesAt, addressEdits: true, sites: true });
  const more = setup.button("More addresses (2)")!;
  expect(more.getAttribute("aria-expanded")).toBe("false");
  expect(setup.host.querySelector(".address-rows")).toBeNull();
  await setup.click(more);
  expect(more.getAttribute("aria-expanded")).toBe("true");
  const list = setup.host.querySelector(`[id="${more.getAttribute("aria-controls")}"]`)!;
  expect([...list.querySelectorAll("code")].map((code) => code.textContent)).toEqual(["https://*-acme.vercel.app", "http://localhost:5173"]);
  await setup.click(list.querySelector<HTMLButtonElement>('[aria-label="Remove http://localhost:5173"]')!);
  expect(calls).toEqual([{ name: "removeProjectAddress", args: { projectId: "project", address: "http://localhost:5173" } }]);
  expect(setup.copied).toEqual(["http://localhost:5173 removed"]);
  await setup.done();
  // Only sites on the list: no More addresses.
  const plain = await renderSetup({ project: acme, sites: acmeSites, addresses: ["https://acme.com", "https://qa.acme.com"] }, { reviewLinksAt: sitesAt, addressEdits: true, sites: true });
  expect(plain.host.textContent).not.toContain("More addresses");
  await plain.done();
});

test("a site hidden from Open review isn't under More addresses, where removing it would leave its review links open; the Sites page manages it", async () => {
  const addressEntries = [entry("https://acme.com", true), entry("https://admin.acme.com", true, true), entry("http://localhost:5173", false)];
  const setup = await renderSetup({ project: acme, sites: acmeSites, addressEntries }, { reviewLinksAt: sitesAt, addressEdits: true, sites: true });
  await setup.click(setup.button("More addresses (1)")!);
  expect([...setup.host.querySelectorAll(".address-rows code")].map((code) => code.textContent)).toEqual(["http://localhost:5173"]);
  expect(setup.host.textContent).not.toContain("admin.acme.com");
  await setup.done();
});

test("with a website, owners change the review address in one line under Sites, warned when it is private", async () => {
  const calls: { name: string; args: unknown }[] = [];
  const setup = await renderSetup({ project: { ...acme, reviewUrl: "http://localhost:3000/app" }, sites: acmeSites, calls }, { reviewLinksAt: sitesAt, sites: true });
  const line = setup.host.querySelector('section[aria-label="Sites"] [aria-label="Review address"]')!;
  expect(line.querySelector(".note")!.textContent).toBe("Mention emails open http://localhost:3000/app");
  expect(line.querySelector(".warning")!.textContent).toContain("Only people on this computer or its private network");
  await setup.click(setup.button("Change")!);
  const field = line.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "https://staging.acme.com/app/");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await setup.click(setup.button("Save")!);
  expect(calls).toContainEqual({ name: "setReviewUrl", args: { projectId: "project", reviewUrl: "https://staging.acme.com/app/" } });
  await setup.done();
  // Members see the sites, not the review address to change.
  const member = await renderSetup({ project: { ...acme, isOwner: false }, sites: acmeSites }, { reviewLinksAt: sitesAt, sites: true });
  expect(member.host.querySelector('[aria-label="Review address"]')).toBeNull();
  expect(member.button("Change")).toBeUndefined();
  await member.done();
});

test("with a website but a backend without sites, owners edit the review address and the address list here, since the Sites page can't", async () => {
  const setup = await renderSetup({ project: acme, sites: null, addresses: ["https://acme.com"] }, { reviewLinksAt: sitesAt, addressEdits: true });
  expect(setup.host.querySelector('section[aria-label="Review address"]')!.textContent).toContain("Mention emails open https://acme.com/app/");
  expect(setup.host.querySelector('section[aria-label="Sites"] input[aria-label="Address or pattern to add"]')).not.toBeNull();
  await setup.done();
});

test("without a website, owners still edit the review address and the address list here", async () => {
  const setup = await renderSetup({ project: acme, sites: acmeSites, addresses: ["https://acme.com"] }, { addressEdits: true });
  expect(manageSites(setup.host)).toBeUndefined();
  expect(setup.host.querySelector('section[aria-label="Review address"]')!.textContent).toContain("Mention emails open https://acme.com/app/");
  expect(setup.button("Change")).toBeDefined();
  expect(setup.host.querySelector('section[aria-label="Sites"] input[aria-label="Address or pattern to add"]')).not.toBeNull();
  await setup.done();
});

test("project setup offers Your trackers once the project exists, saying which trackers are connected, where the backend has tickets", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const opened: string[] = [];
  const render = async (trackers: { offered: TicketsConfig; onOpen: () => void } | undefined, accounts: TrackerAccountView[]) => {
    const transport = fakeTransport({ project, threads: [], trackers: { accounts } });
    await act(async () =>
      root.render(
        <TransportContext.Provider value={transport}>
          <Setup
            backLabel="Back to comments"
            reviewer={{ id: "u_dana", name: "Dana", email: "dana@example.com", pictureUrl: null }}
            signedIn
            onSignIn={() => {}}
            configuredProjectId="project"
            browserProjectId={null}
            onUseProject={() => {}}
            onDone={() => {}}
            notify={() => {}}
            {...(trackers === undefined ? {} : { trackers })}
          />
        </TransportContext.Provider>,
      ),
    );
  };
  const offered: TicketsConfig = { trackers: [{ id: "linear", signIn: "oauth" }, { id: "github", signIn: "oauth" }, { id: "jira", signIn: "token" }], threadTickets: true };
  await render({ offered, onOpen: () => opened.push("your trackers") }, []);
  const section = () => host.querySelector('section[aria-label="Your trackers"]');
  expect(section()!.querySelector(".ds-nav-row")!.textContent).toBe("Your trackersNone connected");
  expect(section()!.textContent).toContain("Connect Linear, GitHub Issues, or Jira to turn comments into tickets, as you.");
  await act(async () => section()!.querySelector<HTMLButtonElement>(".ds-nav-row")!.click());
  expect(opened).toEqual(["your trackers"]);
  await render({ offered, onOpen: () => {} }, [{ tracker: "jira", method: "token", accountName: "Dana", site: "acme.atlassian.net", connectedAt: 1, attribution: true }, { tracker: "linear", method: "oauth", accountName: "Dana", site: "Acme", connectedAt: 1, attribution: true }]);
  expect(section()!.querySelector(".ds-nav-row .value")!.textContent).toBe("Linear, Jira");
  // Without tickets on the backend, no row.
  await render(undefined, []);
  expect(section()).toBeNull();
  await act(async () => root.unmount());
  host.remove();
});

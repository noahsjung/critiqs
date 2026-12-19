import { afterEach, describe, expect, test } from "bun:test";
import type { OrganizationSummary, ProjectAddressEntry, ProjectSite, ThreadSummary } from "@critiqs/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  addressToCheck,
  ALL_ORGANIZATIONS,
  ALL_SITES,
  CopyButton,
  existingSite,
  filterWorkspaceProjects,
  formatProjectActivity,
  formatRelativeTime,
  groupProjectsByOrganization,
  LayoutSwitch,
  matchingProjects,
  PASTE_IDLE,
  type PasteProject,
  pasteReducer,
  parseReviewTarget,
  projectPageUrl,
  projectSetupUrl,
  ProjectThumbnail,
  type ReviewLinkLike,
  rowSites,
  shownComments,
  SiteLine,
  siteNames,
  siteRows,
  sitesPageUrl,
  WORKSPACE_TOKENS_CSS,
  WorkspaceProjectItem,
} from "../src/index.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement | null = null;
let root: Root | null = null;

function mount(element: React.ReactElement): HTMLDivElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(element);
  });
  return container;
}

afterEach(() => {
  if (root !== null) {
    act(() => root!.unmount());
    root = null;
  }
  if (container !== null) {
    container.remove();
    container = null;
  }
  localStorage.clear();
});

describe("address helpers", () => {
  test("addressToCheck normalizes public, local, tailnet, and rejects invalid inputs", () => {
    expect(addressToCheck("acme.vercel.app")?.href).toBe("https://acme.vercel.app/");
    expect(addressToCheck("  acme.com/app?x=1 ")?.href).toBe("https://acme.com/app?x=1");
    expect(addressToCheck("localhost:5173")?.href).toBe("http://localhost:5173/");
    expect(addressToCheck("192.168.1.4:3000")?.href).toBe("http://192.168.1.4:3000/");
    expect(addressToCheck("my-box.tail1234.ts.net:8443/app")?.href).toBe("https://my-box.tail1234.ts.net:8443/app");
    expect(addressToCheck("[::1]:3000")?.href).toBe("http://[::1]:3000/");
    for (const invalid of ["", "ftp://acme.com", "https://user:pass@acme.com", "my prototype", "acme .com", "https://acme_proto.com"]) {
      expect(addressToCheck(invalid)).toBeNull();
    }
  });

  test("parseReviewTarget classifies live, local, and insecure URLs", () => {
    expect(parseReviewTarget("acme.example.com/pricing")?.kind).toBe("live");
    expect(parseReviewTarget("localhost:3000")?.kind).toBe("local");
    expect(parseReviewTarget("127.0.0.1:8080")?.kind).toBe("local");
    expect(parseReviewTarget("http://acme.example.com")?.kind).toBe("insecure");
    expect(parseReviewTarget("https://acme.example.com:8443")?.kind).toBe("insecure");
    expect(parseReviewTarget("not a url")).toBeNull();
  });
});

describe("project helpers", () => {
  const orgA: OrganizationSummary = { id: "org-a", name: "Acme", home: true, role: "admin", plan: "Free" };
  const orgB: OrganizationSummary = { id: "org-b", name: "Beta", home: false, role: "member", plan: "Pro" };

  test("matchingProjects matches canonical forms and backend lookups without duplicates", () => {
    const p1 = { _id: "p1", name: "One", reviewUrl: "https://www.acme.example.com/home", isOwner: true, tags: [], createdAt: 1 };
    const p2 = { _id: "p2", name: "Two", reviewUrl: "https://other.example.com", isOwner: false, tags: [], createdAt: 2 };
    const p3 = { _id: "p3", name: "Three", reviewUrl: null, isOwner: true, tags: [], createdAt: 3 };

    const result = matchingProjects(new URL("https://acme.example.com/start"), [p1, p2], {
      status: "choose",
      forms: ["https://acme.example.com", "https://www.acme.example.com"],
      projects: [p1, p3],
    });
    expect(result.map((p) => p._id)).toEqual(["p1", "p3"]);
  });

  test("rowSites prefers primary site, hides unlisted public URLs, and builds menu when >1 site", () => {
    const sites: ProjectSite[] = [
      { origin: "https://staging.example.com", name: "Staging", primary: false, linked: true, installed: false },
      { origin: "https://app.example.com", name: "Production", primary: true, linked: true, installed: true },
    ];
    const multi = rowSites({ reviewUrl: "https://app.example.com/dashboard" }, sites);
    expect(multi.button?.name).toBe("Production");
    expect(multi.button?.url.href).toBe("https://app.example.com/dashboard");
    expect(multi.button?.installed).toBe(true);
    expect(multi.menu.map((s) => s.origin)).toEqual(["https://staging.example.com", "https://app.example.com"]);

    // Public https URL missing from non-null sites list is treated as hidden.
    expect(rowSites({ reviewUrl: "https://hidden.example.com" }, []).button).toBeNull();
    // Local URL still falls back directly.
    expect(rowSites({ reviewUrl: "http://localhost:5173" }, []).button?.url.href).toBe("http://localhost:5173/");
  });

  test("groupProjectsByOrganization preserves org order and appends unassigned projects last", () => {
    const projects = [
      { id: "1", name: "No Org", organization: null },
      { id: "2", name: "Beta App", organization: { id: "org-b", name: "Beta" } },
      { id: "3", name: "Acme App", organization: { id: "org-a", name: "Acme" } },
      { id: "4", name: "External App", organization: { id: "org-x", name: "Extra" } },
    ];
    const groups = groupProjectsByOrganization(projects, [orgA, orgB], "Other projects");
    expect(groups.map((g) => [g.name, g.projects.map((p) => p.id)])).toEqual([
      ["Acme", ["3"]],
      ["Beta", ["2"]],
      ["Extra", ["4"]],
      ["Other projects", ["1"]],
    ]);
  });

  test("filterWorkspaceProjects filters by organization and case-insensitive name/URL", () => {
    const projects = [
      { name: "Checkout", reviewUrl: "https://shop.example.com", organization: { id: "org-a", name: "Acme" } },
      { name: "Admin", reviewUrl: "https://admin.beta.dev", organization: { id: "org-b", name: "Beta" } },
    ];
    expect(filterWorkspaceProjects(projects, { organization: ALL_ORGANIZATIONS, search: "BETA" }).map((p) => p.name)).toEqual(["Admin"]);
    expect(filterWorkspaceProjects(projects, { organization: "org-a", search: "" }).map((p) => p.name)).toEqual(["Checkout"]);
    expect(filterWorkspaceProjects(projects, { organization: "org-a", search: "admin" })).toEqual([]);
  });

  test("pasteReducer transitions through finding, choose, organization, creating, and opening", () => {
    const target = parseReviewTarget("https://app.example.com")!;
    const p1: PasteProject = { _id: "p1", name: "App", reviewUrl: "https://app.example.com", isOwner: true };

    const finding = pasteReducer(PASTE_IDLE, { type: "submit", target, error: "bad" }, { organizations: [orgA, orgB] });
    expect(finding.step).toBe("finding");

    const askOrg = pasteReducer(finding, { type: "matched", matches: [], ask: false }, { organizations: [orgA, orgB] });
    expect(askOrg).toEqual({ step: "organization", target, organizationId: "org-a" });

    const creating = pasteReducer(askOrg, { type: "create" }, { organizations: [orgA, orgB] });
    expect(creating).toEqual({ step: "creating", target, organizationId: "org-a" });

    const opening = pasteReducer(creating, { type: "created", project: p1 }, { organizations: [orgA, orgB] });
    expect(opening).toEqual({ step: "opening", target, project: p1 });

    const p2: PasteProject = { _id: "p2", name: "Other", reviewUrl: "https://other.example.com", isOwner: false };
    const unchecked = pasteReducer(finding, { type: "matched", matches: [p1, p2], ask: false, unchecked: true }, { organizations: [orgA] });
    expect(unchecked.step).toBe("choose");
    expect(pasteReducer(unchecked, { type: "new" }, { organizations: [orgA] })).toEqual(unchecked);
  });

  test("URL builders and activity formatter return expected strings", () => {
    expect(projectPageUrl("a/b")).toBe("/projects/a%2Fb");
    expect(projectSetupUrl("a/b", "https://critiqs.example.com")).toBe("https://critiqs.example.com/setup/a%2Fb");
    expect(sitesPageUrl("a/b")).toBe("/sites/a%2Fb");
    expect(formatProjectActivity(0, 0)).toBe("No open comments");
    expect(formatProjectActivity(3, 0)).toBe("3 open");
    expect(formatProjectActivity(3, 2)).toBe("3 open · 2 unread");
    expect(formatProjectActivity(3, 1, true)).toBe("3+ open · 1+ unread");
  });
});

describe("sites and insights helpers", () => {
  test("siteRows merges equivalent forms, flags hidden default sites, and sorts live links newest first", () => {
    const sites: ProjectSite[] = [];
    const entries: ProjectAddressEntry[] = [
      {
        address: "https://example.com",
        site: true,
        name: "Marketing",
        hidden: true,
        forms: ["https://example.com", "https://www.example.com"],
      },
    ];
    const links: ReviewLinkLike[] = [
      { origin: "https://www.example.com", build: null, createdAt: 10 },
      { origin: "https://example.com", build: null, createdAt: 20 },
      { origin: "https://example.com", build: { fileCount: 2 }, createdAt: 30 },
    ];
    const rows = siteRows({ sites, entries, links, reviewUrl: "https://example.com/about" });
    expect(rows.length).toBe(1);
    expect(rows[0]!.primary).toBe(true);
    expect(rows[0]!.hidden).toBe(true);
    expect(rows[0]!.name).toBe("Marketing");
    expect(rows[0]!.otherForms).toEqual(["https://www.example.com"]);
    expect(rows[0]!.links.map((l) => l.createdAt)).toEqual([20, 10]);
    expect(existingSite(rows, "https://www.example.com/pricing")?.name).toBe("Marketing");
  });

  test("shownComments filters by status, site, and search query newest created first", () => {
    const sites: ProjectSite[] = [
      { origin: "https://one.example.com", name: "One", primary: true, linked: true, forms: ["https://one.example.com"] },
      { origin: "https://two.example.com", name: "Two", primary: false, linked: true, forms: ["https://two.example.com"] },
    ];
    const names = siteNames(sites);
    const makeThread = (id: string, status: "open" | "resolved", url: string, body: string, createdAt: number, tags: string[] = []): ThreadSummary =>
      ({
        _id: id,
        status,
        createdAt,
        lastMessageAt: createdAt,
        messageCount: 1,
        tags,
        anchor: { screen: "Home", evidence: { url } },
        preview: { body, authorName: "Noah" },
      }) as unknown as ThreadSummary;

    const threads = [
      makeThread("t1", "open", "https://one.example.com/a", "Fix header spacing", 100, ["ui"]),
      makeThread("t2", "open", "https://two.example.com/b", "Align footer links", 300, ["copy"]),
      makeThread("t3", "resolved", "https://one.example.com/a", "Header color", 200),
    ];

    expect(shownComments(threads, { status: "open", site: ALL_SITES, search: "" }, names).map((t) => t._id)).toEqual(["t2", "t1"]);
    expect(shownComments(threads, { status: "all", site: "https://one.example.com", search: "header" }, names).map((t) => t._id)).toEqual(["t3", "t1"]);
    expect(shownComments(threads, { status: "open", site: ALL_SITES, search: "UI" }, names).map((t) => t._id)).toEqual(["t1"]);
  });

  test("styles and time formatter exports work standalone", () => {
    expect(WORKSPACE_TOKENS_CSS).toContain("--accent: #0d63f3;");
    expect(WORKSPACE_TOKENS_CSS).toContain(".workspace-row");
    expect(formatRelativeTime(1000, 1000 + 5 * 60_000)).toBe("5m");
  });
});

describe("workspace-ui components", () => {
  test("ProjectThumbnail renders image or falls back to initial on error", () => {
    const el = mount(<ProjectThumbnail name="  beta" image="https://example.com/thumb.png" label="Beta preview" />);
    const img = el.querySelector("img")!;
    expect(img.getAttribute("src")).toBe("https://example.com/thumb.png");
    expect(img.getAttribute("alt")).toBe("Beta preview");

    act(() => {
      img.dispatchEvent(new Event("error"));
    });
    const fallback = el.querySelector("span.workspace-thumb")!;
    expect(fallback.textContent).toBe("B");
    expect(fallback.getAttribute("role")).toBe("img");
    expect(fallback.getAttribute("aria-label")).toBe("Beta preview");
  });

  test("WorkspaceProjectItem renders link or button modes with badges, subtitle, and actions", () => {
    let selected = 0;
    const el = mount(
      <ul>
        <WorkspaceProjectItem
          name="Desktop App"
          selected
          subtitle="localhost:5173 · 2 open"
          badges={<span className="site-default">Local</span>}
          actions={<button type="button">Open</button>}
          onSelect={() => {
            selected++;
          }}
        />
      </ul>,
    );
    const item = el.querySelector("li.workspace-row")!;
    expect(item.getAttribute("data-selected")).toBe("true");
    const button = item.querySelector<HTMLButtonElement>("button.workspace-row-name")!;
    expect(button.getAttribute("aria-current")).toBe("true");
    act(() => {
      button.click();
    });
    expect(selected).toBe(1);
    expect(item.textContent).toContain("Local");
    expect(item.textContent).toContain("localhost:5173 · 2 open");
    expect(item.querySelector(".workspace-row-actions button")?.textContent).toBe("Open");
  });

  test("LayoutSwitch toggles pressed state and calls onChange", () => {
    const changes: string[] = [];
    const el = mount(<LayoutSwitch layout="rows" onChange={(next) => changes.push(next)} />);
    const buttons = el.querySelectorAll("button");
    expect(buttons.length).toBe(2);
    expect(buttons[0]!.getAttribute("aria-pressed")).toBe("true");
    expect(buttons[1]!.getAttribute("aria-pressed")).toBe("false");
    act(() => {
      buttons[1]!.click();
    });
    expect(changes).toEqual(["tiles"]);
  });

  test("CopyButton copies text and updates label, or falls back on rejection", async () => {
    const original = navigator.clipboard;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async () => undefined },
    });
    try {
      let called = 0;
      const el = mount(
        <CopyButton
          text="npm i critiqs"
          label="Copy"
          copiedLabel="Copied"
          onCopied={() => {
            called++;
          }}
        />,
      );
      const button = el.querySelector("button")!;
      await act(async () => {
        button.click();
        await Promise.resolve();
      });
      expect(button.textContent).toContain("Copied");
      expect(button.classList.contains("copied")).toBe(true);
      expect(called).toBe(1);
    } finally {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: original });
    }
  });

  test("SiteLine renders default and installed badges", () => {
    const sites: ProjectSite[] = [
      { origin: "https://app.example.com", name: "App", primary: true, linked: true, installed: true },
      { origin: "https://beta.example.com", name: null, primary: false, linked: true, installed: false },
    ];
    const el = mount(<SiteLine sites={sites} />);
    const text = el.textContent ?? "";
    expect(text).toContain("App");
    expect(text).toContain("Default");
    expect(text).toContain("Installed");
    expect(text).toContain("beta.example.com");
  });
});

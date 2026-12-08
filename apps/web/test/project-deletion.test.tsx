import { describe, expect, test } from "bun:test";
import type { BillingStatus, DeletedProject, WorkspaceProject } from "@critiqs/core";
import { act } from "react";
import { CritiqsRequestError } from "../src/shared.ts";
import { ProjectPage } from "../src/ui/ProjectPage.tsx";
import { SetupPage } from "../src/ui/SetupPage.tsx";
import { Workspace } from "../src/ui/Workspace.tsx";
import { fakeBackend, render } from "./render.tsx";

const DAY_MS = 24 * 60 * 60 * 1000;

function makeProject(overrides: Partial<WorkspaceProject> = {}): WorkspaceProject {
  return {
    _id: "p1",
    name: "Checkout Flow",
    tags: [],
    createdAt: 1_000,
    reviewUrl: "https://checkout.acme.com",
    isOwner: true,
    organization: { id: "o1", name: "Acme", role: "admin" },
    lastActivityAt: null,
    ...overrides,
  };
}

function makeDeleted(overrides: Partial<DeletedProject> = {}): DeletedProject {
  const now = Date.now();
  return {
    _id: "p_del",
    name: "Old Onboarding",
    reviewUrl: "https://old.acme.com",
    organization: { id: "o1", name: "Acme", role: "admin" },
    deletedAt: now - 500,
    deletedBy: "u1",
    deletedByName: "Sam Lee",
    purgeAfter: now + 30 * DAY_MS - 500,
    ...overrides,
  };
}

const FREE_BILLING: BillingStatus = {
  plan: "free",
  canManage: true,
  storageAddOns: 0,
  prices: null,
  plans: {
    free: { label: "Free", limits: [{ metric: "projects", period: "total", max: 1 }] },
    plus: { label: "Plus", limits: [{ metric: "projects", period: "total", max: 10 }] },
    pro: { label: "Pro", limits: [{ metric: "projects", period: "total", max: 50 }] },
  },
  subscription: null,
};

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("Project soft delete & restore UI (approved D1–D7 spec)", () => {
  test("Workspace More menu places Delete project last after a divider for owners only when supported", async () => {
    const ownerProject = makeProject({ _id: "p1", name: "Owner App", isOwner: true });
    const memberProject = makeProject({ _id: "p2", name: "Member App", isOwner: false });

    const backend = fakeBackend({
      workspace: true,
      thumbnails: true,
      customThumbnails: true,
      projectDeletion: true,
      workspaceState: { status: "ready", data: { projects: [ownerProject, memberProject], complete: true } },
    });
    const root = await render(<Workspace />, { backend });

    await click(root.querySelector('button[aria-label="More actions for Owner App"]')!);
    const menu = root.querySelector('[role="menu"]')!;
    const items = [...menu.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent);
    expect(items.at(-1)).toBe("Delete project…");
    expect(menu.querySelector('[role="separator"]')).not.toBeNull();
    expect(menu.querySelectorAll('[role="menuitem"]').item(items.length - 1)?.className).toContain("danger");

    // Non-owner has no More menu (no owner actions).
    expect(root.querySelector('button[aria-label="More actions for Member App"]')).toBeNull();

    // Without backend projectDeletion support, Delete project… is hidden.
    const olderBackend = fakeBackend({
      workspace: true,
      thumbnails: true,
      customThumbnails: true,
      projectDeletion: false,
      workspaceState: { status: "ready", data: { projects: [ownerProject], complete: true } },
    });
    const olderRoot = await render(<Workspace />, { backend: olderBackend });
    await click(olderRoot.querySelector('button[aria-label="More actions for Owner App"]')!);
    const olderItems = [...olderRoot.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent);
    expect(olderItems).not.toContain("Delete project…");
    expect(olderRoot.querySelector('[role="separator"]')).toBeNull();
  });

  test("Delete dialog follows D1–D4 copy, trims surrounding spaces, omits Cloud-only slot and storage bullets on self-hosted, preserves text on error, and shows Undo toast on success", async () => {
    const project = makeProject({ _id: "p1", name: "Checkout Flow", isOwner: true });
    let shouldFail = true;
    const backend = fakeBackend({
      workspace: true,
      projectDeletion: true,
      workspaceState: { status: "ready", data: { projects: [project], complete: true } },
      deleteProject: async () => {
        if (shouldFail) throw new Error("Boom");
        return { deletedAt: Date.now(), purgeAfter: Date.now() + 30 * DAY_MS };
      },
    });
    const root = await render(<Workspace />, { backend });

    await click(root.querySelector('button[aria-label="More actions for Checkout Flow"]')!);
    await click([...root.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent === "Delete project…")!);

    const dialog = root.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute("aria-label")).toBe("Delete Checkout Flow?");
    expect(dialog.textContent).toContain("It goes to Recently deleted.");
    expect(dialog.textContent).toContain("Right away");
    expect(dialog.textContent).toContain("Acme gets its project slot back.");
    expect(dialog.textContent).toContain("Kept for 30 days");
    const keptGroup = [...dialog.querySelectorAll(".delete-dialog-group")].find((group) => group.querySelector(".delete-dialog-label")?.textContent === "Kept for 30 days");
    expect([...(keptGroup?.querySelectorAll("li") ?? [])].map((item) => item.textContent)).toEqual([
      "Comments, replies, captures, mockups, and settings.",
      "Its images still count toward storage until then.",
    ]);
    expect(dialog.textContent).toContain("Admins of Acme get an email about it.");

    const input = dialog.querySelector<HTMLInputElement>("input.field")!;
    const submitBtn = dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submitBtn.disabled).toBe(true);

    // Wrong case keeps button disabled.
    await type(input, "checkout flow");
    expect(submitBtn.disabled).toBe(true);

    // Leading/trailing whitespace is ignored (D4).
    await type(input, "  Checkout Flow  ");
    expect(submitBtn.disabled).toBe(false);

    // Failure keeps dialog open, preserves typed text, and shows fallback error naming project.
    await click(submitBtn);
    expect(root.querySelector('[role="dialog"]')).not.toBeNull();
    expect(input.value).toBe("  Checkout Flow  ");
    expect(dialog.querySelector('[role="alert"]')?.textContent).toBe("Checkout Flow couldn't be deleted. Try again.");

    // Success closes dialog and displays the Undo toast (§3.3).
    shouldFail = false;
    await click(submitBtn);
    expect(root.querySelector('[role="dialog"]')).toBeNull();
    const toast = root.querySelector(".workspace-toast")!;
    expect(toast).not.toBeNull();
    expect(toast.textContent).toContain("Checkout Flow deleted. You can restore it until");
    const undoBtn = toast.querySelector<HTMLButtonElement>(".workspace-toast-undo")!;
    expect(undoBtn.textContent).toBe("Undo");

    // Clicking Undo restores the project and switches toast to "{name} is back."
    await click(undoBtn);
    expect(backend.calls.filter((c) => c.name === "restoreProject")).toEqual([{ name: "restoreProject", args: ["p1"] }]);
    expect(root.querySelector(".workspace-toast")?.textContent).toContain("Checkout Flow is back.");

    // Self-hosted omits the Cloud-only project slot and storage bullets.
    const selfHostedBackend = fakeBackend({
      workspace: true,
      projectDeletion: true,
      selfHosted: true,
      workspaceState: { status: "ready", data: { projects: [project], complete: true } },
    });
    const shRoot = await render(<Workspace />, { backend: selfHostedBackend });
    await click(shRoot.querySelector('button[aria-label="More actions for Checkout Flow"]')!);
    await click([...shRoot.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent === "Delete project…")!);
    const shDialog = shRoot.querySelector('[role="dialog"]')!;
    expect(shDialog.textContent).not.toContain("gets its project slot back");
    expect(shDialog.textContent).not.toContain("Its images still count toward storage until then.");
    const shKeptGroup = [...shDialog.querySelectorAll(".delete-dialog-group")].find((group) => group.querySelector(".delete-dialog-label")?.textContent === "Kept for 30 days");
    expect([...(shKeptGroup?.querySelectorAll("li") ?? [])].map((item) => item.textContent)).toEqual([
      "Comments, replies, captures, mockups, and settings.",
    ]);
  });

  test("ProjectPage More menu and SetupPage bottom section offer Delete project for owners and redirect to /projects", async () => {
    const project = makeProject({ _id: "p1", name: "Insights App", isOwner: true });
    const redirected: string[] = [];
    const savedAssign = window.location.assign;
    window.location.assign = (url: string | URL) => void redirected.push(String(url));
    try {
      const backend = fakeBackend({
        sites: true,
        projectDeletion: true,
        projectState: { status: "ready", data: project },
        projectSites: { p1: [] },
        threads: { p1: { status: "ready", data: [] } },
      });
      const root = await render(<ProjectPage projectId="p1" />, { backend });

      await click(root.querySelector('button[aria-label="More actions for Insights App"]')!);
      expect(root.querySelector('[role="menu"] [role="separator"]')).not.toBeNull();
      await click([...root.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent === "Delete project…")!);

      const dialog = root.querySelector('[role="dialog"]')!;
      await type(dialog.querySelector<HTMLInputElement>("input.field")!, "Insights App");
      await click(dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!);
      expect(redirected).toEqual(["/projects"]);

      // Project setup page (/setup/<id>) shows the bottom Delete project section for owners only.
      const setupId = "k5712345678901234";
      const setupBackend = fakeBackend({
        projectDeletion: true,
        sendSetup: { status: "error", code: "not-found", message: "Not found" },
        projectSetupState: {
          status: "ready",
          data: { projectId: setupId, projectName: "Insights App", address: "https://insights.acme.com", stack: null, installCommands: null, connected: null },
        },
        projectState: { status: "ready", data: { ...project, _id: setupId } },
      });
      const setupRoot = await render(<SetupPage id={setupId} />, { backend: setupBackend });
      const dangerBtn = setupRoot.querySelector<HTMLButtonElement>(".setup-danger button.btn.danger")!;
      expect(dangerBtn).not.toBeNull();
      expect(dangerBtn.textContent).toBe("Delete project");

      // Non-owners do not see the bottom Delete project section on Project setup.
      const memberSetupBackend = fakeBackend({
        projectDeletion: true,
        sendSetup: { status: "error", code: "not-found", message: "Not found" },
        projectSetupState: {
          status: "ready",
          data: { projectId: setupId, projectName: "Insights App", address: "https://insights.acme.com", stack: null, installCommands: null, connected: null },
        },
        projectState: { status: "ready", data: { ...project, _id: setupId, isOwner: false } },
      });
      const memberRoot = await render(<SetupPage id={setupId} />, { backend: memberSetupBackend });
      expect(memberRoot.querySelector(".setup-danger")).toBeNull();
    } finally {
      window.location.assign = savedAssign;
      sessionStorage.clear();
    }
  });

  test("Recently deleted section is collapsible, handles countdown tiers, missing deleter fallback, and D5 limit dialog with See plans", async () => {
    const now = Date.now();
    const calm = makeDeleted({ _id: "p_calm", name: "Alpha", deletedByName: "Sam Lee", deletedAt: now - 500, purgeAfter: now + 30 * DAY_MS - 500 });
    const urgentDays = makeDeleted({ _id: "p_3d", name: "Beta", deletedByName: null, deletedAt: now - 27 * DAY_MS, purgeAfter: now + 2.5 * DAY_MS });
    const lastDay = makeDeleted({ _id: "p_last", name: "Gamma", deletedByName: "Sam Lee", deletedAt: now - 29.5 * DAY_MS, purgeAfter: now + 5 * 60 * 60_000 });
    const expired = makeDeleted({ _id: "p_exp", name: "Gone", deletedByName: "Sam Lee", deletedAt: now - 31 * DAY_MS, purgeAfter: now - 1_000 });

    let failureMode: "limit" | "other" | "none" = "limit";
    const backend = fakeBackend({
      workspace: true,
      projectDeletion: true,
      workspaceState: { status: "ready", data: { projects: [], complete: true } },
      deletedProjectsState: { status: "ready", data: { projects: [calm, urgentDays, lastDay, expired], complete: true } },
      billing: { status: "ready", data: FREE_BILLING },
      upgradeUrl: "https://critiqs.app/plans",
      restoreProject: async (projectId) => {
        if (failureMode === "limit") throw new CritiqsRequestError("limit", "Plan limit reached.");
        if (failureMode === "other") throw new Error("Network hiccup");
        return { _id: projectId, name: calm.name, tags: [], createdAt: 1, reviewUrl: null, isOwner: true };
      },
    });
    const root = await render(<Workspace />, { backend });

    const section = root.querySelector("section.workspace-deleted")!;
    expect(section).not.toBeNull();
    // Expired project is hidden; count reflects only the 3 restorable projects.
    expect(section.querySelector(".workspace-deleted-count")?.textContent).toBe("3");
    expect(section.textContent).not.toContain("Gone");
    expect(section.textContent).toContain("Restore a project within 30 days of deleting it. After that, it's gone for good.");

    // Countdown tiers and missing deleter fallback.
    const rows = [...section.querySelectorAll("li.workspace-row")];
    expect(rows).toHaveLength(3);
    expect(rows[0]!.querySelector(".workspace-thumb.deleted")).not.toBeNull();
    expect(rows[0]!.querySelector(".workspace-row-name.deleted")?.tagName).toBe("SPAN");
    expect(rows[0]!.textContent).toContain("Deleted by Sam Lee on ");
    expect(rows[0]!.querySelector(".deleted-countdown")?.textContent).toBe("30 days left");
    expect(rows[0]!.querySelector(".deleted-countdown")?.className).not.toContain("urgent");

    // Deleter left org -> falls back to "Deleted on <date>" without a name; 3 days left is red urgent.
    expect(rows[1]!.textContent).toContain("Deleted on ");
    expect(rows[1]!.textContent).not.toContain("Deleted by ");
    expect(rows[1]!.querySelector(".deleted-countdown")?.textContent).toBe("3 days left");
    expect(rows[1]!.querySelector(".deleted-countdown")?.className).toContain("urgent");

    // < 24 hours -> "Last day: restore by <time>" in red urgent.
    expect(rows[2]!.querySelector(".deleted-countdown")?.textContent).toContain("Last day: restore by ");
    expect(rows[2]!.querySelector(".deleted-countdown")?.className).toContain("urgent");

    // Collapsible toggle hides and restores list.
    const toggle = section.querySelector<HTMLButtonElement>(".workspace-deleted-toggle")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(section.querySelector("ul.workspace-list")).toBeNull();
    await click(toggle);
    expect(section.querySelector("ul.workspace-list")).not.toBeNull();

    // Restoring when plan is full opens the D5 limit dialog with See plans link.
    const restoreBtn = section.querySelector<HTMLButtonElement>('button[aria-label="Restore Alpha"]')!;
    await click(restoreBtn);
    const limitDialog = root.querySelector('[role="dialog"]')!;
    expect(limitDialog).not.toBeNull();
    expect(limitDialog.textContent).toContain("Restoring Alpha needs a free project slot. Acme's Free plan includes 1, and they're in use.");
    const seePlans = limitDialog.querySelector<HTMLAnchorElement>('a[href="https://critiqs.app/plans"]')!;
    expect(seePlans?.textContent).toBe("See plans");
    await click(limitDialog.querySelector('button[type="button"].btn')!);
    expect(root.querySelector('[role="dialog"]')).toBeNull();

    // Non-limit error shows inline red line under the row.
    failureMode = "other";
    await click(restoreBtn);
    expect(section.querySelector('[role="alert"]')?.textContent).toBe("Alpha couldn't be restored. Try again.");

    // Successful restore clears inline error and shows "{Project name} is back." toast.
    failureMode = "none";
    await click(restoreBtn);
    expect(section.querySelector('[role="alert"]')).toBeNull();
    expect(root.querySelector(".workspace-toast")?.textContent).toContain("Alpha is back.");
  });

  test("Recently deleted section is hidden when there are no restorable projects", async () => {
    const backend = fakeBackend({
      workspace: true,
      projectDeletion: true,
      workspaceState: { status: "ready", data: { projects: [makeProject()], complete: true } },
      deletedProjectsState: { status: "ready", data: { projects: [], complete: true } },
    });
    const root = await render(<Workspace />, { backend });
    expect(root.querySelector("section.workspace-deleted")).toBeNull();
  });

  test("Deleting a project from Workspace moves focus to the neighboring project row instead of body", async () => {
    const first = makeProject({ _id: "p1", name: "Alpha", isOwner: true });
    const second = makeProject({ _id: "p2", name: "Beta", isOwner: true });
    const backend = fakeBackend({
      workspace: true,
      projectDeletion: true,
      workspaceState: { status: "ready", data: { projects: [first, second], complete: true } },
    });
    const root = await render(<Workspace />, { backend });

    await click(root.querySelector('button[aria-label="More actions for Alpha"]')!);
    await click([...root.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent === "Delete project…")!);

    const dialog = root.querySelector('[role="dialog"]')!;
    await type(dialog.querySelector<HTMLInputElement>("input.field")!, "Alpha");
    await click(dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!);

    expect(document.activeElement?.textContent).toBe("Beta");
  });
});

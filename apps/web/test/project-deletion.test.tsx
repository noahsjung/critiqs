import { describe, expect, test } from "bun:test";
import type { DeletedProject, WorkspaceProject } from "@critiqs/core";
import { act } from "react";
import { CritiqsRequestError } from "../src/shared.ts";
import { ProjectPage } from "../src/ui/ProjectPage.tsx";
import { Workspace } from "../src/ui/Workspace.tsx";
import { fakeBackend, render } from "./render.tsx";

const DAY_MS = 24 * 60 * 60 * 1000;

function makeProject(overrides: Partial<WorkspaceProject> = {}): WorkspaceProject {
  return {
    _id: "p1",
    name: "Checkout Prototype",
    tags: [],
    createdAt: 1,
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
    deletedAt: now - 2 * DAY_MS,
    deletedBy: "u1",
    deletedByName: "Sam Lee",
    purgeAfter: now + 28 * DAY_MS,
    ...overrides,
  };
}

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
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("Project soft delete & restore UI", () => {
  test("Workspace More menu shows Delete project only for owners when projectDeletion is supported", async () => {
    const owned = makeProject({ _id: "p1", name: "Owned App", isOwner: true });
    const member = makeProject({ _id: "p2", name: "Team App", isOwner: false });

    const supported = fakeBackend({
      workspace: true,
      projectDeletion: true,
      workspaceState: { status: "ready", data: { projects: [owned, member], complete: true } },
    });
    const root = await render(<Workspace />, { backend: supported });

    // Owner row has More button with Delete project…
    const ownerMore = root.querySelector<HTMLButtonElement>('button[aria-label="More actions for Owned App"]')!;
    expect(ownerMore).not.toBeNull();
    await click(ownerMore);
    const items = [...root.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent);
    expect(items).toContain("Delete project…");

    // Non-owner row has no More menu (no owner actions).
    expect(root.querySelector('button[aria-label="More actions for Team App"]')).toBeNull();

    // Backend without projectDeletion hides the delete menu item.
    const unsupported = fakeBackend({
      workspace: true,
      projectDeletion: false,
      customThumbnails: true,
      workspaceState: { status: "ready", data: { projects: [owned], complete: true } },
    });
    const root2 = await render(<Workspace />, { backend: unsupported });
    await click(root2.querySelector('button[aria-label="More actions for Owned App"]')!);
    const items2 = [...root2.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent);
    expect(items2).not.toContain("Delete project…");
  });

  test("Delete project confirmation dialog requires typing the exact project name and preserves text on error", async () => {
    const project = makeProject({ _id: "p1", name: "Checkout Prototype" });
    let shouldFail = true;
    const backend = fakeBackend({
      workspace: true,
      projectDeletion: true,
      workspaceState: { status: "ready", data: { projects: [project], complete: true } },
      deleteProject: async () => {
        if (shouldFail) throw new CritiqsRequestError("forbidden", "Only the project's owners can delete it.");
        return { deletedAt: Date.now(), purgeAfter: Date.now() + 30 * DAY_MS };
      },
    });
    const root = await render(<Workspace />, { backend });

    await click(root.querySelector('button[aria-label="More actions for Checkout Prototype"]')!);
    const deleteMenuItem = [...root.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent === "Delete project…")!;
    await click(deleteMenuItem);

    const dialog = root.querySelector('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain("hidden immediately");
    expect(dialog.textContent).toContain("30 days");
    expect(dialog.textContent).toContain("project slot is freed");
    expect(dialog.textContent).toContain("notified by email");

    const input = dialog.querySelector<HTMLInputElement>("input.field")!;
    const submitBtn = dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submitBtn.disabled).toBe(true);

    // Partial or wrong-case name keeps Delete project disabled.
    await type(input, "checkout prototype");
    expect(submitBtn.disabled).toBe(true);
    await type(input, "Checkout Prototype ");
    expect(submitBtn.disabled).toBe(true);

    // Exact match enables Delete project.
    await type(input, "Checkout Prototype");
    expect(submitBtn.disabled).toBe(false);

    // Failed request displays error and preserves typed text.
    await click(submitBtn);
    expect(backend.calls.filter((c) => c.name === "deleteProject")).toEqual([{ name: "deleteProject", args: ["p1"] }]);
    expect(dialog.querySelector('[role="alert"]')?.textContent).toBe("Only the project's owners can delete it.");
    expect(input.value).toBe("Checkout Prototype");
    expect(root.querySelector('[role="dialog"]')).not.toBeNull();

    // Succeeding closes the dialog.
    shouldFail = false;
    await click(submitBtn);
    expect(root.querySelector('[role="dialog"]')).toBeNull();
  });

  test("ProjectPage More menu offers Delete project for owners and opens the confirmation dialog", async () => {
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
      const deleteMenuItem = [...root.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent === "Delete project…")!;
      expect(deleteMenuItem).not.toBeUndefined();
      await click(deleteMenuItem);

      const dialog = root.querySelector('[role="dialog"]')!;
      const input = dialog.querySelector<HTMLInputElement>("input.field")!;
      const submitBtn = dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      await type(input, "Insights App");
      await click(submitBtn);

      expect(backend.calls.filter((c) => c.name === "deleteProject")).toEqual([{ name: "deleteProject", args: ["p1"] }]);
      expect(redirected).toEqual(["/projects"]);
    } finally {
      window.location.assign = savedAssign;
    }
  });

  test("Recently deleted section lists restorable projects, restores on click, and surfaces quota limit errors", async () => {
    const now = Date.now();
    const deleted = makeDeleted({
      _id: "p_del",
      name: "Old Onboarding",
      deletedByName: "Sam Lee",
      deletedAt: now - 500,
      purgeAfter: now + 30 * DAY_MS - 500,
    });
    let limitError = true;
    const backend = fakeBackend({
      workspace: true,
      projectDeletion: true,
      workspaceState: { status: "ready", data: { projects: [], complete: true } },
      deletedProjectsState: { status: "ready", data: { projects: [deleted], complete: true } },
      restoreProject: async (projectId) => {
        if (limitError) {
          throw new CritiqsRequestError("limit", "Your organization has reached the Free plan's limit of 1 project. An admin of the organization can upgrade the plan.");
        }
        return { _id: projectId, name: deleted.name, tags: [], createdAt: 1, reviewUrl: null, isOwner: true };
      },
    });
    const root = await render(<Workspace />, { backend });

    const section = root.querySelector("section.workspace-deleted")!;
    expect(section).not.toBeNull();
    expect(section.textContent).toContain("Recently deleted");
    expect(section.textContent).toContain("Old Onboarding");
    expect(section.textContent).toContain("Deleted by Sam Lee");
    expect(section.textContent).toContain("30 days left");

    const restoreBtn = section.querySelector<HTMLButtonElement>('button[aria-label="Restore Old Onboarding"]')!;
    await click(restoreBtn);
    expect(backend.calls.filter((c) => c.name === "restoreProject")).toEqual([{ name: "restoreProject", args: ["p_del"] }]);
    expect(section.querySelector('[role="alert"]')?.textContent).toContain("Free plan's limit of 1 project");

    // Retrying once quota is available clears the error and succeeds.
    limitError = false;
    await click(restoreBtn);
    expect(section.querySelector('[role="alert"]')).toBeNull();
    expect(backend.calls.filter((c) => c.name === "restoreProject")).toHaveLength(2);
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
    const deleteMenuItem = [...root.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent === "Delete project…")!;
    await click(deleteMenuItem);

    const dialog = root.querySelector('[role="dialog"]')!;
    await type(dialog.querySelector<HTMLInputElement>("input.field")!, "Alpha");
    await click(dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!);

    expect(document.activeElement?.textContent).toBe("Beta");
  });
});

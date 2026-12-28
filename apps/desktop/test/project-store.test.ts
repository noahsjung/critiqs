import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectStore } from "../src/main/project-store.ts";
import type { ProjectStoreState } from "../src/shared/types.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "critiqs-project-store-"));
  tempDirs.push(dir);
  return dir;
}

describe("ProjectStore", () => {
  test("sanitizes corrupted or out-of-range persisted JSON on load", () => {
    const dir = makeTempDir();
    writeFileSync(
      join(dir, "projects.json"),
      JSON.stringify({
        links: {
          proj_1: {
            projectId: "proj_1",
            localFolderPath: "  /repo  ",
            devCommand: "bun dev",
            previewUrl: "javascript:alert(1)",
            framework: "not-a-framework",
            doctorStatus: "bogus",
            updatedAt: 100,
          },
          __proto__: { projectId: "__proto__", framework: "vite" },
        },
        localProjects: [
          {
            id: "p_0123456789abcdef0123456789abcdef",
            name: "Local Demo",
            previewUrl: "http://localhost:3000",
            localFolderPath: "/local",
            devCommand: null,
            framework: "nextjs",
            doctorStatus: "healthy",
            createdAt: 50,
            lastActivityAt: null,
            openCount: -3,
            unreadCount: 2.9,
          },
          { id: "p_0123456789abcdef0123456789abcdef", name: "Duplicate" },
          { id: "missing-name" },
        ],
        settings: {
          allowSelfSignedLocal: "yes",
          lastSelectedProjectId: "proj_1",
          lastPreviewUrl: "file:///etc/passwd",
          sidebarWidth: 999,
        },
      }),
    );

    const store = new ProjectStore(dir);
    expect(store.getState()).toEqual({
      links: {
        proj_1: {
          projectId: "proj_1",
          localFolderPath: "/repo",
          devCommand: "bun dev",
          previewUrl: null,
          framework: "unknown",
          doctorStatus: "unknown",
          updatedAt: 100,
        },
      },
      localProjects: [
        {
          id: "p_0123456789abcdef0123456789abcdef",
          name: "Local Demo",
          previewUrl: "http://localhost:3000/",
          localFolderPath: "/local",
          devCommand: null,
          framework: "nextjs",
          doctorStatus: "healthy",
          createdAt: 50,
          lastActivityAt: null,
          openCount: 0,
          unreadCount: 2,
        },
      ],
      settings: {
        allowSelfSignedLocal: false,
        lastSelectedProjectId: "proj_1",
        lastPreviewUrl: null,
        sidebarWidth: 520,
      },
    });
  });

  test("falls back to default state on invalid JSON", () => {
    const dir = makeTempDir();
    writeFileSync(join(dir, "projects.json"), "{broken");
    const store = new ProjectStore(dir);
    expect(store.getState()).toEqual({
      links: {},
      localProjects: [],
      settings: {
        allowSelfSignedLocal: false,
        lastSelectedProjectId: null,
        lastPreviewUrl: null,
        sidebarWidth: 280,
      },
    });
  });

  test("persists links, settings, and local project metadata atomically with mode 0600 and emits changes", () => {
    const dir = makeTempDir();
    const store = new ProjectStore(dir);
    const events: ProjectStoreState[] = [];
    const unsubscribe = store.onChange((snapshot) => events.push(snapshot));

    const link = store.upsertLink({
      projectId: "proj_abc",
      localFolderPath: "/work/app",
      previewUrl: "http://localhost:5173",
      framework: "vite",
      doctorStatus: "healthy",
    });
    expect(link.previewUrl).toBe("http://localhost:5173/");
    expect(statSync(join(dir, "projects.json")).mode & 0o777).toBe(0o600);

    const updatedSettings = store.updateSettings({ sidebarWidth: 100, allowSelfSignedLocal: true });
    expect(updatedSettings.sidebarWidth).toBe(220);
    expect(updatedSettings.allowSelfSignedLocal).toBe(true);

    store.addLocalProjectMeta({
      id: "p_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      name: "Sandbox",
      previewUrl: "http://127.0.0.1:4321",
      localFolderPath: null,
      devCommand: "bun dev",
      framework: "astro",
      doctorStatus: "warning",
      createdAt: 1000,
      lastActivityAt: null,
      openCount: 0,
      unreadCount: 0,
    });
    expect(store.listLocalProjects()).toHaveLength(1);

    // Reload from disk.
    const reloaded = new ProjectStore(dir);
    expect(reloaded.getState().links.proj_abc?.framework).toBe("vite");
    expect(reloaded.getState().settings.sidebarWidth).toBe(220);
    expect(reloaded.listLocalProjects()[0]?.name).toBe("Sandbox");

    store.removeLink("proj_abc");
    store.removeLocalProjectMeta("p_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(store.getState().links).toEqual({});
    expect(store.listLocalProjects()).toEqual([]);
    expect(events.length).toBe(5);

    unsubscribe();
    store.updateSettings({ sidebarWidth: 340 });
    expect(events.length).toBe(5);
  });
});

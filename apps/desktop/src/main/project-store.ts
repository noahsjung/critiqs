import { encodeBase64Url } from "@critiqs/core";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  DesktopSettings,
  DoctorStatus,
  LocalProjectLink,
  LocalSqliteProject,
  ProjectFramework,
  ProjectStoreState,
  UpsertProjectLinkInput,
} from "../shared/types.ts";

const MIN_SIDEBAR_WIDTH = 220;
const MAX_SIDEBAR_WIDTH = 520;
const DEFAULT_SIDEBAR_WIDTH = 280;
const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const VALID_FRAMEWORKS = new Set<ProjectFramework>([
  "nextjs",
  "vite",
  "react",
  "vue",
  "nuxt",
  "svelte",
  "angular",
  "astro",
  "solid",
  "rails",
  "django",
  "flask",
  "html",
  "unknown",
]);

const VALID_DOCTOR_STATUSES = new Set<DoctorStatus>(["unknown", "healthy", "warning", "error"]);

const DEFAULT_SETTINGS: DesktopSettings = {
  allowSelfSignedLocal: false,
  lastSelectedProjectId: null,
  lastPreviewUrl: null,
  sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeNullableString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function sanitizeProjectId(value: unknown): string | null {
  const trimmed = sanitizeNullableString(value);
  if (trimmed === null || RESERVED_KEYS.has(trimmed)) return null;
  return trimmed;
}

function sanitizeHttpUrl(value: unknown): string | null {
  const trimmed = sanitizeNullableString(value);
  if (trimmed === null) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username !== "" || parsed.password !== "") return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function sanitizeFramework(value: unknown): ProjectFramework {
  return typeof value === "string" && VALID_FRAMEWORKS.has(value as ProjectFramework) ? (value as ProjectFramework) : "unknown";
}

function sanitizeDoctorStatus(value: unknown): DoctorStatus {
  return typeof value === "string" && VALID_DOCTOR_STATUSES.has(value as DoctorStatus) ? (value as DoctorStatus) : "unknown";
}

function sanitizeSidebarWidth(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_SIDEBAR_WIDTH;
  return Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, Math.round(value)));
}

function sanitizeNonNegativeInt(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return 0;
  return Math.floor(value);
}

function sanitizeTimestamp(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return fallback;
  return value;
}

function sanitizeLink(projectId: string, raw: unknown): LocalProjectLink | null {
  if (!isRecord(raw)) return null;
  const safeId = sanitizeProjectId(projectId);
  if (safeId === null) return null;
  return {
    projectId: safeId,
    localFolderPath: sanitizeNullableString(raw.localFolderPath),
    devCommand: sanitizeNullableString(raw.devCommand),
    previewUrl: sanitizeHttpUrl(raw.previewUrl),
    framework: sanitizeFramework(raw.framework),
    doctorStatus: sanitizeDoctorStatus(raw.doctorStatus),
    updatedAt: sanitizeTimestamp(raw.updatedAt, 0),
  };
}

function sanitizeLocalProject(raw: unknown): LocalSqliteProject | null {
  if (!isRecord(raw)) return null;
  const id = sanitizeProjectId(raw.id);
  const name = sanitizeNullableString(raw.name);
  if (id === null || name === null) return null;
  return {
    id,
    name,
    previewUrl: sanitizeHttpUrl(raw.previewUrl),
    localFolderPath: sanitizeNullableString(raw.localFolderPath),
    devCommand: sanitizeNullableString(raw.devCommand),
    framework: sanitizeFramework(raw.framework),
    doctorStatus: sanitizeDoctorStatus(raw.doctorStatus),
    createdAt: sanitizeTimestamp(raw.createdAt, 0),
    lastActivityAt:
      typeof raw.lastActivityAt === "number" && Number.isFinite(raw.lastActivityAt) && raw.lastActivityAt >= 0 ? raw.lastActivityAt : null,
    openCount: sanitizeNonNegativeInt(raw.openCount),
    unreadCount: sanitizeNonNegativeInt(raw.unreadCount),
  };
}

function sanitizeSettings(raw: unknown): DesktopSettings {
  if (!isRecord(raw)) return { ...DEFAULT_SETTINGS };
  return {
    allowSelfSignedLocal: raw.allowSelfSignedLocal === true,
    lastSelectedProjectId: sanitizeProjectId(raw.lastSelectedProjectId),
    lastPreviewUrl: sanitizeHttpUrl(raw.lastPreviewUrl),
    sidebarWidth: sanitizeSidebarWidth(raw.sidebarWidth),
  };
}

function sanitizeState(raw: unknown): ProjectStoreState {
  if (!isRecord(raw)) {
    return { links: {}, localProjects: [], settings: { ...DEFAULT_SETTINGS } };
  }
  const links: Record<string, LocalProjectLink> = {};
  if (isRecord(raw.links)) {
    for (const [key, value] of Object.entries(raw.links)) {
      const sanitized = sanitizeLink(key, value);
      if (sanitized !== null) links[sanitized.projectId] = sanitized;
    }
  }
  const seenLocalIds = new Set<string>();
  const localProjects: LocalSqliteProject[] = [];
  if (Array.isArray(raw.localProjects)) {
    for (const entry of raw.localProjects) {
      const sanitized = sanitizeLocalProject(entry);
      if (sanitized === null || seenLocalIds.has(sanitized.id)) continue;
      seenLocalIds.add(sanitized.id);
      localProjects.push(sanitized);
    }
  }
  return {
    links,
    localProjects,
    settings: sanitizeSettings(raw.settings),
  };
}

function cloneState(state: ProjectStoreState): ProjectStoreState {
  const links: Record<string, LocalProjectLink> = {};
  for (const [key, link] of Object.entries(state.links)) {
    links[key] = { ...link };
  }
  return {
    links,
    localProjects: state.localProjects.map((project) => ({ ...project })),
    settings: { ...state.settings },
  };
}

function atomicWriteJson(filePath: string, value: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const suffix = encodeBase64Url(crypto.getRandomValues(new Uint8Array(6)));
  const tempPath = `${filePath}.${process.pid}.${suffix}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  chmodSync(tempPath, 0o600);
  renameSync(tempPath, filePath);
}

/** Persists local project folder links, SQLite project metadata, and desktop preferences atomically with strict sanitization. */
export class ProjectStore {
  private readonly filePath: string;
  private state: ProjectStoreState;
  private readonly listeners = new Set<(state: ProjectStoreState) => void>();

  constructor(userDataDir: string) {
    this.filePath = join(userDataDir, "projects.json");
    this.state = this.load();
  }

  private load(): ProjectStoreState {
    try {
      const text = readFileSync(this.filePath, "utf8");
      return sanitizeState(JSON.parse(text));
    } catch {
      return { links: {}, localProjects: [], settings: { ...DEFAULT_SETTINGS } };
    }
  }

  private persistAndEmit(): void {
    atomicWriteJson(this.filePath, this.state);
    const snapshot = cloneState(this.state);
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  getState(): ProjectStoreState {
    return cloneState(this.state);
  }

  upsertLink(input: UpsertProjectLinkInput): LocalProjectLink {
    const projectId = sanitizeProjectId(input.projectId);
    if (projectId === null) {
      throw new Error("Invalid projectId.");
    }
    const existing = this.state.links[projectId];
    const next: LocalProjectLink = {
      projectId,
      localFolderPath:
        input.localFolderPath !== undefined ? sanitizeNullableString(input.localFolderPath) : (existing?.localFolderPath ?? null),
      devCommand: input.devCommand !== undefined ? sanitizeNullableString(input.devCommand) : (existing?.devCommand ?? null),
      previewUrl: input.previewUrl !== undefined ? sanitizeHttpUrl(input.previewUrl) : (existing?.previewUrl ?? null),
      framework: input.framework !== undefined ? sanitizeFramework(input.framework) : (existing?.framework ?? "unknown"),
      doctorStatus: input.doctorStatus !== undefined ? sanitizeDoctorStatus(input.doctorStatus) : (existing?.doctorStatus ?? "unknown"),
      updatedAt: Date.now(),
    };
    this.state.links[projectId] = next;
    this.persistAndEmit();
    return { ...next };
  }

  removeLink(projectId: string): void {
    const safeId = sanitizeProjectId(projectId);
    if (safeId === null || !(safeId in this.state.links)) return;
    delete this.state.links[safeId];
    this.persistAndEmit();
  }

  updateSettings(patch: Partial<DesktopSettings>): DesktopSettings {
    const next: DesktopSettings = {
      allowSelfSignedLocal:
        patch.allowSelfSignedLocal !== undefined ? patch.allowSelfSignedLocal === true : this.state.settings.allowSelfSignedLocal,
      lastSelectedProjectId:
        patch.lastSelectedProjectId !== undefined
          ? sanitizeProjectId(patch.lastSelectedProjectId)
          : this.state.settings.lastSelectedProjectId,
      lastPreviewUrl:
        patch.lastPreviewUrl !== undefined ? sanitizeHttpUrl(patch.lastPreviewUrl) : this.state.settings.lastPreviewUrl,
      sidebarWidth: patch.sidebarWidth !== undefined ? sanitizeSidebarWidth(patch.sidebarWidth) : this.state.settings.sidebarWidth,
    };
    this.state.settings = next;
    this.persistAndEmit();
    return { ...next };
  }

  listLocalProjects(): LocalSqliteProject[] {
    return this.state.localProjects.map((project) => ({ ...project }));
  }

  addLocalProjectMeta(project: LocalSqliteProject): LocalSqliteProject {
    const sanitized = sanitizeLocalProject(project);
    if (sanitized === null) {
      throw new Error("Invalid local project metadata.");
    }
    const index = this.state.localProjects.findIndex((entry) => entry.id === sanitized.id);
    if (index === -1) {
      this.state.localProjects.push(sanitized);
    } else {
      this.state.localProjects[index] = sanitized;
    }
    this.persistAndEmit();
    return { ...sanitized };
  }

  removeLocalProjectMeta(projectId: string): void {
    const safeId = sanitizeProjectId(projectId);
    if (safeId === null) return;
    const before = this.state.localProjects.length;
    this.state.localProjects = this.state.localProjects.filter((entry) => entry.id !== safeId);
    if (this.state.localProjects.length !== before) {
      this.persistAndEmit();
    }
  }

  onChange(listener: (state: ProjectStoreState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

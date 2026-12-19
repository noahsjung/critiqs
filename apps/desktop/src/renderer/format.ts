import type { ProjectFramework, UnifiedProject } from "../shared/types.ts";

/** Returns the trailing directory name for a POSIX or Windows folder path. */
export function folderBasename(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  if (trimmed === "") return path;
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

/** Formats a remaining duration in milliseconds as `m:ss`. */
export function formatCountdown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/** Returns the project's preferred URL for opening inside the embedded preview. */
export function projectDisplayUrl(project: Pick<UnifiedProject, "previewUrl" | "reviewUrl">): string | null {
  const preview = project.previewUrl?.trim();
  if (preview) return preview;
  const review = project.reviewUrl?.trim();
  return review ? review : null;
}

/** True only for `https://` URLs targeting loopback, `*.localhost`, or `*.local`. */
export function isLocalHttpsUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1") return true;
  if (host.endsWith(".localhost") && host.length > ".localhost".length) return true;
  if (host.endsWith(".local") && host.length > ".local".length) return true;
  return false;
}

export const FRAMEWORK_OPTIONS: readonly { id: ProjectFramework; label: string }[] = [
  { id: "unknown", label: "Auto-detect" },
  { id: "nextjs", label: "Next.js" },
  { id: "vite", label: "Vite" },
  { id: "react", label: "React" },
  { id: "vue", label: "Vue" },
  { id: "nuxt", label: "Nuxt" },
  { id: "svelte", label: "Svelte" },
  { id: "angular", label: "Angular" },
  { id: "astro", label: "Astro" },
  { id: "solid", label: "Solid" },
  { id: "rails", label: "Rails" },
  { id: "django", label: "Django" },
  { id: "flask", label: "Flask" },
  { id: "html", label: "Static HTML" },
] as const;

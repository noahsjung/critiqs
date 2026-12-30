import type { ProjectInviteRecord } from "./store.ts";

export const PROJECT_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Upgrading must not give existing invitations another week. */
export function projectInviteExpiresAt(invite: Pick<ProjectInviteRecord, "createdAt" | "expiresAt">): number {
  return invite.expiresAt ?? invite.createdAt + PROJECT_INVITE_TTL_MS;
}

import { frameHostHash } from "@critiqs/server/review-links";
import { api } from "../convex/_generated/api";
import { reviewer, setup } from "./harness";

export const REVIEW_PROXY_SECRET = "proxy-secret-for-tests-0123456789abcdefghij";

export const REVIEW_PROXY_ENV: Record<string, string> = {
  CRITIQS_REVIEW_PROXY_URL: "http://review.localhost:5260",
  CRITIQS_PROXY_SECRET: REVIEW_PROXY_SECRET,
  CRITIQS_WEB_URL: "https://critiqs.example",
  CONVEX_SITE_URL: "https://test.convex.site",
  CRITIQS_AUTH_ISSUER: "https://test.convex.site",
};

/**
 * Applies `overrides` and deletes `cleared` from `process.env`, returning a
 * self-contained restore function with no module-level state.
 */
export function applyTestEnv(
  overrides: Record<string, string> = {},
  cleared: readonly string[] = [],
): () => void {
  const saved = new Map<string, string | undefined>();
  for (const name of [...Object.keys(overrides), ...cleared]) {
    if (!saved.has(name)) saved.set(name, process.env[name]);
  }
  Object.assign(process.env, overrides);
  for (const name of cleared) delete process.env[name];
  return () => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}

/** What an attempt came to: its value, or its refusal's message. */
export async function outcomeMessage<T>(work: Promise<T>): Promise<T | string> {
  try {
    return await work;
  } catch (error) {
    const data = (error as { data?: { message?: string } }).data;
    return data?.message ?? (error as Error).message;
  }
}

/** What an access check came to: `"allowed"`, or its refusal's message. */
export async function accessOutcome(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return "allowed";
  } catch (error) {
    const data = (error as { data?: { message?: string } }).data;
    return data?.message ?? (error as Error).message;
  }
}

/** Error code from a rejected Convex call, or `null` when it resolved. */
export async function errorCode(work: Promise<unknown>): Promise<string | null> {
  try {
    await work;
    return null;
  } catch (error) {
    return (error as { data?: { code?: string } }).data?.code ?? "error";
  }
}

export function frameLabelOf(originOrLabel: string): string {
  return originOrLabel.includes("://") ? new URL(originOrLabel).hostname.split(".")[0]! : originOrLabel;
}

type Deployment = ReturnType<typeof setup>;

export async function openLease(who: Deployment | ReturnType<Deployment["withIdentity"]>, key: string) {
  const opened = await who.mutation(api.reviewLinks.open, { key });
  if (opened.kind !== "ready") throw new Error(`Expected a ready link, got ${opened.kind}`);
  return { ...opened, label: new URL(opened.entry.origin).hostname.split(".")[0]! };
}

/** Asks the backend what a frame host stands for, as the review proxy does. */
export async function resolveFrameHost(
  t: ReturnType<typeof setup>,
  labelOrOrigin: string,
  secret: string | null = REVIEW_PROXY_SECRET,
) {
  const response = await t.fetch("/internal/review/v1/resolve", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(secret === null ? {} : { Authorization: `Bearer ${secret}` }),
    },
    body: JSON.stringify({ hostHash: await frameHostHash(frameLabelOf(labelOrOrigin)) }),
  });
  return {
    status: response.status,
    body: await response.text(),
    cache: response.headers.get("Cache-Control"),
  };
}

export interface ReviewTeamOptions {
  projectName?: string;
  reviewUrl?: string;
  reviewAccess?: "anyone" | "organization";
  limits?: boolean;
}

/**
 * Dana owns a project; Riley joined Dana's organization as a member (not an owner);
 * Lee is signed in outside the organization; `anonymous` is signed out.
 */
export async function setupReviewTeam(options: ReviewTeamOptions = {}) {
  const t = setup(options.limits === undefined ? {} : { limits: options.limits });
  const dana = t.withIdentity(reviewer("Dana"));
  const riley = t.withIdentity(reviewer("Riley"));
  const lee = t.withIdentity(reviewer("Lee"));
  const projectId = await dana.mutation(api.projects.create, {
    name: options.projectName ?? "Pilot",
    ...(options.reviewUrl === undefined ? {} : { reviewUrl: options.reviewUrl }),
    ...(options.reviewAccess === undefined ? {} : { reviewAccess: options.reviewAccess }),
  });
  const [organization] = await dana.query(api.organizations.mine, {});
  await dana.mutation(api.organizations.invite, {
    organizationId: organization!.id,
    email: "riley@example.com",
    role: "member",
  });
  await riley.mutation(api.users.sync, {});
  await lee.mutation(api.users.sync, {});
  return { t, dana, riley, lee, anonymous: t, projectId, organizationId: organization!.id };
}

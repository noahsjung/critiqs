import { encryptToken, trackerTokenBinding } from "../src/ai/secrets.ts";
import { CritiqsError } from "../src/errors.ts";
import * as ops from "../src/operations.ts";
import {
  claimTokenRefresh,
  finishTokenRefresh,
  saveTrackerAccount,
  type TicketsDeployment,
  type TokenRead,
  type TokenUse,
  trackerAccessToken,
} from "../src/tickets/accounts.ts";
import type { Identity, Store } from "../src/store.ts";
import type { ContractBackend } from "./contract.ts";
import { NO_GITHUB } from "./github-standin.ts";
import { NO_JIRA } from "./jira-standin.ts";

export const TICKET_TEST_KEY = "operator-encryption-key-".padEnd(48, "x");

export const LINEAR_TEST_DEPLOYMENT: TicketsDeployment = {
  encryptionKey: TICKET_TEST_KEY,
  linear: null,
  linearWebhookSecret: null,
  linearApiUrl: "https://linear.test",
  linearAppUrl: "https://linear.test",
  ...NO_GITHUB,
  ...NO_JIRA,
};

export function ticketsStore(store: Store) {
  if (store.tickets === undefined) throw new Error("This backend doesn't store tickets.");
  return store.tickets;
}

export async function expectRefusal(promise: Promise<unknown>): Promise<CritiqsError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof CritiqsError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

export function refusalInfo(call: Promise<unknown>): Promise<{ code?: string; message?: string } | null> {
  return call.then(
    () => null,
    (error: { code?: string; message?: string }) => ({ code: error.code, message: error.message }),
  );
}

export async function joinOrganization(backend: ContractBackend, who: Identity, organizationId: string, role: "admin" | "member") {
  await backend.run(async (store) => {
    const user = await ops.requireUser(store, who);
    await store.memberships.insert({ organizationId, userId: user._id, role, createdAt: Date.now() });
  });
}

export async function userIdOf(backend: ContractBackend, who: Identity): Promise<string> {
  const user = await backend.run((store) => store.users.byToken(who.tokenIdentifier));
  if (user === null) throw new Error(`${who.name} has no user record`);
  return user._id;
}

export async function connectLinearAccount(
  backend: ContractBackend,
  who: Identity,
  options: { attribution?: boolean; accountId?: string; key?: string } = {},
) {
  const { attribution = true, accountId, key = `lin_api_${who.name!.toLowerCase()}` } = options;
  await backend.run((store) => ops.requireUser(store, who));
  const id = await userIdOf(backend, who);
  const access = await encryptToken(TICKET_TEST_KEY, trackerTokenBinding("linear", id), key);
  await backend.run((store) =>
    saveTrackerAccount(
      store,
      id,
      {
        tracker: "linear",
        method: "token",
        identity: { accountId: accountId ?? `u-${id}`, accountName: who.name!, emails: [], site: { id: "org-1", name: "Acme" } },
        access,
        refresh: null,
        expiresAt: null,
      },
      1_000,
    ),
  );
  if (!attribution) {
    const account = await backend.run((store) => ticketsStore(store).accounts.find(id, "linear"));
    await backend.run((store) => ticketsStore(store).accounts.patch(account!._id, { attribution: false }));
  }
}

/** Per-suite sequential UUID v4 generator with no module-level shared state. */
export function createSequentialIds(prefix = "6f1c2b9a-3d4e-4f50-8a1b"): () => string {
  let ids = 0;
  return () => `${prefix}-${String(++ids).padStart(12, "0")}`;
}

/** Reads a person's decrypted Linear token through the backend's token refresh claim/finish steps. */
export function linearTokens(
  backend: ContractBackend,
  options: { who?: Identity | null; claimUse?: TokenUse; deployment?: TicketsDeployment } = {},
) {
  const { who, claimUse, deployment = LINEAR_TEST_DEPLOYMENT } = options;
  return ({ userId: id, accountId }: { userId: string; accountId: string }, use: TokenRead = { by: "person" }) =>
    trackerAccessToken(
      {
        claim: (leaseId, asked) =>
          backend.run((store) =>
            claimTokenRefresh(
              store,
              { userId: id, tracker: "linear", accountId, leaseId, use: claimUse ?? asked },
              1_000,
              ...(who === undefined ? [] : [who]),
            ),
          ),
        finish: (leaseId, refreshed) =>
          backend.run((store) => finishTokenRefresh(store, { userId: id, tracker: "linear", leaseId, tokens: refreshed }, 1_000)),
        sleep: async () => undefined,
        now: () => 1_000,
        leaseId: () => "lease",
      },
      deployment,
      { userId: id, tracker: "linear", accountId, use },
    );
}

import type { ReviewAccess } from "@critiqs/core";
import type { Store } from "./store.ts";

// What Critiqs's HTTP server (`createCritiqsHandler`) needs from its database,
// beyond Critiqs's store: transactions, uploaded files, the revision clients
// poll, and the records only this server keeps for its own sign-in. SQLite
// (`SqliteStore`) and Postgres (`PostgresStore`) both provide it, so the
// handler never assumes which one it talks to.

/** An uploaded file's bytes and the type it was uploaded with. */
export interface StoredFile {
  data: Uint8Array;
  contentType: string | null;
}

/** A sign-in through Critiqs's own email codes, from its start until a session replaces it. */
export interface SignInAttempt {
  /** Hash of the key in the sign-in window's forms. */
  keyHash: string;
  /** Hash of the secret in the window's cookie. */
  bindingHash: string;
  /** The component's state, returned when the sign-in finishes. */
  state: string;
  /** The address the latest code went to. */
  email: string | null;
  /** How many codes this sign-in sent. */
  generation: number;
  codeDigest: string | null;
  codeExpiresAt: number | null;
  guesses: number;
  /** The generation whose code was entered correctly; 0 when none was. */
  verified: number;
  expiresAt: number;
}

/** Options for one bounded batch of permanent project erasure. */
export interface PurgeStepOptions {
  /** Maximum rows/operations deleted or scanned in this transaction. */
  batchSize?: number;
  /** The project whose `preferences.muted_projects` scrub is continuing across batches. */
  projectId?: string;
  /** Last scanned `preferences.seq` when continuing a preferences scrub across batches. */
  prefAfterSeq?: number;
}

/** Result of one bounded transaction of permanent project erasure. */
export interface PurgeStepResult {
  /** True when more expired project data remains to be purged in subsequent batches. */
  more: boolean;
  /** Number of expired projects whose `projects` row was permanently deleted in this batch. */
  purgedProjects: number;
  /** Project ID when `preferences.muted_projects` scrubbing must continue in the next batch. */
  projectId?: string;
  /** Last scanned `preferences.seq` when continuing a preferences scrub. */
  prefAfterSeq?: number;
}

/** Specification for auto-bootstrapping a self-hosted project on first server start. */
export interface BootstrapProjectSpec {
  id: string;
  name: string;
  tags: string[];
  createdBy: string;
  createdAt: number;
  reviewAccess: ReviewAccess;
  reviewUrl?: string;
}

/** Records only the HTTP server keeps: its generated secrets, sign-ins in progress, the counters limiting codes, sessions, and bootstrap markers. */
export interface ServerRecords {
  /** The secret stored under `key`, storing `create()`'s the first time. */
  secret(key: string, create: () => string): Promise<string>;
  bootstrap: {
    /**
     * Ensures a self-hosted project exists on first start without ever overwriting
     * an existing project or resurrecting one that was previously bootstrapped and deleted.
     */
    ensureProject(spec: BootstrapProjectSpec): Promise<"created" | "unclaimed" | "existing">;
    /** Whether a bootstrapped project still awaits its first verified reviewer to claim ownership. */
    isUnclaimed(projectId: string): Promise<boolean>;
    /** Atomically transfers an unclaimed bootstrapped project to the first verified reviewer and their organization. */
    claimProject(args: { projectId: string; expectedOwner: string; userId: string; organizationId: string }): Promise<boolean>;
  };
  attempts: {
    get(keyHash: string): Promise<SignInAttempt | null>;
    /** Stores a new sign-in, removing those that expired by `now`. */
    start(attempt: Pick<SignInAttempt, "keyHash" | "bindingHash" | "state" | "expiresAt">, now: number): Promise<void>;
    patch(keyHash: string, changes: Partial<Pick<SignInAttempt, "email" | "generation" | "codeDigest" | "codeExpiresAt" | "verified">>): Promise<void>;
    /** Counts one guess of the code. */
    countGuess(keyHash: string): Promise<void>;
  };
  /** Counters that limit how many codes are sent, by address and in all. */
  counters: {
    get(key: string): Promise<{ count: number; expiresAt: number } | null>;
    put(key: string, value: { count: number; expiresAt: number }): Promise<void>;
  };
  sessions: {
    /** Ends the sign-in and stores its session, removing sessions that ended by `now`. */
    start(attemptKeyHash: string, session: { tokenHash: string; userId: string; createdAt: number; endsAt: number }, now: number): Promise<void>;
    find(tokenHash: string): Promise<{ userId: string; endsAt: number } | null>;
    delete(tokenHash: string): Promise<void>;
  };
  /** The person Critiqs's own sign-in first created for this address, or null. */
  localUser(email: string): Promise<string | null>;
  /** The mention email that finished most recently, for `critiqs doctor`. */
  lastDelivery(): Promise<{ status: string; finishedAt: number } | null>;
  /** Permanently erases up to one bounded batch of expired soft-deleted project data (`deleted_at IS NOT NULL AND purge_after <= now`). */
  purgeExpiredProjectsStep(now: number, options?: PurgeStepOptions): Promise<PurgeStepResult>;
  /** Deletes up to one bounded batch of expired `sign_in_counters` rows (`expires_at <= now`). */
  pruneExpiredSignInCounters(now: number, limit?: number): Promise<number>;
  /**
   * Deletes up to one bounded batch of unattached `files` rows older than `maxAgeMs` (default 24h),
   * strictly excluding every thread capture, project thumbnail, and prepared email payload file.
   */
  sweepOrphanFiles(now: number, options?: { maxAgeMs?: number; limit?: number }): Promise<number>;
}

export interface ServerStore {
  /**
   * Runs one operation in its own transaction; a thrown error rolls back
   * everything it wrote. Called from within an operation, it joins that
   * operation's transaction. A store kept after its transaction ended refuses
   * every call.
   */
  transaction<T>(operation: (store: Store) => Promise<T>): Promise<T>;
  /** Like `transaction`, with the server's own records beside Critiqs's store. */
  withServer<T>(work: (records: ServerRecords, store: Store) => Promise<T>): Promise<T>;
  /** Stores an uploaded file and returns its ID; joins the current transaction. */
  saveFile(data: Uint8Array, contentType: string | null): Promise<string>;
  /** A stored file, or null when there is none or `fileId` isn't a file ID. SQLite answers at once. */
  readFile(fileId: string): StoredFile | null | Promise<StoredFile | null>;
  /** A number that increases with every change people are shown, shared by every server on the database. */
  readVersion(): Promise<number>;
  /**
   * Increases the version. Called inside an operation, it joins that operation's transaction, so the change and
   * the new version commit or roll back together, and no reader sees the new version before the change.
   */
  bumpVersion(): Promise<void>;
  /** Closes the database connections the store opened itself. */
  close(): Promise<void>;
}

// Public types for `critiqs-react/server`: Critiqs's server inside the host
// app's own Node or Bun server, storing feedback in a SQLite file, or in
// Postgres when several servers share one database.
// Built-in SQLite requires Node.js 22.13 or later, or Bun; the setup CLI also supports Node.js 20.
// Postgres uses Bun's built-in client under Bun, and the `pg` package, which the app installs, under Node.

/** Someone the host app has already signed in. */
export interface HostUser {
  /** The host app's permanent ID for them. */
  id: string;
  name: string;
  /** Where mention emails go; the host app vouches that it is theirs. */
  email: string;
  pictureUrl?: string | null;
}

/** The few calls Critiqs needs from a SQLite library. */
export interface SqlDriver {
  exec(sql: string): void;
  run(sql: string, params?: unknown[]): void;
  get<T>(sql: string, params?: unknown[]): T | undefined;
  all<T>(sql: string, params?: unknown[]): T[];
}

/**
 * The few calls Critiqs needs from a Postgres library. Rows have `bigint` and
 * `numeric` values as numbers and `bytea` as a Uint8Array.
 */
export interface PgQueryClient {
  query<T>(text: string, params?: PgValue[]): Promise<T[]>;
}

/** A Postgres database: queries on any connection, and transactions on one. */
export interface PgDriver extends PgQueryClient {
  /** Runs `work` on one connection between BEGIN and COMMIT; rolls back and rethrows when it throws. */
  transaction<T>(work: (client: PgQueryClient) => Promise<T>): Promise<T>;
  /** Closes the connections, when the driver opened them itself. */
  close?(): Promise<void>;
}

export type PgValue = string | number | bigint | boolean | null | Uint8Array;

/** The part of `Bun.SQL` that `bunPgDriver` uses. */
export interface BunSql {
  unsafe(query: string, params?: unknown[]): PromiseLike<Record<string, unknown>[] & { columns?: readonly { name: string; type: number }[] }>;
}

/** One statement's result from `pg`. */
export interface PgResult {
  rows: Record<string, unknown>[];
  fields: { name: string; dataTypeID: number }[];
  /** The statement's command tag, such as `COMMIT`, or `ROLLBACK` for a COMMIT of a failed transaction. */
  command?: string | null;
}

/** The part of a `pg` Client that `pgDriver` uses. */
export interface PgClient {
  query(config: { text: string; values: unknown[] }): Promise<PgResult | PgResult[]>;
}

/** The part of a `pg` Pool that `pgDriver` uses. */
export interface PgPool extends PgClient {
  connect(): Promise<PgClient & { release(error?: Error | boolean): void }>;
}

/** A Postgres driver over `pg` (node-postgres): `pgDriver(new pg.Pool({ connectionString, ssl }))`. */
export declare function pgDriver(pool: PgPool | PgClient): PgDriver;

/** A Postgres driver over `Bun.SQL`, Bun's built-in client: `bunPgDriver(new Bun.SQL({ url, bigint: true }))`. */
export declare function bunPgDriver(sql: BunSql & { begin<T>(work: (tx: BunSql) => Promise<T>): Promise<T> }): PgDriver;

/** First-start project auto-bootstrap settings for self-hosted servers. */
export interface CritiqsBootstrapProject {
  /** Valid self-hosted project ID (`p_` followed by 32 lowercase hex digits). */
  id: string;
  /** Display name for the project on first creation (ignored once the project already exists). */
  name: string;
  /** Optional review address recorded on first creation (ignored once the project already exists). */
  reviewUrl?: string;
  /** Who can review on first creation. Default `"organization"` (ignored once the project already exists). */
  reviewAccess?: "organization" | "invited" | "anyone";
}

export interface CritiqsHandlerOptions {
  /**
   * Where feedback is stored: a SQLite file path (Bun's SQLite under Bun,
   * node:sqlite under Node), a Postgres URL (`postgres://` or
   * `postgresql://`; Bun's client under Bun, the `pg` package under Node),
   * or a driver. Use Postgres when several servers share one database;
   * Critiqs keeps its tables there in a schema named `critiqs`.
   */
  database: string | SqlDriver | PgDriver;
  /** Where the handler is mounted; the component's `backend` is this path. Default `/critiqs`. */
  basePath?: string;
  /** Resend key and sender, for sign-in codes and mention emails. */
  email?: { resendApiKey: string; from: string };
  /**
   * Uses the host app's own sign-in instead of Critiqs's email codes: returns
   * who made the request, or null when nobody is signed in to the app.
   */
  identify?: (request: Request) => HostUser | null | Promise<HostUser | null>;
  /**
   * Shows sign-in codes on screen instead of emailing them, only for requests
   * whose connection comes from this computer (see `fetch`'s `remoteAddress`).
   */
  developmentSignIn?: boolean;
  /**
   * AI for automatic tag grouping, natural-language search, and insights. The
   * provider here is the default for every project; with `encryptionKey`,
   * project owners can also connect their own provider in Critiqs, whose keys
   * are stored encrypted. Read these from your server's environment; never
   * put keys in browser code. Search and grouping still work without AI.
   */
  ai?: CritiqsAiOptions;
  /**
   * `false` turns off onboarding's check of a prototype's address, which
   * fetches pages from this server. Turn it off unless the server's outbound
   * traffic is kept off private networks. On by default.
   */
  addressCheck?: false;
  /**
   * Outgoing agent webhook delivery settings. Self-hosted servers allow
   * `http://localhost`, `127.0.0.1`, and LAN targets by default so local bots
   * work out of the box (cloud metadata addresses remain blocked). Set
   * `allowLocalUrls: false` to restrict outgoing webhooks to public HTTPS
   * endpoints on ports 443 and 8443.
   */
  webhooks?: {
    allowLocalUrls?: boolean;
  };
  /**
   * The Critiqs website that setup links in developer setup emails open, such
   * as `https://critiqs.app`: HTTPS, or HTTP on this computer. Without it,
   * `publicUrl`, or `email`, this server sends no setup emails.
   */
  webUrl?: string;
  /**
   * The public address of the app this server runs in, such as
   * `https://app.example.com`: HTTPS, or HTTP on this computer. Report links
   * in developer setup emails start with it, then `basePath`. Without it,
   * `webUrl`, or `email`, this server sends no setup emails.
   */
  publicUrl?: string;
  /**
   * Automatically creates this project in the database on first start if it
   * does not already exist, so self-hosted apps work in one pass without a
   * second `init` run. Existing projects and deleted projects are never
   * overwritten or recreated. The first verified reviewer to sign in claims
   * ownership of the project and becomes admin of its organization.
   */
  project?: CritiqsBootstrapProject;
}

export interface CritiqsAiOptions {
  provider?: "openai" | "anthropic" | "google" | "openrouter" | "gateway" | "compatible";
  model?: string;
  apiKey?: string;
  /** The provider's address; required for an OpenAI-compatible endpoint, such as `http://localhost:11434/v1` for Ollama. */
  baseURL?: string;
  /** At least 32 random characters, such as from `openssl rand -base64 32`; lets owners store their own keys, encrypted. */
  encryptionKey?: string;
  /** Endpoint addresses owners may enter, such as `https://llm.example.com/v1`. */
  allowedEndpoints?: string[];
  /** Allows `http://` and private-network addresses among `allowedEndpoints`, for providers on your own network. */
  allowLocalEndpoints?: boolean;
  /** Longest a model request may take. Default 30 seconds. */
  timeoutMs?: number;
}

export interface CritiqsHandler {
  /**
   * Answers requests under `basePath`; others get 404. `remoteAddress` is the
   * connection's address (Bun: `server.requestIP(request)?.address`), which
   * development sign-in needs to know a request comes from this computer.
   */
  fetch(request: Request, connection?: { remoteAddress?: string }): Promise<Response>;
  /** Sends due mention emails now; this also runs every minute. */
  deliverMentionEmails(): Promise<void>;
  /** Sends due outgoing webhooks now; also runs after comments/replies and every minute. */
  deliverWebhooks(): Promise<void>;
  /** Groups tags waiting for automatic grouping now; this also runs every minute. */
  groupTags(): Promise<void>;
  /** Permanently erases expired soft-deleted projects now; this also runs every minute. */
  purgeExpiredProjects(): Promise<void>;
  /** Stops the mention email and grouping timer, and closes the connections the handler opened from a Postgres URL. */
  close(): void;
}

/** Creates Critiqs's request handler for a host app's server. */
export declare function createCritiqsHandler(options: CritiqsHandlerOptions): Promise<CritiqsHandler>;

/** The handler as a Node `(req, res)` listener, for `http.createServer` or Express. */
export declare function toNodeListener(
  handler: CritiqsHandler,
): (request: import("node:http").IncomingMessage, response: import("node:http").ServerResponse) => Promise<void>;

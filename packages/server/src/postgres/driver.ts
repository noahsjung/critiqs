/**
 * The few calls Critiqs needs from a Postgres library, so the same store works
 * with Bun's built-in `Bun.SQL` or `pg` (node-postgres).
 */
export interface PgQueryClient {
  /**
   * Runs one statement with `$1`-style parameters and returns its rows, with
   * `bigint` and `numeric` values as numbers and `bytea` as a Uint8Array.
   */
  query<T>(text: string, params?: PgValue[]): Promise<T[]>;
}

/** A Postgres database: queries on any connection, and transactions on one. */
export interface PgDriver extends PgQueryClient {
  /** Runs `work` on one connection between BEGIN and COMMIT; rolls back and rethrows when it throws. */
  transaction<T>(work: (client: PgQueryClient) => Promise<T>): Promise<T>;
  /** Closes the connections, when the driver opened them itself (`openPostgres`). */
  close?(): Promise<void>;
}

export type PgValue = string | number | bigint | boolean | null | Uint8Array;

/**
 * The built-in drivers' own `transaction` functions, each with one that runs work the same way but serializable from
 * its BEGIN, which saves a round trip. Keyed by the function itself, so a driver whose `transaction` a host replaced
 * or wrapped is never found here, even one spread from a built-in driver.
 */
const serializable = new WeakMap<PgDriver["transaction"], PgDriver["transaction"]>();

/** Runs `work` in a serializable transaction; a driver not found above is sent the isolation level as a statement of its own. */
export function serializableTransaction<T>(driver: PgDriver, work: (client: PgQueryClient) => Promise<T>): Promise<T> {
  const builtIn = serializable.get(driver.transaction);
  if (builtIn !== undefined) return builtIn(work);
  return driver.transaction(async (client) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE");
    return await work(client);
  });
}

/** Postgres type IDs whose text Critiqs reads as a number: int8, and numeric, which `sum` returns. */
const NUMERIC_TYPES = new Set([20, 1700]);

/** A row with big integers as numbers and bytes as a plain Uint8Array, whichever library or Bun version read it. */
function normalize<T>(row: Record<string, unknown>, columns: readonly { name: string; type: number }[]): T {
  // Always normalize JS bigints (from `Bun.SQL({ bigint: true })`, needed on Bun 1.4.2 where `rows.columns` is absent)
  // and Buffer instances, even when column metadata is unavailable.
  for (const [name, value] of Object.entries(row)) {
    if (typeof value === "bigint") row[name] = Number(value);
    else if (value instanceof Uint8Array && value.constructor !== Uint8Array) {
      row[name] = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    }
  }
  for (const column of columns) {
    const value = row[column.name];
    if (value === null || value === undefined) continue;
    if (NUMERIC_TYPES.has(column.type) && typeof value !== "number") row[column.name] = Number(value);
  }
  return row as T;
}

/** The part of `Bun.SQL` the driver uses. */
export interface BunSql {
  unsafe(query: string, params?: unknown[]): PromiseLike<BunRows>;
}
export type BunRows = Record<string, unknown>[] & { columns?: readonly { name: string; type: number }[] };

/** A driver over `Bun.SQL`, Bun's built-in Postgres client: `bunPgDriver(new Bun.SQL({ url, bigint: true }))`. */
export function bunPgDriver(sql: BunSql & { begin<T>(work: (tx: BunSql) => Promise<T>): Promise<T> }): PgDriver {
  return { ...bunClient(sql), transaction: (work) => sql.begin((tx) => bunWork(tx, work)) };
}

function bunClient(target: BunSql): PgQueryClient {
  return {
    query: async <T>(text: string, params: PgValue[] = []) => {
      const rows = await target.unsafe(text, params);
      const columns = rows.columns ?? [];
      return rows.map((row) => normalize<T>(row, columns));
    },
  };
}

/** Runs `work` in the transaction `begin` opened. */
async function bunWork<T>(tx: BunSql, work: (client: PgQueryClient) => Promise<T>): Promise<T> {
  // After a statement fails, even one whose error the work caught, Postgres aborts the transaction.
  // Bun 1.4.2 resolves `begin` when COMMIT answers ROLLBACK, so track failed statements here too.
  let failed = false;
  const inner = bunClient(tx);
  const watched: PgQueryClient = {
    query: <T>(text: string, params?: PgValue[]) =>
      inner.query<T>(text, params).catch((error: unknown) => {
        failed = true;
        throw error;
      }),
  };
  const result = await work(watched);
  if (failed) throw new RolledBackError();
  return result;
}

/** The part of a `pg` Pool or Client the driver uses. */
export interface PgClient {
  query(config: { text: string; values: unknown[] }): Promise<PgResult | PgResult[]>;
}
/** One statement's result; several statements in one query return one each. */
export interface PgResult {
  rows: Record<string, unknown>[];
  fields: { name: string; dataTypeID: number }[];
  /** The statement's command tag, such as `COMMIT`, or `ROLLBACK` for a COMMIT of a failed transaction. */
  command?: string | null;
}
export interface PgPool extends PgClient {
  connect(): Promise<PgClient & { release(error?: Error | boolean): void }>;
}

/**
 * A driver over `pg` (node-postgres): `pgDriver(new pg.Pool({ connectionString }))`.
 * Give it a Pool, so transactions run side by side on their own connections;
 * a single connected Client runs them one at a time.
 */
export function pgDriver(pool: PgPool | PgClient): PgDriver {
  const client = (target: PgClient): PgQueryClient => ({
    query: async <T>(text: string, params: PgValue[] = []) => {
      const results = await target.query({ text, values: params });
      const result = Array.isArray(results) ? results.at(-1)! : results;
      const columns = result.fields.map((field) => ({ name: field.name, type: field.dataTypeID }));
      return result.rows.map((row) => normalize<T>(row, columns));
    },
  });
  const inTransaction = async <T>(
    connection: PgClient,
    begin: string,
    work: (client: PgQueryClient) => Promise<T>,
    markBroken?: (error: Error) => void,
  ): Promise<T> => {
    try {
      await connection.query({ text: begin, values: [] });
    } catch (error) {
      if (!isUsableServerError(error)) markBroken?.(toError(error));
      throw error;
    }
    try {
      // After a statement fails, even one whose error the work caught, Postgres refuses the rest of the transaction
      // and answers COMMIT by rolling it back. Critiqs never uses savepoints, so one failed statement fails the work.
      let failed = false;
      const watched: PgClient = {
        query: (config) =>
          connection.query(config).catch((error: unknown) => {
            failed = true;
            if (!isUsableServerError(error)) markBroken?.(toError(error));
            throw error;
          }),
      };
      const result = await work(client(watched));
      if (failed) throw new RolledBackError();
      let committed: PgResult | PgResult[];
      try {
        committed = await connection.query({ text: "COMMIT", values: [] });
      } catch (error) {
        if (!isUsableServerError(error)) markBroken?.(toError(error));
        throw error;
      }
      // A wrapper around pg may leave the command tag out; when it's there, anything but COMMIT means rolled back.
      const command = (Array.isArray(committed) ? committed.at(-1) : committed)?.command;
      if (command !== undefined && command !== null && command !== "COMMIT") throw new RolledBackError();
      return result;
    } catch (error) {
      try {
        const rolledBack = await connection.query({ text: "ROLLBACK", values: [] });
        const command = (Array.isArray(rolledBack) ? rolledBack.at(-1) : rolledBack)?.command;
        if (command !== undefined && command !== null && command !== "ROLLBACK") {
          markBroken?.(new Error(`Unexpected command tag for ROLLBACK: ${command}`));
        }
      } catch (rollbackError) {
        // A connection whose rollback failed may still hold the transaction; the pool drops it.
        markBroken?.(toError(rollbackError));
      }
      throw error;
    }
  };
  /** The driver whose transactions `run` runs, each opened by the statement `run` is given. */
  const withTransactions = (queries: PgQueryClient, run: (begin: string) => PgDriver["transaction"]): PgDriver => {
    const transaction = run("BEGIN");
    serializable.set(transaction, run("BEGIN ISOLATION LEVEL SERIALIZABLE"));
    return { ...queries, transaction };
  };
  if (isPool(pool)) {
    return withTransactions(client(pool), (begin) => async (work) => {
      const connection = await pool.connect();
      let broken: Error | undefined;
      const markBroken = (error: Error) => {
        broken ??= error;
      };
      try {
        return await inTransaction(connection, begin, work, markBroken);
      } finally {
        connection.release(broken);
      }
    });
  }
  // One connection holds one query or transaction at a time, so standalone reads
  // (such as polling `/critiqs/changes`) never run inside an open transaction
  // on the same connection and read uncommitted changes.
  let queue: Promise<unknown> = Promise.resolve();
  const serialize = <T>(work: () => Promise<T>): Promise<T> => {
    const result = queue.then(work);
    queue = result.catch(() => undefined);
    return result;
  };
  const single = client(pool);
  return withTransactions(
    { query: <T>(text: string, params?: PgValue[]) => serialize(() => single.query<T>(text, params)) },
    (begin) => (work) => serialize(() => inTransaction(pool, begin, work)),
  );
}

/**
 * A transaction Postgres rolled back when asked to commit it, because one of
 * its statements failed. Its SQLSTATE is Postgres's own for that state.
 */
class RolledBackError extends Error {
  readonly code = "25P02";
  constructor() {
    super("Postgres rolled back this transaction instead of committing it, because a statement in it failed.");
  }
}

/**
 * A pg Pool (or any custom wrapper matching the published `PgPool` type with
 * `query` and `connect`) hands out connections. A `pg.Client` (including a
 * checked-out `PoolClient`) also has a `connect()` method, which opens the
 * client itself rather than returning a pooled connection, and carries
 * single-connection state (`connectionParameters` and `processID`).
 */
function isPool(target: PgPool | PgClient): target is PgPool {
  if (typeof (target as { connect?: unknown }).connect !== "function") return false;
  return !("connectionParameters" in target || "processID" in target);
}

/** The Postgres error code (SQLSTATE) of a failed query, from either library: pg's `code`, Bun's `errno`. */
export function sqlState(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  for (const key of ["code", "errno"] as const) {
    const value = (error as Record<string, unknown>)[key];
    if (typeof value === "string" && /^[0-9A-Z]{5}$/.test(value)) return value;
  }
  return null;
}

/** SQLSTATEs indicating the connection itself is terminating or unusable, rather than a statement refusal. */
const FATAL_SQLSTATES = new Set(["57P01", "57P02", "57P03"]);

/** An error the database answered with, after which the connection is still usable once idle. */
function isUsableServerError(error: unknown): boolean {
  const state = sqlState(error);
  return state !== null && !state.startsWith("08") && !FATAL_SQLSTATES.has(state);
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/** Whether `database` names a Postgres database: a `postgres://` or `postgresql://` URL. */
export function isPostgresUrl(database: string): boolean {
  return /^postgres(?:ql)?:\/\//i.test(database);
}

/** `Bun.SQL` as Bun makes it, whose `begin` also takes options for the BEGIN it sends. */
type OpenedBunSql = Parameters<typeof bunPgDriver>[0] & {
  begin<T>(options: string, work: (tx: BunSql) => Promise<T>): Promise<T>;
  close(): Promise<void>;
};

/**
 * Opens a Postgres database by URL: with `Bun.SQL` under Bun, or the `pg`
 * package under Node, which the app installs. The driver closes its
 * connections with `close()`.
 */
export async function openPostgres(url: string): Promise<PgDriver> {
  const bun = (globalThis as { Bun?: { SQL: new (options: { url: string; bigint: true }) => OpenedBunSql } }).Bun;
  // Named in a variable, so bundlers of apps that never use pg don't look for it.
  const pg = "pg";
  if (bun === undefined) return await openWithPg(url, () => import(pg));
  // `bigint: true` returns Postgres int8 columns as JS bigint instead of string, so `normalize` distinguishes them
  // from TEXT columns even on Bun 1.4.2 where `rows.columns` metadata isn't populated.
  const sql = new bun.SQL({ url, bigint: true });
  const driver = bunPgDriver(sql);
  // Only here is `sql` surely Bun's own: a host's wrapper given to `bunPgDriver` may have a `begin` that takes no options.
  serializable.set(driver.transaction, (work) => sql.begin("ISOLATION LEVEL SERIALIZABLE", (tx) => bunWork(tx, work)));
  return { ...driver, close: () => sql.close() };
}

/** Opens a Postgres database by URL with a pool from the `pg` package, which `load` imports. */
export async function openWithPg(url: string, load: () => Promise<unknown>): Promise<PgDriver> {
  const pg = await load().then(
    (module) =>
      ((module as { default?: unknown }).default ?? module) as {
        Pool: new (config: { connectionString: string }) => PgPool & { end(): Promise<void>; on(event: "error", listener: (error: Error) => void): unknown };
      },
    (error: unknown) => {
      const code = (error as { code?: string }).code;
      if (code !== "ERR_MODULE_NOT_FOUND" && code !== "MODULE_NOT_FOUND") throw error;
      throw new Error(
        'Critiqs needs the "pg" package to use Postgres under Node.js. Install it in your app (`npm install pg`), or pass your own pool as `database: pgDriver(pool)`.',
        { cause: error },
      );
    },
  );
  const pool = new pg.Pool({ connectionString: url });
  // An idle connection the server ends, such as on a restart, reports its error here; without a listener it would end the process.
  // The pool has already dropped it, and opens another when one is needed.
  pool.on("error", (error) => console.error("Critiqs lost an idle Postgres connection; it will reconnect:", error.message));
  return { ...pgDriver(pool), close: () => pool.end() };
}

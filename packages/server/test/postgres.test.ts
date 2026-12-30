import { Database } from "bun:sqlite";
import { afterAll, afterEach, expect, test } from "bun:test";
import { connect as connectSocket, createServer } from "node:net";
import { createCritiqsHandler, type CritiqsHandler } from "../src/http/index.ts";
import { CritiqsError } from "../src/errors.ts";
import type { Plan } from "../src/limits.ts";
import * as operations from "../src/operations.ts";
import * as organizations from "../src/organizations.ts";
import { ORGANIZATION_ONLY, removeMember, removeProjectMember } from "../src/organizations.ts";
import * as projectDeletion from "../src/project-deletion.ts";
import {
  bunPgDriver,
  migrate,
  numberParameters,
  openPostgres,
  openWithPg,
  type PgDriver,
  PostgresStore,
  pgDriver,
  SCHEMA_VERSION,
  searchQuery,
} from "../src/postgres/index.ts";
import { BACKFILL_CREATOR_MEMBERSHIPS, MIGRATIONS } from "../src/postgres/store.ts";
import { type PgPool, sqlState } from "../src/postgres/driver.ts";
import type { MailMessage } from "../src/signin.ts";
import { anchor, type ContractBackend, defineContract, reviewer } from "./contract.ts";
import { defineAddressContract } from "./contract-addresses.ts";
import { defineAiContract } from "./contract-ai.ts";
import { defineDeveloperEmailContract, defineOnboardingContract } from "./contract-onboarding.ts";
import { defineProjectAccessContract } from "./contract-project-access.ts";
import { defineProjectDeletionContract } from "./contract-project-deletion.ts";
import { defineSitesContract } from "./contract-sites.ts";
import { defineThumbnailsContract } from "./contract-thumbnails.ts";
import { defineWebhooksContract } from "./contract-webhooks.ts";
import { defineWorkspaceContract } from "./contract-workspace.ts";
import { defineSqlProjectPurgeTests } from "./sql-project-purge.ts";
import { defineSqlMaintenanceTests } from "./sql-maintenance.ts";
import { expectBatchedSearch } from "./sql-search.ts";
import { addThreads, defineSqlThreadListTests, membersOnly, pagedThreads } from "./sql-thread-list.ts";
import { browser, signIn, SITE } from "./http-browser.ts";

// Critiqs on a real Postgres: every contract the SQLite store passes, and what
// only Postgres has to get right. Set CRITIQS_TEST_POSTGRES_URL to a database
// these tests may create databases in, such as a throwaway container:
// postgres://postgres:critiqs@127.0.0.1:55432/critiqs. CI sets it.

const DATABASE_URL = process.env.CRITIQS_TEST_POSTGRES_URL;
const page = { numItems: 40, cursor: null };
const failed = { status: "failed" as const, failureReason: "x" };

test("Postgres: search terms and parameters are translated without a database", () => {
  // Each word or its beginning, phrases as written, search syntax as text, accents folded.
  expect(searchQuery(["Le café", "ferm", '"quote"', "NEAR(x)", "!!!"])).toBe("('le' <-> 'cafe') | ('ferm':*) | ('quote':*) | ('near' <-> 'x':*)");
  expect(searchQuery(["!!!", " "])).toBeNull();
  expect(numberParameters("SELECT ? WHERE a = 'what?' AND \"b?\" = ? AND c = 'it''s?'")).toBe("SELECT $1 WHERE a = 'what?' AND \"b?\" = $2 AND c = 'it''s?'");
});

test("Postgres: without pg under Node, opening a URL says to install pg or pass pgDriver", async () => {
  const missing = Object.assign(new Error("Cannot find package 'pg'"), { code: "ERR_MODULE_NOT_FOUND" });
  const error = (await openWithPg("postgres://localhost/critiqs", () => Promise.reject(missing)).catch((caught: unknown) => caught)) as Error;
  expect(error.message).toContain('"pg" package');
  expect(error.message).toContain("pgDriver(pool)");
  expect(error.cause).toBe(missing);
});

test("Postgres: bundling the server never looks for pg, which only apps that use Postgres under Node install", async () => {
  const looked: string[] = [];
  const result = await Bun.build({
    entrypoints: [new URL("../src/http/index.ts", import.meta.url).pathname],
    target: "bun",
    plugins: [{ name: "pg-lookups", setup: (build) => void build.onResolve({ filter: /^pg$/ }, (args) => void looked.push(args.importer)) }],
  });
  expect(result.logs.filter((log) => log.level === "error")).toEqual([]);
  expect(result.success).toBe(true);
  expect(looked).toEqual([]);
});

test("Postgres: pgDriver disposes pooled connections only when rollback or the connection fails, not on application errors", async () => {
  const runCase = async (
    onQuery: (text: string) => Promise<{ rows: Record<string, unknown>[]; fields: { name: string; dataTypeID: number }[]; command?: string | null }>,
    work: (client: { query<T>(text: string): Promise<T[]> }) => Promise<unknown>,
  ) => {
    const queries: string[] = [];
    const releases: (Error | boolean | undefined)[] = [];
    const pool: PgPool = {
      query: async () => ({ rows: [], fields: [] }),
      connect: async () => ({
        query: async ({ text }) => {
          queries.push(text);
          return await onQuery(text);
        },
        release: (error) => void releases.push(error),
      }),
    };
    const caught = await pgDriver(pool)
      .transaction((client) => work(client))
      .then(
        () => null,
        (error: unknown) => error,
      );
    return { queries, releases, caught };
  };
  const ok = (command?: string | null) => ({ rows: [], fields: [], ...(command === undefined ? {} : { command }) });

  // Application error (CritiqsError) with healthy ROLLBACK keeps the pooled connection alive.
  const appError = new CritiqsError("forbidden", "This project is limited to members of its organization.");
  const appCase = await runCase(async (text) => ok(text), async () => {
    throw appError;
  });
  expect(appCase.caught).toBe(appError);
  expect(appCase.queries).toEqual(["BEGIN", "ROLLBACK"]);
  expect(appCase.releases).toEqual([undefined]);

  // Postgres SQLSTATE error with healthy ROLLBACK keeps the pooled connection alive.
  const dupError = Object.assign(new Error("duplicate key"), { code: "23505" });
  const sqlOkCase = await runCase(
    async (text) => {
      if (text.startsWith("INSERT")) throw dupError;
      return ok(text);
    },
    (client) => client.query("INSERT INTO t VALUES (1)"),
  );
  expect(sqlOkCase.caught).toBe(dupError);
  expect(sqlOkCase.queries).toEqual(["BEGIN", "INSERT INTO t VALUES (1)", "ROLLBACK"]);
  expect(sqlOkCase.releases).toEqual([undefined]);

  // Postgres SQLSTATE error followed by failed ROLLBACK drops the broken connection while rethrowing the original error.
  const rollbackFailure = new Error("connection terminated during rollback");
  const failedRollbackCase = await runCase(
    async (text) => {
      if (text.startsWith("INSERT")) throw dupError;
      if (text === "ROLLBACK") throw rollbackFailure;
      return ok(text);
    },
    (client) => client.query("INSERT INTO t VALUES (1)"),
  );
  expect(failedRollbackCase.caught).toBe(dupError);
  expect(failedRollbackCase.queries).toEqual(["BEGIN", "INSERT INTO t VALUES (1)", "ROLLBACK"]);
  expect(failedRollbackCase.releases).toEqual([rollbackFailure]);

  // Application error followed by failed ROLLBACK also drops the connection.
  const appFailedRollback = await runCase(
    async (text) => {
      if (text === "ROLLBACK") throw rollbackFailure;
      return ok(text);
    },
    async () => {
      throw appError;
    },
  );
  expect(appFailedRollback.caught).toBe(appError);
  expect(appFailedRollback.releases).toEqual([rollbackFailure]);

  // Query transport error (no SQLSTATE) drops the connection even if ROLLBACK resolves or work catches it.
  const transportError = new Error("read ECONNRESET");
  const transportCase = await runCase(
    async (text) => {
      if (text.startsWith("SELECT")) throw transportError;
      return ok(text);
    },
    async (client) => {
      await client.query("SELECT 1").catch(() => undefined);
    },
  );
  expect(sqlState(transportCase.caught)).toBe("25P02");
  expect(transportCase.releases).toEqual([transportError]);

  // Fatal connection SQLSTATE (08006 / 57P01) drops the connection even on BEGIN.
  const shutdownError = Object.assign(new Error("terminating connection due to administrator command"), { code: "57P01" });
  const fatalBegin = await runCase(
    async (text) => {
      if (text === "BEGIN") throw shutdownError;
      return ok(text);
    },
    async () => "unreachable",
  );
  expect(fatalBegin.caught).toBe(shutdownError);
  expect(fatalBegin.queries).toEqual(["BEGIN"]);
  expect(fatalBegin.releases).toEqual([shutdownError]);

  // Non-fatal SQLSTATE on BEGIN (e.g. syntax error) leaves the connection usable with no ROLLBACK.
  const syntaxError = Object.assign(new Error("syntax error"), { code: "42601" });
  const syntaxBegin = await runCase(
    async (text) => {
      if (text === "BEGIN") throw syntaxError;
      return ok(text);
    },
    async () => "unreachable",
  );
  expect(syntaxBegin.caught).toBe(syntaxError);
  expect(syntaxBegin.queries).toEqual(["BEGIN"]);
  expect(syntaxBegin.releases).toEqual([undefined]);

  // Unexpected command tag on ROLLBACK drops the connection.
  const badRollbackTag = await runCase(
    async (text) => (text === "ROLLBACK" ? ok("SELECT") : ok(text)),
    async () => {
      throw appError;
    },
  );
  expect(badRollbackTag.caught).toBe(appError);
  expect(badRollbackTag.releases).toHaveLength(1);
  expect(badRollbackTag.releases[0]).toBeInstanceOf(Error);
});

test("Postgres: auto-bootstrap and first-user claim retry cleanly on serialization conflict (40001)", async () => {
  // Exercise PostgresStore's full query translation ($1..$N), SERIALIZABLE retry loop,
  // and bootstrap/claim SQL without needing a live Postgres daemon.
  const sqlite = new Database(":memory:");
  // Initialize SQLite schema using SqliteStore's migrations, plus a mock change_buckets table matching PostgresStore.
  const { bunDriver, SqliteStore } = await import("../src/sqlite/index.ts");
  new SqliteStore(bunDriver(sqlite));
  sqlite.exec("CREATE TABLE change_buckets (bucket INTEGER PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0);");

  let conflictOnce = true;
  let retries = 0;
  let inTx = false;
  let queue: Promise<unknown> = Promise.resolve();

  const translateFromPg = (text: string) =>
    text
      .replace(/^SET\b.+$/i, "")
      .replace(/^CREATE SCHEMA IF NOT EXISTS .+$/i, "")
      .replace(/"[^"]+"\./g, "")
      .replace(/abs\(mod\(pg_backend_pid\(\), 64\)\)/g, "0")
      .replace(/COALESCE\(sum\(n\), 0\)::bigint/g, "COALESCE(sum(n), 0)")
      .replace(/\$\d+/g, "?");

  const runOnSqlite = (text: string, params: unknown[] = []) => {
    const trimmed = text.trim();
    if (/^SELECT 1::bigint AS one$/i.test(trimmed)) return [{ one: 1 }];
    if (/^SELECT pg_advisory_xact_lock/i.test(trimmed)) return [];
    if (/^SELECT 1 FROM pg_namespace/i.test(trimmed)) return [{ 1: 1 }];
    if (/^CREATE TABLE IF NOT EXISTS critiqs_meta/i.test(trimmed)) return [];
    if (/FROM critiqs_meta/i.test(trimmed)) return [{ value: String(SCHEMA_VERSION) }];
    const sql = translateFromPg(trimmed);
    if (sql === "") return [];
    if (/^(SELECT|WITH)\b/i.test(sql)) return sqlite.query(sql).all(...(params as never[]));
    sqlite.query(sql).run(...(params as never[]));
    return [];
  };

  const fakePgDriver: PgDriver = {
    query: async <T>(text: string, params: unknown[] = []) => runOnSqlite(text, params) as T[],
    transaction: <T>(work: (client: { query<R>(text: string, params?: unknown[]): Promise<R[]> }) => Promise<T>): Promise<T> => {
      const execute = async (): Promise<T> => {
        sqlite.exec("BEGIN IMMEDIATE");
        inTx = true;
        try {
          const result = await work({
            query: async <R>(text: string, params: unknown[] = []) => {
              if (conflictOnce && text.includes("UPDATE projects_with_access SET created_by")) {
                conflictOnce = false;
                retries++;
                throw Object.assign(new Error("could not serialize access due to concurrent update"), { code: "40001" });
              }
              return runOnSqlite(text, params) as R[];
            },
          });
          sqlite.exec("COMMIT");
          inTx = false;
          return result;
        } catch (error) {
          if (inTx) {
            try {
              sqlite.exec("ROLLBACK");
            } catch {}
            inTx = false;
          }
          throw error;
        }
      };
      const next = queue.then(execute, execute);
      queue = next.catch(() => undefined);
      return next;
    },
  };

  const bootstrapId = "p_fedcba9876543210fedcba9876543210";
  const identify = (request: Request) => {
    const who = request.headers.get("X-Test-User");
    if (who === "alice") return { id: "u1", name: "Alice", email: "alice@example.com" };
    if (who === "bob") return { id: "u2", name: "Bob", email: "bob@example.com" };
    return null;
  };

  const handler = await createCritiqsHandler({
    database: fakePgDriver,
    identify,
    project: { id: bootstrapId, name: "Postgres App" },
  });
  try {
    // Restart on the same Postgres driver: idempotent, no duplicate project.
    const handler2 = await createCritiqsHandler({
      database: fakePgDriver,
      identify,
      project: { id: bootstrapId, name: "Should Not Overwrite" },
    });
    try {
      expect(sqlite.query<{ n: number }, []>("SELECT count(*) AS n FROM projects_with_access").get()!.n).toBe(1);

      const callAs = async (h: CritiqsHandler, who: string, op: string, args: unknown) => {
        const res = await h.fetch(
          new Request(`${SITE}/critiqs/api/${op}`, {
            method: "POST",
            headers: { "X-Critiqs-Request": "1", "Content-Type": "application/json", Origin: SITE, "X-Test-User": who },
            body: JSON.stringify(args),
          }),
        );
        return { status: res.status, body: await res.json() };
      };

      // Alice's first call hits our injected 40001 serialization conflict, retries cleanly, claims ownership, and comments right away!
      const comment = await callAs(handler, "alice", "createThread", {
        projectId: bootstrapId,
        anchor,
        body: "Postgres first comment after 40001 retry",
        tags: [],
        capture: failed,
      });
      expect(retries).toBe(1);
      expect(comment.status).toBe(200);
      expect((await callAs(handler, "alice", "project", { projectId: bootstrapId })).body.value).toMatchObject({
        _id: bootstrapId,
        name: "Postgres App",
        isOwner: true,
        reviewAccess: "organization",
      });
      // Bob on handler2 is blocked by organization-only access (handler2 sees the DB claim made by handler).
      expect((await callAs(handler2, "bob", "project", { projectId: bootstrapId })).status).toBe(403);
    } finally {
      handler2.close();
    }
  } finally {
    handler.close();
  }
});

// Exercise PostgresStore's parameter translation ($1..$N) and maintenance sweep queries without requiring a live Postgres daemon.
defineSqlMaintenanceTests("Postgres (translated SQL)", async () => {
  const sqlite = new Database(":memory:");
  const { bunDriver, SqliteStore } = await import("../src/sqlite/index.ts");
  new SqliteStore(bunDriver(sqlite));
  sqlite.exec("CREATE TABLE change_buckets (bucket INTEGER PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0);");

  const translateFromPg = (text: string) =>
    text
      .replace(/^SET\b.+$/i, "")
      .replace(/^CREATE SCHEMA IF NOT EXISTS .+$/i, "")
      .replace(/"[^"]+"\./g, "")
      .replace(/abs\(mod\(pg_backend_pid\(\), 64\)\)/g, "0")
      .replace(/COALESCE\(sum\(n\), 0\)::bigint/g, "COALESCE(sum(n), 0)")
      .replace(/\$\d+/g, "?");

  const runOnSqlite = (text: string, params: unknown[] = []) => {
    const trimmed = text.trim();
    if (/^SELECT 1::bigint AS one$/i.test(trimmed)) return [{ one: 1 }];
    if (/^SELECT pg_advisory_xact_lock/i.test(trimmed)) return [];
    if (/^SELECT 1 FROM pg_namespace/i.test(trimmed)) return [{ 1: 1 }];
    if (/^CREATE TABLE IF NOT EXISTS critiqs_meta/i.test(trimmed)) return [];
    if (/FROM critiqs_meta/i.test(trimmed)) return [{ value: String(SCHEMA_VERSION) }];
    const sql = translateFromPg(trimmed);
    if (sql === "") return [];
    if (/^(SELECT|WITH)\b/i.test(sql)) return sqlite.query(sql).all(...(params as never[]));
    sqlite.query(sql).run(...(params as never[]));
    return [];
  };

  let queue: Promise<unknown> = Promise.resolve();
  const fakePgDriver: PgDriver = {
    query: async <T>(text: string, params: unknown[] = []) => runOnSqlite(text, params) as T[],
    transaction: <T>(work: (client: { query<R>(text: string, params?: unknown[]): Promise<R[]> }) => Promise<T>): Promise<T> => {
      const execute = async (): Promise<T> => {
        sqlite.exec("BEGIN IMMEDIATE");
        try {
          const result = await work({
            query: async <R>(text: string, params: unknown[] = []) => runOnSqlite(text, params) as R[],
          });
          sqlite.exec("COMMIT");
          return result;
        } catch (error) {
          try {
            sqlite.exec("ROLLBACK");
          } catch {}
          throw error;
        }
      };
      const next = queue.then(execute, execute);
      queue = next.catch(() => undefined);
      return next;
    },
  };

  const store = await PostgresStore.open(fakePgDriver);
  return {
    store,
    exec: async (sqlText, params = []) => void sqlite.query(sqlText).run(...(params as never[])),
    count: async (sqlText, params = []) => (sqlite.query(sqlText).get(...(params as never[])) as { count: number } | null)?.count ?? 0,
  };
});

if (DATABASE_URL === undefined) {
  test.skip("Postgres: contracts, migrations, transactions, and servers sharing a database (set CRITIQS_TEST_POSTGRES_URL to run)", () => {});
  console.warn("Skipping the Postgres database tests: set CRITIQS_TEST_POSTGRES_URL to a Postgres database to run them.");
} else {
  await definePostgresTests(DATABASE_URL);
}

async function definePostgresTests(adminUrl: string) {
  const run = crypto.randomUUID().replace(/-/g, "").slice(0, 10);
  /** A database of this run's own, dropped at the end, so runs never see each other's data. */
  const databaseUrl = (name: string) => {
    const url = new URL(adminUrl);
    url.pathname = `/${name}`;
    return url.toString();
  };
  const admin = new Bun.SQL(adminUrl, { max: 2 });
  const databases: string[] = [];
  /** Roles a test created, dropped after the databases that granted them anything. */
  const roles: string[] = [];
  const createDatabase = async (suffix: string) => {
    const name = `critiqs_test_${run}_${suffix}`;
    await admin.unsafe(`CREATE DATABASE "${name}"`);
    // Throwaway test databases don't need crash durability; skipping WAL fsync waits on commit
    // preserves full ACID/SERIALIZABLE semantics while avoiding overlayfs commit stalls.
    await admin.unsafe(`ALTER DATABASE "${name}" SET synchronous_commit = off`);
    databases.push(name);
    return databaseUrl(name);
  };
  const ready = createDatabase("main");
  const closers: (() => Promise<void>)[] = [];
  const closeHandler = (handler: CritiqsHandler) => async () => {
    handler.close();
    await handler.store.close();
  };
  /** The driver every store uses, each in a schema of its own, opened as a server given a URL opens it. */
  const shared = await openPostgres(await ready);
  let schemas = 0;
  const freshSchema = () => `store_${++schemas}`;
  let poolSchemas = 0;
  const availableSchemas: string[] = [];
  const leasedSchemas: string[] = [];
  const touchedSchemas = new Set<string>();
  let resetTables: string[] | null = null;

  /**
   * Reuses a small pool of already-migrated schemas across sequential contract
   * tests instead of running 30+ DDL statements ~400 times (~30,000 relation
   * files). Each leased schema is truncated back to a clean initial state in
   * `afterEach`.
   */
  const leaseSchema = () => {
    const schema = availableSchemas.pop() ?? `pool_${++poolSchemas}`;
    leasedSchemas.push(schema);
    return schema;
  };

  async function resetSchema(schema: string) {
    await shared.transaction(async (client) => {
      await client.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
      const [migrated] = await client.query("SELECT 1 FROM pg_tables WHERE schemaname = $1 AND tablename = 'change_buckets'", [schema]);
      if (migrated === undefined) return;
      if (resetTables === null) {
        const rows = await client.query<{ tablename: string }>(
          "SELECT tablename FROM pg_tables WHERE schemaname = $1 AND tablename NOT IN ('critiqs_meta', 'change_buckets') ORDER BY tablename",
          [schema],
        );
        resetTables = rows.map((row) => row.tablename);
      }
      if (resetTables.length > 0) {
        const list = resetTables.map((table) => `"${schema}"."${table}"`).join(", ");
        await client.query(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
      }
      await client.query(
        `UPDATE "${schema}".change_buckets SET n = CASE WHEN bucket = 0 THEN (extract(epoch FROM pg_catalog.clock_timestamp()) * 1000)::bigint ELSE 0 END`,
      );
    });
  }

  afterEach(async () => {
    for (const close of closers.splice(0)) await close().catch(() => undefined);
    for (const schema of leasedSchemas.splice(0)) {
      if (touchedSchemas.delete(schema)) await resetSchema(schema);
      availableSchemas.push(schema);
    }
  });

  afterAll(async () => {
    for (const close of closers.splice(0)) await close().catch(() => undefined);
    await shared.close!();
    for (const name of databases) await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    for (const role of roles) await admin.unsafe(`DROP ROLE IF EXISTS "${role}"`);
    await admin.close();
  }, 120_000);

  function postgresBackend(plans?: Record<string, Plan>): ContractBackend {
    const live = { ...plans };
    const schema = leaseSchema();
    const store = new PostgresStore(shared, { schema, ...(plans === undefined ? {} : { plans: live }) });
    return {
      run: (operation) => {
        touchedSchemas.add(schema);
        return store.transaction(operation);
      },
      saveFile: (contentType, content = 64) => {
        touchedSchemas.add(schema);
        return store.saveFile(typeof content === "number" ? new Uint8Array(content) : content, contentType);
      },
      storeFile: async (data) => {
        touchedSchemas.add(schema);
        return await store.saveFile(new Uint8Array(await data.arrayBuffer()), data.type === "" ? null : data.type);
      },
      readFile: async (fileId) => {
        touchedSchemas.add(schema);
        const file = await store.readFile(fileId);
        return file === null ? null : new Blob([file.data as Uint8Array<ArrayBuffer>]);
      },
      withPlans: (next) => postgresBackend(next),
      changePlans: async (next) => {
        for (const name of Object.keys(live)) delete live[name];
        Object.assign(live, next);
      },
      deleteUser: async (userId) => {
        touchedSchemas.add(schema);
        await store.migrate();
        await shared.query(`DELETE FROM "${schema}".users WHERE id = $1`, [userId]);
      },
    };
  }

  defineContract("Postgres", () => postgresBackend());
  defineAiContract("Postgres", () => postgresBackend());
  defineOnboardingContract("Postgres", () => postgresBackend());
  defineDeveloperEmailContract("Postgres", () => postgresBackend());
  defineAddressContract("Postgres", () => postgresBackend());
  defineWorkspaceContract("Postgres", () => postgresBackend());
  defineProjectAccessContract("Postgres", () => postgresBackend());
  defineProjectDeletionContract("Postgres", () => postgresBackend());
  defineSqlProjectPurgeTests("Postgres", (plans) => {
    const schema = leaseSchema();
    touchedSchemas.add(schema);
    const store = new PostgresStore(shared, { schema, ...(plans === undefined ? {} : { plans }) });
    return {
      store,
      count: async (sql, params = []) => {
        await store.migrate();
        return await shared.transaction(async (client) => {
          await client.query(`SET LOCAL search_path TO "${schema}", pg_temp`);
          const [row] = await client.query<{ count: number }>(numberParameters(sql), params);
          return Number(row?.count ?? 0);
        });
      },
    };
  });
  defineSqlMaintenanceTests("Postgres", () => {
    const schema = leaseSchema();
    touchedSchemas.add(schema);
    const store = new PostgresStore(shared, { schema });
    return {
      store,
      exec: async (query, params = []) => {
        await store.migrate();
        await shared.transaction(async (client) => {
          await client.query(`SET LOCAL search_path TO "${schema}", pg_temp`);
          await client.query(numberParameters(query), params);
        });
      },
      count: async (query, params = []) => {
        await store.migrate();
        return await shared.transaction(async (client) => {
          await client.query(`SET LOCAL search_path TO "${schema}", pg_temp`);
          const [row] = await client.query<{ count: number }>(numberParameters(query), params);
          return Number(row?.count ?? 0);
        });
      },
    };
  });
  defineSitesContract("Postgres", () => postgresBackend());
  defineThumbnailsContract("Postgres", () => postgresBackend());
  defineWebhooksContract("Postgres", () => postgresBackend());

  for (const [name, driver] of [["Postgres", async () => shared], ["Postgres through pg", async () => {
    const pg = await openWithPg(await ready, () => import("pg"));
    closers.push(() => pg.close!());
    return pg;
  }]] as const) {
    defineSqlThreadListTests(name, async () => {
      const opened: PgDriver = await driver();
      const statements: string[] = [];
      const counted: PgDriver = {
        ...opened,
        transaction: (work) =>
          opened.transaction((client) =>
            work({
              query: (text, params) => {
                statements.push(text);
                return client.query<never>(text, params);
              },
            }),
          ),
      };
      return { store: new PostgresStore(counted, { schema: freshSchema() }), statements };
    });
  }

  test("Postgres: access that ends while a list is being read ends with the next request, whether each page is checked or only the first", async () => {
    const riley = reviewer("Riley");
    for (const read of [pagedThreads, operations.listAllThreads]) {
      const schema = freshSchema();
      const [store, elsewhere] = [new PostgresStore(shared, { schema }), new PostgresStore(shared, { schema })];
      const { projectId, removeRiley } = await membersOnly(store);
      await addThreads(store, projectId, 201);
      let removed = 0;
      const listed = await store.transaction((s) =>
        read(
          {
            ...s,
            threads: {
              ...s.threads,
              listVisible: async (...args) => {
                const result = await s.threads.listVisible(...args);
                // Another server removes Riley, and commits, once the first page is read.
                if (removed++ === 0) await elsewhere.transaction((other) => removeMember(other, reviewer("Dana"), removeRiley));
                return result;
              },
            },
          },
          riley,
          { projectId },
        ),
      );
      expect([listed.length, removed]).toEqual([201, read === pagedThreads ? 6 : 2]);
      await expect(store.transaction((s) => read(s, riley, { projectId }))).rejects.toThrow(ORGANIZATION_ONLY);
    }
  }, 30_000);

  const freshStore = () => new PostgresStore(shared, { schema: freshSchema() });

  test("Postgres: servers starting together create the schema once, and a newer database is refused", async () => {
    const schema = freshSchema();
    await Promise.all(Array.from({ length: 4 }, () => migrate(shared, schema)));
    await migrate(shared, schema);
    const version = async () => (await shared.query<{ value: string }>(`SELECT value FROM "${schema}".critiqs_meta WHERE key = 'schema_version'`))[0]!.value;
    expect(await version()).toBe(String(SCHEMA_VERSION));
    expect((await shared.query<{ count: number }>(`SELECT count(*) AS count FROM pg_tables WHERE schemaname = $1 AND tablename = 'projects_with_access'`, [schema]))[0]!.count).toBe(1);
    await shared.query(`UPDATE "${schema}".critiqs_meta SET value = $1 WHERE key = 'schema_version'`, [String(SCHEMA_VERSION + 1)]);
    await expect(migrate(shared, schema)).rejects.toThrow("upgrade Critiqs");
    await expect(new PostgresStore(shared, { schema }).transaction(async () => "never")).rejects.toThrow("upgrade Critiqs");
  });

  test("Postgres: upgrades a version 1 schema to add project soft-delete columns and indexes", async () => {
    const schema = freshSchema();
    const userId = `u_${"1".repeat(32)}`;
    const orgId = `o_${"1".repeat(32)}`;
    const memberId = `b_${"1".repeat(32)}`;
    const projectId = `p_${"1".repeat(32)}`;
    await shared.transaction(async (client) => {
      await client.query(`CREATE SCHEMA "${schema}"`);
      await client.query(`SET LOCAL search_path TO "${schema}"`);
      await client.query(`CREATE TABLE critiqs_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
      await client.query(MIGRATIONS[0]!);
      await client.query(`INSERT INTO critiqs_meta (key, value) VALUES ('schema_version', '1')`);
      await client.query(`INSERT INTO users (id, token, name, email) VALUES ($1, 'test|dana', 'Dana', 'dana@example.com')`, [userId]);
      await client.query(`INSERT INTO organizations (id, name, created_by, created_at) VALUES ($1, 'Dana', $2, 1000)`, [orgId, userId]);
      await client.query(`INSERT INTO memberships (id, organization_id, user_id, role, created_at) VALUES ($1, $2, $3, 'admin', 1000)`, [memberId, orgId, userId]);
      await client.query(`UPDATE users SET home_organization_id = $1 WHERE id = $2`, [orgId, userId]);
      await client.query(`INSERT INTO projects (id, name, tags, created_by, created_at, organization_id) VALUES ($1, 'Legacy', '[]', $2, 1000, $3)`, [projectId, userId, orgId]);
    });
    const store = await PostgresStore.open(shared, { schema });
    const version = (await shared.query<{ value: string }>(`SELECT value FROM "${schema}".critiqs_meta WHERE key = 'schema_version'`))[0]!.value;
    expect(version).toBe(String(SCHEMA_VERSION));
    const dana = { tokenIdentifier: "test|dana", name: "Dana", email: "dana@example.com", emailVerified: true, pictureUrl: null, profileVersion: null };
    expect((await store.transaction((s) => operations.getProject(s, dana, { projectId }))).name).toBe("Legacy");
    const deleted = await store.transaction((s) => projectDeletion.deleteProject(s, dana, { projectId }));
    expect(deleted.status).toBe("deleted");
    await expect(store.transaction((s) => operations.getProject(s, dana, { projectId }))).rejects.toThrow("does not exist");
    expect((await store.transaction((s) => projectDeletion.listDeletedProjects(s, dana))).projects.map((p) => p._id)).toEqual([projectId]);
    await store.transaction((s) => projectDeletion.restoreProject(s, dana, { projectId }));
    expect((await store.transaction((s) => operations.getProject(s, dana, { projectId }))).name).toBe("Legacy");
    expect((await store.transaction((s) => operations.getProject(s, dana, { projectId }))).startupVisibility).toBe("remember");
    await store.transaction((s) => operations.setStartupVisibility(s, dana, { projectId, startupVisibility: "hidden" }));
    expect((await store.transaction((s) => operations.getProject(s, dana, { projectId }))).startupVisibility).toBe("hidden");
  });

  test("Postgres: the version clients poll increases with every change, for every store on the database", async () => {
    const schema = freshSchema();
    const [first, second] = [new PostgresStore(shared, { schema }), new PostgresStore(shared, { schema })];
    const start = await first.readVersion();
    expect(start).toBeGreaterThan(Date.UTC(2026, 0, 1));
    await second.bumpVersion();
    expect(await first.readVersion()).toBe(start + 1);
    await Promise.all([first.bumpVersion(), second.bumpVersion()]);
    expect(await second.readVersion()).toBe(start + 3);
  });

  test("Postgres: Critiqs keeps its tables in its own schema, beside an app's tables of the same names", async () => {
    // The app's own users table, in the default schema.
    await shared.query("CREATE TABLE IF NOT EXISTS public.users (id SERIAL PRIMARY KEY, login TEXT)");
    const store = new PostgresStore(shared);
    const id = await store.transaction((s) => s.users.insert({ tokenIdentifier: `t|${run}`, name: "Dana", email: null, imageUrl: null }));
    expect(await store.transaction((s) => s.users.get(id))).toMatchObject({ name: "Dana" });
    const schemas = (await shared.query<{ schemaname: string }>("SELECT schemaname FROM pg_tables WHERE tablename = 'sessions'")).map((row) => row.schemaname);
    expect(schemas).toContain("critiqs");
    expect(schemas).not.toContain("public");
    expect((await shared.query<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'users' ORDER BY ordinal_position")).map((row) => row.column_name)).toEqual(["id", "login"]);
  });

  test("Postgres: a failed operation rolls back everything it wrote, leaving no rows", async () => {
    const schema = freshSchema();
    const store = new PostgresStore(shared, { schema });
    const dana = reviewer("Dana");
    await expect(
      store.transaction(async (s) => {
        const projectId = await operations.createProject(s, dana, { name: "Dropped" });
        await operations.createThread(s, dana, { projectId, anchor, body: "Gone", tags: [], capture: failed });
        throw new Error("Failed late");
      }),
    ).rejects.toThrow("Failed late");
    for (const table of ["users", "projects_with_access", "threads", "messages", "organizations"]) {
      expect((await shared.query<{ count: number }>(`SELECT count(*) AS count FROM "${schema}".${table}`))[0]!.count).toBe(0);
    }
    expect((await store.transaction((s) => operations.listMyProjects(s, dana, page))).page).toEqual([]);
  });

  test("Postgres: stored files keep their bytes and type, and IDs that aren't files read nothing", async () => {
    const store = freshStore();
    const bytes = new Uint8Array([0, 1, 2, 250, 255]);
    const id = await store.saveFile(bytes, "image/png");
    const file = await store.readFile(id);
    expect(file).toEqual({ data: bytes, contentType: "image/png" });
    expect(file!.data.constructor).toBe(Uint8Array);
    expect(await store.readFile(`f_${"0".repeat(32)}`)).toBeNull();
    for (const bad of ["../etc/passwd", "f_../../etc/passwd", `${id}'; DROP TABLE files; --`, "", "f_XYZ"]) expect(await store.readFile(bad)).toBeNull();
    // A file saved in a transaction is read in it before it commits, and gone when it rolls back.
    let rolledBack = "";
    await expect(
      store.transaction(async () => {
        rolledBack = await store.saveFile(new Uint8Array([9]), null);
        expect((await store.readFile(rolledBack))?.data).toEqual(new Uint8Array([9]));
        throw new Error("Undo");
      }),
    ).rejects.toThrow("Undo");
    expect(await store.readFile(rolledBack)).toBeNull();
  });

  test("Postgres: text keeps NUL characters and the character that escapes them", async () => {
    const store = freshStore();
    const name = "Da\u0000na  0";
    const id = await store.transaction((s) => s.users.insert({ tokenIdentifier: `t|${name}`, name, email: null, imageUrl: null }));
    expect(await store.transaction((s) => s.users.byToken(`t|${name}`))).toMatchObject({ _id: id, name });
  });

  test("Postgres: work started inside an operation joins its transaction, and a store kept after it refuses every call", async () => {
    const store = freshStore();
    const dana = reviewer("Dana");
    const fileId = await store.transaction(async () => {
      expect(await store.transaction(async () => "inner")).toBe("inner");
      return await store.saveFile(new Uint8Array([1]), "image/png");
    });
    expect((await store.readFile(fileId))?.contentType).toBe("image/png");
    await store.transaction(async () => {
      await store.transaction((s) => operations.createProject(s, dana, { name: "Kept" }));
    });
    await expect(
      store.transaction(async (s) => {
        await operations.createProject(s, dana, { name: "Dropped" });
        await store
          .transaction(async () => {
            throw new Error("Joined failure");
          })
          .catch(() => undefined);
      }),
    ).rejects.toThrow("Work joined to this Critiqs transaction failed");
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let child!: Promise<unknown>;
    await expect(
      store.transaction(async () => {
        child = store.transaction(async (s) => {
          await held;
          await operations.createProject(s, dana, { name: "Late" });
        });
        child.catch(() => undefined);
      }),
    ).rejects.toThrow("finished before work it started");
    release();
    await expect(child).rejects.toThrow("transaction has ended");
    let kept!: Parameters<Parameters<typeof store.transaction>[0]>[0];
    await store.transaction(async (s) => {
      kept = s;
    });
    await expect(Promise.resolve().then(() => kept.users.byToken("x"))).rejects.toThrow("transaction has ended");
    const names = (await store.transaction((s) => operations.listMyProjects(s, dana, page))).page.map((project) => project.name);
    expect(names).toEqual(["Kept"]);
  });

  test("Postgres: operations that change the same rows at once all count, retried when they conflict", async () => {
    const schema = freshSchema();
    // Two stores on one schema, like two servers on one database.
    const stores = [new PostgresStore(shared, { schema }), new PostgresStore(shared, { schema })];
    const count = (store: PostgresStore) =>
      store.transaction(async (s) => {
        const usage = await s.usage.find("clicks");
        if (usage === null) await s.usage.insert({ key: "clicks", count: 1 });
        else await s.usage.patch(usage._id, { count: usage.count + 1 });
      });
    await Promise.all(Array.from({ length: 24 }, (_, i) => count(stores[i % 2]!)));
    expect(await stores[0]!.transaction(async (s) => (await s.usage.find("clicks"))?.count)).toBe(24);
    // A retried create with one key makes one project, whichever server each attempt reached.
    const dana = reviewer("Dana");
    const ids = await Promise.all(
      Array.from({ length: 6 }, (_, i) => stores[i % 2]!.transaction((s) => operations.createProject(s, dana, { name: "Pilot", idempotencyKey: "create-1" }))),
    );
    expect(new Set(ids).size).toBe(1);
    expect((await stores[1]!.transaction((s) => operations.listMyProjects(s, dana, page))).page).toHaveLength(1);
  });

  test("Postgres: message search finds word beginnings and accents, and treats search syntax as text", async () => {
    const store = freshStore();
    const dana = reviewer("Dana");
    const projectId = await store.transaction((s) => operations.createProject(s, dana, { name: "P" }));
    const other = await store.transaction((s) => operations.createProject(s, dana, { name: "Q" }));
    await store.transaction((s) => operations.createThread(s, dana, { projectId, anchor, body: "Le café est fermé", tags: [], capture: failed }));
    await store.transaction((s) => operations.createThread(s, dana, { projectId, anchor, body: 'Weird "quote" OR NEAR(x)', tags: [], capture: failed }));
    await store.transaction((s) => operations.createThread(s, dana, { projectId: other, anchor, body: "Café elsewhere", tags: [], capture: failed }));
    const search = (terms: string[]) => store.transaction(async (s) => (await s.messages.search(projectId, terms, 10)).map((message) => message.body));
    expect(await search(["cafe"])).toEqual(["Le café est fermé"]);
    expect(await search(["CAFÉ"])).toEqual(["Le café est fermé"]);
    expect(await search(["ferm"])).toEqual(["Le café est fermé"]);
    expect(await search(["est fermé"])).toEqual(["Le café est fermé"]);
    expect(await search(['"quote"', "NEAR(x)"])).toEqual(['Weird "quote" OR NEAR(x)']);
    expect(await search(["absent"])).toEqual([]);
    expect(await search(["'); DROP TABLE messages; --"])).toEqual([]);
    // The search uses the index on folded words.
    const plan = await shared.transaction(async (client) => {
      await client.query(`SET LOCAL search_path TO "${schemaOf(store)}"`);
      await client.query("SET LOCAL enable_seqscan = off");
      const rows = await client.query<{ "QUERY PLAN": string }>(
        "EXPLAIN SELECT * FROM messages WHERE critiqs_search_vector(body) @@ to_tsquery('simple', 'cafe:*')",
      );
      return rows.map((row) => row["QUERY PLAN"]).join("\n");
    });
    expect(plan).toContain("messages_search");
  });

  test("Postgres: pg (node-postgres) runs the store too, with numbers, bytes, and transactions", async () => {
    const pg = await openWithPg(await ready, () => import("pg"));
    closers.push(() => pg.close!());
    const store = new PostgresStore(pg, { schema: freshSchema() });
    const dana = reviewer("Dana");
    const projectId = await store.transaction((s) => operations.createProject(s, dana, { name: "Over pg" }));
    const project = await store.transaction((s) => s.projects.get(projectId));
    expect(project).toMatchObject({ name: "Over pg" });
    expect(typeof project!.createdAt).toBe("number");
    const fileId = await store.saveFile(new Uint8Array([7, 8]), "image/png");
    const file = await store.readFile(fileId);
    expect(file).toEqual({ data: new Uint8Array([7, 8]), contentType: "image/png" });
    expect(file!.data.constructor).toBe(Uint8Array);
    await expect(
      store.transaction(async (s) => {
        await operations.createProject(s, dana, { name: "Dropped" });
        throw new Error("Undo");
      }),
    ).rejects.toThrow("Undo");
    await Promise.all(
      Array.from({ length: 8 }, () =>
        store.transaction(async (s) => {
          const usage = await s.usage.find("n");
          if (usage === null) await s.usage.insert({ key: "n", count: 1 });
          else await s.usage.patch(usage._id, { count: usage.count + 1 });
        }),
      ),
    );
    expect(await store.transaction(async (s) => (await s.usage.find("n"))?.count)).toBe(8);
    expect((await store.transaction((s) => operations.listMyProjects(s, dana, page))).page.map((p) => p.name)).toEqual(["Over pg"]);
    // A single connected Client runs transactions one at a time.
    const { default: pgModule } = (await import("pg")) as unknown as { default: { Client: new (config: { connectionString: string }) => import("pg").Client } };
    const client = new pgModule.Client({ connectionString: await ready });
    await client.connect();
    closers.push(() => client.end());
    const single = new PostgresStore(pgDriver(client), { schema: freshSchema() });
    const both = await Promise.all([
      single.transaction((s) => operations.createProject(s, dana, { name: "One" })),
      single.transaction((s) => operations.createProject(s, dana, { name: "Two" })),
    ]);
    expect(both).toHaveLength(2);
  });

  /** pg's Pool and Client, for tests that need a connection of their own. */
  const pgModule = async () =>
    ((await import("pg")) as unknown as {
      default: {
        Pool: new (config: { connectionString: string; max?: number; types?: { getTypeParser(type: number, format: "text"): unknown } }) => import("pg").Pool;
        Client: new (config: { connectionString: string }) => import("pg").Client;
        types: { getTypeParser(type: number, format: "text"): unknown };
      };
    }).default;
  const user = (tokenIdentifier: string) => ({ tokenIdentifier, name: tokenIdentifier, email: null, imageUrl: null });

  test("Postgres: a pg pool opened from a URL keeps working after the database ends an idle connection", async () => {
    const url = await createDatabase("idle");
    const driver = await openWithPg(url, () => import("pg"));
    closers.push(() => driver.close!());
    const [{ pid }] = (await driver.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")) as [{ pid: number }];
    const original = console.error;
    const logged = new Promise<unknown[]>((resolve) => (console.error = (...args: unknown[]) => resolve(args)));
    try {
      // As when the database restarts or an administrator ends idle sessions: pg reports it on the pool, outside any request.
      await admin.unsafe("SELECT pg_terminate_backend($1)", [pid]);
      expect(String((await logged)[0])).toContain("lost an idle Postgres connection");
    } finally {
      console.error = original;
    }
    expect(await driver.query<{ one: number }>("SELECT 1::bigint AS one")).toEqual([{ one: 1 }]);
  });

  test("Postgres: an app's temporary table on a shared connection never stands in for Critiqs's own", async () => {
    const pg = await pgModule();
    // One connection, shared with the app, as a pool the app passes in may be.
    const pool = new pg.Pool({ connectionString: await ready, max: 1 });
    closers.push(() => pool.end());
    const schema = freshSchema();
    const store = await PostgresStore.open(pgDriver(pool as never), { schema });
    await pool.query(`CREATE TEMP TABLE users (LIKE "${schema}".users INCLUDING ALL)`);
    await pool.query("INSERT INTO pg_temp.users (id, token, name) VALUES ('u_app', 'app-token', 'App')");
    await store.transaction((s) => s.users.insert(user("critiqs-token")));
    expect(await store.transaction((s) => s.users.byToken("critiqs-token"))).toMatchObject({ name: "critiqs-token" });
    expect(await store.transaction((s) => s.users.byToken("app-token"))).toBeNull();
    const counts = await pool.query(`SELECT (SELECT count(*)::int FROM "${schema}".users) AS critiqs, (SELECT count(*)::int FROM pg_temp.users) AS app`);
    expect(counts.rows[0]).toEqual({ critiqs: 1, app: 1 });
  });

  /** A database URL through a relay that counts round trips: each time the client sends after hearing from the server. */
  const countTrips = async (url: string) => {
    const target = new URL(url);
    let trips = 0;
    const relay = createServer((client) => {
      const server = connectSocket(Number(target.port || 5432), target.hostname);
      let heard = true;
      client.on("data", (chunk) => {
        if (heard) trips++;
        heard = false;
        server.write(chunk);
      });
      server.on("data", (chunk) => {
        heard = true;
        client.write(chunk);
      });
      for (const [from, to] of [[client, server], [server, client]] as const) from.on("error", () => to.destroy()).on("close", () => to.destroy());
    });
    await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
    closers.push(async () => void relay.close());
    const relayed = new URL(url);
    relayed.hostname = "127.0.0.1";
    relayed.port = String((relay.address() as { port: number }).port);
    return {
      url: relayed.toString(),
      /** The fewest round trips `work` takes over a few runs, so one that opens a connection doesn't count. */
      fewest: async (work: () => Promise<unknown>) => {
        const runs: number[] = [];
        for (let run = 0; run < 5; run++) {
          trips = 0;
          await work();
          runs.push(trips);
        }
        return Math.min(...runs);
      },
    };
  };

  test("Postgres: every driver's transactions are serializable in Critiqs's schema alone; the built-in ones start with one round trip less", async () => {
    const { url, fewest } = await countTrips(await ready);
    const pg = await pgModule();
    const bun = new Bun.SQL({ url, max: 1, bigint: true });
    const pool = new pg.Pool({ connectionString: url, max: 1 });
    // Bigints as numbers, as a host's own driver has to return them.
    const types = { getTypeParser: (type: number, format: "text") => (type === 20 || type === 1700 ? Number : pg.types.getTypeParser(type, format)) };
    const customPool = new pg.Pool({ connectionString: url, max: 1, types });
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    const opened = { bun: await openPostgres(url), pg: await openWithPg(url, () => import("pg")) };
    closers.push(() => bun.close(), () => pool.end(), () => customPool.end(), () => client.end(), () => opened.bun.close!(), () => opened.pg.close!());

    /** What a host's own driver was sent in its last transaction. */
    let sent: string[] = [];
    type Query = (text: string, params: unknown[]) => Promise<unknown[]>;
    type Queryable = { query(config: { name?: string; text: string; values: unknown[] }): Promise<{ rows: unknown[] }> };
    const custom = (send: (target: Queryable) => Query): PgDriver => {
      const queries = (target: Queryable) => ({ query: async <T>(text: string, params: unknown[] = []) => (await send(target)(text, params)) as T[] });
      return {
        ...queries(customPool as never),
        transaction: async (work) => {
          const connection = await customPool.connect();
          try {
            await connection.query("BEGIN");
            sent = [];
            const { query } = queries(connection as never);
            const result = await work({ query: (text, params) => (sent.push(text), query(text, params)) });
            await connection.query("COMMIT");
            return result;
          } catch (error) {
            await connection.query("ROLLBACK");
            throw error;
          } finally {
            connection.release();
          }
        },
      };
    };
    const builtIn = pgDriver(pool as never);
    const cases: { name: string; driver: PgDriver; trips: number; custom?: true }[] = [
      { name: "Bun.SQL from a URL", driver: opened.bun, trips: 3 },
      { name: "pg from a URL", driver: opened.pg, trips: 3 },
      { name: "a pg Pool", driver: builtIn, trips: 3 },
      { name: "a pg Client", driver: pgDriver(client), trips: 3 },
      { name: "a host's Bun.SQL", driver: bunPgDriver(bun), trips: 4 },
      // A `begin` that takes work alone, as `bunPgDriver`'s types say.
      { name: "a wrapped Bun.SQL", driver: bunPgDriver({ unsafe: (text, params) => bun.unsafe(text, params), begin: (work) => bun.begin(work) }), trips: 4 },
      { name: "a wrapped built-in driver", driver: { ...builtIn, transaction: (work) => builtIn.transaction((c) => work({ query: (text, params) => c.query(text, params) })) }, trips: 4 },
      // Postgres refuses several statements in one prepared statement; pg answers several with a list, which has no rows.
      { name: "prepared statements", driver: custom((c) => async (text, values) => (await c.query({ name: `q${Bun.hash(text)}`, text, values })).rows), trips: 4, custom: true },
      { name: "rows read directly", driver: custom((c) => async (text, values) => (await c.query({ text, values })).rows.map((row) => row)), trips: 4, custom: true },
    ];
    const settings = "SELECT current_setting('transaction_isolation') AS isolation, current_setting('search_path') AS path";
    const [defaults] = await shared.query<{ isolation: string; path: string }>(settings);
    expect(defaults!.isolation).toBe("read committed");

    for (const { name, driver, trips, custom } of cases) {
      // Migrated ahead of time, as on every start but the first, in a schema whose name needs its quoting.
      const schema = `${freshSchema()} "odd"; $1 ? 'x' -- \\`;
      const quoted = `"${schema.replaceAll('"', '""')}"`;
      await migrate(shared, schema);
      // Each new person's row records the settings of the transaction that added it.
      await shared.query(
        `ALTER TABLE ${quoted}.users ADD COLUMN isolation TEXT DEFAULT current_setting('transaction_isolation'), ADD COLUMN path TEXT DEFAULT current_setting('search_path')`,
      );
      const store = await PostgresStore.open(driver, { schema });
      expect({ name, trips: await fewest(() => store.transaction(async () => undefined)) }).toEqual({ name, trips });
      if (custom) expect({ name, sent }).toEqual({ name, sent: ["SET TRANSACTION ISOLATION LEVEL SERIALIZABLE", `SET LOCAL search_path TO ${quoted}, pg_temp`] });

      await store.transaction((s) => s.users.insert(user("first")));
      const duplicate = await store
        .transaction(async (s) => {
          await s.users.insert(user("rolled-back"));
          await s.users.insert(user("first"));
        })
        .catch((error: unknown) => error);
      expect({ name, code: sqlState(duplicate) }).toEqual({ name, code: "23505" });
      await store.transaction((s) => s.users.insert(user("after-a-rollback")));

      // Another server changes the row between this operation's read and its write, so the first attempt can't commit.
      const other = new PostgresStore(shared, { schema });
      await other.transaction((s) => s.usage.insert({ key: "n", count: 1 }));
      const add = async (s: Parameters<Parameters<typeof store.transaction>[0]>[0], between?: () => Promise<unknown>) => {
        const usage = (await s.usage.find("n"))!;
        await between?.();
        await s.usage.patch(usage._id, { count: usage.count + 1 });
      };
      let attempts = 0;
      await store.transaction(async (s) => {
        await s.users.insert(user("retried"));
        await add(s, ++attempts === 1 ? () => other.transaction((o) => add(o)) : undefined);
      });
      expect({ name, attempts, count: await other.transaction(async (s) => (await s.usage.find("n"))?.count) }).toEqual({ name, attempts: 2, count: 3 });

      const rows = await shared.query(`SELECT token, isolation, path FROM ${quoted}.users ORDER BY seq`);
      expect({ name, rows }).toEqual({
        name,
        rows: ["first", "after-a-rollback", "retried"].map((token) => ({ token, isolation: "serializable", path: `${quoted}, pg_temp` })),
      });
      // Neither the next query nor the host's own transaction on the driver keeps anything.
      for (let i = 0; i < 12; i++) expect({ name, next: await driver.query(settings) }).toEqual({ name, next: [defaults] });
      expect({ name, own: await driver.transaction((c) => c.query(settings)) }).toEqual({ name, own: [defaults] });
    }
  });

  test("Postgres: a transaction whose isolation or search path can't be set fails before its work starts", async () => {
    const pool = new (await pgModule()).Pool({ connectionString: await ready, max: 1 });
    closers.push(() => pool.end());
    // Postgres refuses the statement that names the setting, over the built-in path and over a host's wrapper of it.
    let wrong: [string, string] | null = null;
    const change = (text: string) => (wrong === null ? text : text.replace(...wrong));
    const overPool = pgDriver({
      query: (config) => pool.query(config),
      connect: async () => {
        const connection = await pool.connect();
        return { query: (config) => connection.query({ ...config, text: change(config.text) }), release: (error) => connection.release(error) };
      },
    });
    const wrapped: PgDriver = { ...shared, transaction: (work) => shared.transaction((c) => work({ query: (text, params) => c.query(change(text), params) })) };
    for (const [name, driver] of [["pg", overPool], ["wrapped Bun.SQL", wrapped]] as const) {
      const store = await PostgresStore.open(driver, { schema: freshSchema() });
      for (const [setting, code] of [["SERIALIZABLE", "42601"], ["search_path", "22023"]] as const) {
        wrong = [setting, setting === "SERIALIZABLE" ? "UNKNOWN" : "work_mem"];
        let started = false;
        const error = await store.transaction(async () => void (started = true)).catch((caught: unknown) => caught);
        wrong = null;
        expect({ name, setting, started, code: sqlState(error) }).toEqual({ name, setting, started: false, code });
        expect(await store.transaction((s) => s.users.byToken("nobody"))).toBeNull();
      }
    }
  });

  test("Postgres: an operation that catches a failed statement fails, and a duplicate key isn't retried", async () => {
    const pg = await openWithPg(await ready, () => import("pg"));
    closers.push(() => pg.close!());
    for (const [name, driver] of [["Bun.SQL", shared], ["pg", pg]] as const) {
      const store = new PostgresStore(driver, { schema: freshSchema() });
      await store.transaction((s) => s.users.insert(user("existing")));
      let attempts = 0;
      let caught: unknown = null;
      // Postgres refuses the rest of a transaction after a failed statement, and rolls it back at COMMIT.
      const outcome = store.transaction(async (s) => {
        attempts++;
        await s.users.insert(user("written-before-the-failure"));
        await s.users.insert(user("existing")).catch((error: unknown) => void (caught = error));
        return "reported success";
      });
      await expect(outcome).rejects.toThrow();
      expect({ name, attempts, caught: sqlState(caught) }).toEqual({ name, attempts: 1, caught: "23505" });
      expect(await store.transaction((s) => s.users.byToken("written-before-the-failure"))).toBeNull();
      // A duplicate key fails the same way every time, so it fails once.
      let duplicates = 0;
      const duplicate = await store
        .transaction((s) => {
          duplicates++;
          return s.users.insert(user("existing"));
        })
        .catch((error: unknown) => error);
      expect({ name, duplicates, code: sqlState(duplicate) }).toEqual({ name, duplicates: 1, code: "23505" });
    }
  });

  test("Postgres: an operation that catches a failed statement fails over a pg wrapper that leaves out command tags", async () => {
    const pg = await pgModule();
    const pool = new pg.Pool({ connectionString: await ready, max: 2 });
    closers.push(() => pool.end());
    // As a host's wrapper around pg might: each result's rows and fields, without the command tag COMMIT answers with.
    const bare =
      (query: (config: { text: string; values: unknown[] }) => Promise<import("pg").QueryResult | import("pg").QueryResult[]>) =>
      async (config: { text: string; values: unknown[] }) => {
        const results = await query(config);
        return (Array.isArray(results) ? results : [results]).map(({ rows, fields }) => ({ rows, fields })).at(-1)!;
      };
    // A minimal wrapper matching only the published `PgPool` interface (query + connect, no totalCount/idleCount, no command tags),
    // including one with its own host lifecycle `release()` method.
    let checkedOut = 0;
    const wrapper: PgPool & { release(): void } = {
      query: bare((config) => pool.query(config)),
      connect: async () => {
        checkedOut++;
        const connection = await pool.connect();
        return { query: bare((config) => connection.query(config)), release: (error) => connection.release(error) };
      },
      release: () => undefined,
    };
    const store = new PostgresStore(pgDriver(wrapper), { schema: freshSchema() });
    await store.transaction((s) => s.users.insert(user("existing")));
    expect(checkedOut).toBeGreaterThan(0);
    let caught: unknown = null;
    const outcome = await store
      .transaction(async (s) => {
        await s.users.insert(user("written-before-the-failure"));
        await s.users.insert(user("existing")).catch((error: unknown) => void (caught = error));
        return "reported success";
      })
      .catch((error: unknown) => error);
    expect({ caught: sqlState(caught), outcome: sqlState(outcome) }).toEqual({ caught: "23505", outcome: "25P02" });
    expect(await store.transaction((s) => s.users.byToken("written-before-the-failure"))).toBeNull();
    // Work without a failed statement still commits over the same wrapper.
    await store.transaction((s) => s.users.insert(user("saved")));
    expect(await store.transaction((s) => s.users.byToken("saved"))).toMatchObject({ name: "saved" });
  });

  test("Postgres: a change's new version stays hidden until the change commits, then shows with it", async () => {
    const pg = await openWithPg(await ready, () => import("pg"));
    closers.push(() => pg.close!());
    for (const [name, driver] of [["Bun.SQL", shared], ["pg", pg]] as const) {
      const schema = freshSchema();
      const [writer, poller] = [new PostgresStore(driver, { schema }), new PostgresStore(driver, { schema })];
      const start = await poller.readVersion();
      let bumped!: () => void;
      const moved = new Promise<void>((resolve) => (bumped = resolve));
      let commit!: () => void;
      const held = new Promise<void>((resolve) => (commit = resolve));
      const writing = writer.transaction(async (s) => {
        await s.users.insert(user("dana"));
        await writer.bumpVersion();
        bumped();
        await held;
      });
      try {
        await moved;
        // A poller between the bump and the commit sees neither the new version nor the change.
        expect({ name, version: await poller.readVersion(), dana: await poller.transaction((s) => s.users.byToken("dana")) }).toEqual({ name, version: start, dana: null });
      } finally {
        commit();
        await writing;
      }
      expect({ name, version: await poller.readVersion(), dana: (await poller.transaction((s) => s.users.byToken("dana")))?.name }).toEqual({ name, version: start + 1, dana: "dana" });
      // A change that fails after moving the version takes the new version with it.
      await expect(
        writer.transaction(async (s) => {
          await s.users.insert(user("lee"));
          await writer.bumpVersion();
          throw new Error("Failed late");
        }),
      ).rejects.toThrow("Failed late");
      expect({ name, version: await poller.readVersion(), lee: await poller.transaction((s) => s.users.byToken("lee")) }).toEqual({ name, version: start + 1, lee: null });
    }
  });

  test("Postgres: a single pg.Client serializes version reads behind an open write transaction instead of reading uncommitted bumps", async () => {
    const pg = await pgModule();
    const client = new pg.Client({ connectionString: await ready });
    await client.connect();
    closers.push(() => client.end());
    const schema = freshSchema();
    const singleStore = new PostgresStore(pgDriver(client), { schema });
    const pooledStore = new PostgresStore(shared, { schema });
    const start = await pooledStore.readVersion();
    let bumped!: () => void;
    const moved = new Promise<void>((resolve) => (bumped = resolve));
    let commit!: () => void;
    const held = new Promise<void>((resolve) => (commit = resolve));
    const writing = singleStore.transaction(async (s) => {
      await s.users.insert(user("dana"));
      await singleStore.bumpVersion();
      bumped();
      await held;
    });
    await moved;
    let polledEarly = false;
    const pollOnSingle = singleStore.readVersion().then((v) => {
      polledEarly = true;
      return v;
    });
    // Give the event loop a tick: the single-client poll must wait behind the open transaction, not read uncommitted state.
    await Bun.sleep(25);
    expect(polledEarly).toBe(false);
    expect(await pooledStore.readVersion()).toBe(start);
    commit();
    await writing;
    expect(await pollOnSingle).toBe(start + 1);
    expect(await pooledStore.readVersion()).toBe(start + 1);
  });

  test("Postgres: changes committing at once each move the version once, and a poller never sees a version ahead of its change", async () => {
    const schema = freshSchema();
    const store = new PostgresStore(shared, { schema });
    const start = await store.readVersion();
    // Analyzed, a table this small is read by scanning it whole, unless a statement finds its row through the key.
    await shared.query(`ANALYZE "${schema}".change_buckets`);
    const writes = 48;
    let attempts = 0;
    const users = async () => (await shared.query<{ n: number }>(`SELECT count(*)::bigint AS n FROM "${schema}".users`))[0]!.n;
    let writing = true;
    const seen: { version: number; users: number }[] = [];
    const polling = (async () => {
      while (writing) {
        const version = await store.readVersion();
        seen.push({ version, users: await users() });
      }
    })();
    await Promise.all(
      Array.from({ length: writes }, (_, index) =>
        store.transaction(async (s) => {
          attempts++;
          await s.users.insert(user(`writer-${index}`));
          await store.bumpVersion();
        }),
      ),
    );
    writing = false;
    await polling;
    // Changes on different connections count in different rows, so they rarely run again; scanning the whole table
    // would make nearly every one conflict with the others and run three or four times.
    expect(attempts).toBeLessThan(writes * 1.5);
    expect({ version: await store.readVersion(), users: await users() }).toEqual({ version: start + writes, users: writes });
    expect(seen.length).toBeGreaterThan(0);
    // Each version a poller saw came after the one before it, and every change it counts was already readable.
    for (const [index, sample] of seen.entries()) {
      if (index > 0) expect(sample.version).toBeGreaterThanOrEqual(seen[index - 1]!.version);
      expect(sample.users).toBeGreaterThanOrEqual(sample.version - start);
    }
  });

  test("Postgres: a change and the version clients poll commit together; when the version can't move, the change rolls back", async () => {
    const url = await createDatabase("revision");
    const role = `critiqs_test_${run}_writer`;
    const identify = () => ({ id: "dana", name: "Dana", email: "dana@example.com" });
    const owner = await createCritiqsHandler({ database: url, identify });
    closers.push(closeHandler(owner));
    await admin.unsafe(`CREATE ROLE "${role}" LOGIN PASSWORD 'writer'`);
    roles.push(role);
    const ownerSql = new Bun.SQL(url, { max: 1 });
    closers.push(() => ownerSql.close());
    await ownerSql.unsafe(
      `GRANT USAGE, CREATE ON SCHEMA critiqs TO "${role}"; GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA critiqs TO "${role}"; GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA critiqs TO "${role}"`,
    );
    const writerUrl = new URL(url);
    writerUrl.username = role;
    writerUrl.password = "writer";
    const writer = await createCritiqsHandler({ database: writerUrl.toString(), identify });
    closers.push(closeHandler(writer));
    const dana = browser(writer);
    const version = async () => (await (await owner.fetch(new Request(`${SITE}/critiqs/changes`))).json()).version as number;
    const projectId = (await dana.api("createProject", { name: "Pilot" })).body.value as string;
    const before = await version();
    const comments = async (body: string) => (await ownerSql.unsafe("SELECT count(*)::int AS n FROM critiqs.messages WHERE body = $1", [body]))[0].n as number;
    await ownerSql.unsafe(`REVOKE UPDATE ON critiqs.change_buckets FROM "${role}"`);
    const original = console.error;
    console.error = () => {};
    try {
      const response = await dana.api("createThread", { projectId, anchor, body: "Never announced", tags: [], capture: failed });
      expect(response.status).toBe(500);
    } finally {
      console.error = original;
    }
    expect(await comments("Never announced")).toBe(0);
    expect(await version()).toBe(before);
    // Once the version can move again, so can changes.
    await ownerSql.unsafe(`GRANT UPDATE ON critiqs.change_buckets TO "${role}"`);
    expect((await dana.api("createThread", { projectId, anchor, body: "Announced", tags: [], capture: failed })).status).toBe(200);
    expect(await comments("Announced")).toBe(1);
    expect(await version()).toBeGreaterThan(before);
  });

  test("Postgres: servers starting together create the schema once where transactions default to serializable", async () => {
    const url = await createDatabase("serializable");
    await admin.unsafe(`ALTER DATABASE "${new URL(url).pathname.slice(1)}" SET default_transaction_isolation = 'serializable'`);
    const sql = new Bun.SQL({ url, max: 4, bigint: true });
    closers.push(() => sql.close());
    const driver = bunPgDriver(sql);
    expect(await driver.query("SHOW default_transaction_isolation")).toEqual([{ default_transaction_isolation: "serializable" }]);
    // The first server holds the migration lock until the second is waiting for it.
    let locked!: () => void;
    let release!: () => void;
    const holding = new Promise<void>((resolve) => (locked = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    const paused: PgDriver = {
      query: driver.query,
      transaction: (work) =>
        driver.transaction((client) =>
          work({
            query: async (text, params) => {
              const rows = await client.query(text, params);
              if (text.includes("pg_advisory_xact_lock")) {
                locked();
                await released;
              }
              return rows as never;
            },
          }),
        ),
    };
    const schema = freshSchema();
    const first = migrate(paused, schema);
    await holding;
    const second = migrate(driver, schema).then(
      () => "ready",
      (error: unknown) => error,
    );
    let waiting = false;
    for (let i = 0; i < 500 && !waiting; i++) {
      const [row] = await driver.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND wait_event = 'advisory'",
      );
      waiting = row!.n > 0;
      if (!waiting) await Bun.sleep(10);
    }
    release();
    expect(waiting).toBe(true);
    await first;
    expect(await second).toBe("ready");
    expect(await driver.query(`SELECT value FROM "${schema}".critiqs_meta WHERE key = 'schema_version'`)).toEqual([{ value: String(SCHEMA_VERSION) }]);
  });

  /** Two servers on one fresh database, as two instances of an app behind a load balancer. */
  async function twoServers() {
    const url = await createDatabase(`http_${databases.length}`);
    const mail: MailMessage[][] = [[], []];
    const servers: CritiqsHandler[] = [];
    for (const sent of mail) {
      const handler = await createCritiqsHandler({ database: url, mailer: { send: async (message) => void sent.push(message) } });
      closers.push(closeHandler(handler));
      servers.push(handler);
    }
    return { a: servers[0]!, b: servers[1]!, mail };
  }

  test("Postgres: two servers on one database share sign-ins, sessions, and the changes clients poll", async () => {
    const { a, b, mail } = await twoServers();
    const version = async (handler: CritiqsHandler) => (await (await handler.fetch(new Request(`${SITE}/critiqs/changes`))).json()).version as number;
    const before = await version(b);
    expect(await version(a)).toBe(before);
    // Signed in on one server, the session works on the other.
    const dana = await signIn(a, mail[0]!, "dana@example.com", "Dana");
    const onB = browser(b);
    for (const [name, value] of dana.jar) onB.jar.set(name, value);
    expect((await (await onB.request("/critiqs/me")).json()).reviewer).toMatchObject({ name: "Dana", email: "dana@example.com" });
    const projectId = (await dana.api("createProject", { name: "Pilot" })).body.value as string;
    // A change made through one server is seen at once by clients polling the other.
    const changed = await version(b);
    expect(changed).toBeGreaterThan(before);
    expect((await onB.api("myProjects")).body.value.map((project: { _id: string }) => project._id)).toEqual([projectId]);
    const added = await onB.request("/critiqs/api/createThread", {
      method: "POST",
      headers: { "X-Critiqs-Request": "1", "Content-Type": "application/json", Origin: SITE },
      body: JSON.stringify({ projectId, anchor, body: "From B", tags: [], capture: failed }),
    });
    expect(added.status).toBe(200);
    expect(await version(a)).toBeGreaterThan(changed);
    // Its answer names the version it left, the one either server's clients poll; a read names none.
    expect(added.headers.get("X-Critiqs-Version")).toBe(String(await version(a)));
    const read = await onB.request("/critiqs/api/threads", {
      method: "POST",
      headers: { "X-Critiqs-Request": "1", "Content-Type": "application/json", Origin: SITE },
      body: JSON.stringify({ projectId }),
    });
    expect([read.status, read.headers.get("X-Critiqs-Version")]).toEqual([200, null]);
    // Signing out on either server ends the session on both.
    expect((await onB.request("/critiqs/auth/sign-out", { method: "POST", headers: { "X-Critiqs-Request": "1", Origin: SITE } })).status).toBe(200);
    expect((await (await dana.request("/critiqs/me")).json()).reviewer).toBeNull();
  });

  /** Ways a session ends while a request that began with it is still running, as SQL another connection commits. */
  const sessionEnds: Record<string, string> = {
    "signed out": "DELETE FROM critiqs.sessions",
    expired: "UPDATE critiqs.sessions SET ends_at = 1",
    // Their session still stored, as if the row outlived them.
    deleted: "DELETE FROM critiqs.users",
  };

  /**
   * Dana's project with one thread, on a server whose transactions `step` watches: it is awaited before each
   * statement and before "COMMIT", with a way to run one on the same connection, and the attempt's number since
   * `watch` was called.
   */
  async function watchedServer(library: "Bun.SQL" | "pg") {
    const url = await createDatabase(`session_${databases.length}`);
    const driver = library === "pg" ? await openWithPg(url, () => import("pg")) : await openPostgres(url);
    /** Another server's connection. */
    const elsewhere = await openPostgres(url);
    type Step = (sql: string, attempt: number, run: (sql: string) => Promise<unknown>) => Promise<void> | void;
    let step: Step = () => {};
    let attempts = 0;
    const mail: MailMessage[] = [];
    const handler = await createCritiqsHandler({
      database: {
        ...driver,
        transaction: (work) => {
          const attempt = ++attempts;
          return driver.transaction(async (client) => {
            const result = await work({
              query: async (text, params) => {
                await step(text, attempt, (sql) => client.query(sql));
                return await client.query<never>(text, params);
              },
            });
            await step("COMMIT", attempt, (sql) => client.query(sql));
            return result;
          });
        },
      },
      mailer: { send: async (message) => void mail.push(message) },
    });
    closers.push(async () => {
      handler.close();
      await driver.close!();
      await elsewhere.close!();
    });
    const dana = await signIn(handler, mail, "dana@example.com", "Dana");
    const projectId = (await dana.api("createProject", { name: "Pilot", reviewAccess: "anyone" })).body.value as string;
    const threadId = (await dana.api("createThread", { projectId, anchor, body: "Before", tags: [], capture: failed })).body.value as string;
    await handler.deliverWebhooks();
    const fileId = await handler.store.saveFile(new Uint8Array([137, 80, 78, 71]), "image/png");
    await elsewhere.query("UPDATE critiqs.threads SET capture = $1", [JSON.stringify({ status: "captured", fileId })]);
    // So a person can be deleted while their session is still stored.
    await elsewhere.query("ALTER TABLE critiqs.sessions DROP CONSTRAINT sessions_user_id_fkey");
    for (const table of ["sessions", "users", "messages"]) await elsewhere.query(`CREATE TABLE saved_${table} AS SELECT * FROM critiqs.${table}`);
    const post = async (name: string, args: Record<string, unknown>) => {
      const { status, body } = await dana.api(name, args);
      return { status, text: JSON.stringify(body) };
    };
    const get = async (path: string) => {
      const response = await dana.request(path);
      return { status: response.status, text: await response.text() };
    };
    return {
      elsewhere,
      calls: {
        threads: () => post("threads", { projectId }),
        thread: () => post("thread", { threadId }),
        capture: () => get(`/critiqs/capture?threadId=${threadId}`),
        me: () => get("/critiqs/me"),
      },
      /** Puts back the session, its person, and the thread's one message. */
      restore: async () => {
        for (const table of ["sessions", "users", "messages"]) {
          await elsewhere.query(`DELETE FROM critiqs.${table}`);
          await elsewhere.query(`INSERT INTO critiqs.${table} OVERRIDING SYSTEM VALUE SELECT * FROM saved_${table}`);
        }
      },
      /** Runs `call` while `next` watches its transactions; returns its answer and how many it took. */
      watch: async (call: () => Promise<{ status: number; text: string }>, next: Step) => {
        attempts = 0;
        step = next;
        try {
          return { ...(await call()), attempts };
        } finally {
          step = () => {};
        }
      },
    };
  }

  for (const library of ["Bun.SQL", "pg"] as const) {
    test(`Postgres: a read that conflicts runs again as nobody once its session has ended, and shows nothing (${library})`, async () => {
      const { elsewhere, calls, restore, watch } = await watchedServer(library);
      for (const [how, end] of Object.entries(sessionEnds)) {
        for (const name of ["threads", "thread", "capture", "me"] as const) {
          await restore();
          const answer = await watch(calls[name], async (sql, attempt, run) => {
            if (attempt !== 1 || sql !== "COMMIT") return;
            // Everything was read for Dana; the session ends elsewhere, then Postgres refuses this attempt.
            await elsewhere.query(end);
            await run("DO $$ BEGIN RAISE EXCEPTION 'conflict' USING ERRCODE = '40001'; END $$");
          });
          expect([how, name, answer.attempts]).toEqual([how, name, 2]);
          if (name === "me") expect([how, answer.status, JSON.parse(answer.text)]).toEqual([how, 200, { reviewer: null }]);
          else expect([how, name, answer.status]).toEqual([how, name, 401]);
        }
      }
    }, 60_000);

    test(`Postgres: a request never shows what changed after its session ended elsewhere (${library})`, async () => {
      const { elsewhere, calls, restore, watch } = await watchedServer(library);
      for (const [how, end] of Object.entries(sessionEnds)) {
        await restore();
        // It ends right after the request looked, and the thread changes: the answer is whole, from before.
        let looked = false;
        let ended = false;
        const during = await watch(calls.thread, async (sql) => {
          if (sql.includes("FROM sessions")) return void (looked = true);
          if (!looked || ended) return;
          ended = true;
          await elsewhere.query(end);
          await elsewhere.query("UPDATE critiqs.messages SET body = 'After'");
        });
        expect([how, ended, during.attempts, during.status, during.text.includes("Before"), during.text.includes("After")]).toEqual([how, true, 1, 200, true, false]);
        // From then on, every call is refused.
        for (const [name, call] of Object.entries(calls)) {
          const after = await watch(call, () => {});
          expect([how, name, after.attempts, after.status, after.text.includes("After")]).toEqual([how, name, 1, name === "me" ? 200 : 401, false]);
        }
      }
    }, 60_000);
  }

  test("Postgres: two servers sending mention emails at once send each email once", async () => {
    const { a, b, mail } = await twoServers();
    const dana = await signIn(a, mail[0]!, "dana@example.com", "Dana");
    const lee = await signIn(b, mail[1]!, "lee@example.com", "Lee");
    const leeId = (await (await lee.request("/critiqs/me")).json()).reviewer.id as string;
    const projectId = (await dana.api("createProject", { name: "Pilot", reviewUrl: `${SITE}/app`, reviewAccess: "anyone" })).body.value as string;
    const threads = 6;
    for (let i = 0; i < threads; i++) {
      const threadId = (await lee.api("createThread", { projectId, anchor, body: `Thread ${i}`, tags: [], capture: failed })).body.value as string;
      await dana.api("reply", { threadId, body: `@Lee look at ${i}`, revision: null, mentions: [{ userId: leeId, label: "Lee" }] });
    }
    // Mentions gather for a minute before sending.
    await a.store.transaction(async (store) => {
      for (const delivery of await store.deliveries.due(Date.now() + 120_000, 50)) await store.deliveries.patch(delivery._id, { dueAt: 0 });
    });
    const before = mail.map((sent) => sent.length);
    await Promise.all([a.deliverMentionEmails(), b.deliverMentionEmails(), a.deliverMentionEmails(), b.deliverMentionEmails()]);
    const emails = mail.flatMap((sent, i) => sent.slice(before[i])).filter((message) => message.to === "lee@example.com");
    expect(emails).toHaveLength(threads);
    expect(new Set(emails.map((message) => message.text.match(/look at \d/)?.[0])).size).toBe(threads);
    // Both servers sent some, or one claimed them all first; either way, none twice.
    await Promise.all([a.deliverMentionEmails(), b.deliverMentionEmails()]);
    expect(mail.flatMap((sent, i) => sent.slice(before[i])).filter((message) => message.to === "lee@example.com")).toHaveLength(threads);
  });

  test("Postgres: a server opened from a URL reaches it with Bun's built-in client and closes it", async () => {
    const url = await ready;
    const driver = await openPostgres(url);
    expect(await driver.query<{ one: number }>("SELECT 1::bigint AS one")).toEqual([{ one: 1 }]);
    await driver.close!();
    await expect(createCritiqsHandler({ database: databaseUrl(`critiqs_test_${run}_missing`) })).rejects.toThrow();
  });

  test("Postgres: auto-bootstrap is idempotent across concurrent servers and first reviewer claims ownership once", async () => {
    const url = await createDatabase("bootstrap");
    const bootstrapId = "p_abcdef0123456789abcdef0123456789";
    const mail: [MailMessage[], MailMessage[]] = [[], []];
    const [a, b] = await Promise.all([
      createCritiqsHandler({ database: url, project: { id: bootstrapId, name: "PG Pilot" }, mailer: { send: async (m) => void mail[0].push(m) } }),
      createCritiqsHandler({ database: url, project: { id: bootstrapId, name: "PG Pilot" }, mailer: { send: async (m) => void mail[1].push(m) } }),
    ]);
    closers.push(closeHandler(a), closeHandler(b));
    const dana = await signIn(a, mail[0], "dana@example.com", "Dana");
    const lee = await signIn(b, mail[1], "lee@example.com", "Lee");
    const [danaRes, leeRes] = await Promise.all([dana.api("project", { projectId: bootstrapId }), lee.api("project", { projectId: bootstrapId })]);
    expect([danaRes.status, leeRes.status].sort()).toEqual([200, 403]);
    const winner = danaRes.status === 200 ? dana : lee;
    expect((await winner.api("createThread", { projectId: bootstrapId, anchor, body: "First PG comment", tags: [], capture: failed })).status).toBe(200);
    expect((await winner.api("setReviewAccess", { projectId: bootstrapId, reviewAccess: "anyone" })).status).toBe(200);
    await closeHandler(a)();
    await closeHandler(b)();

    // Restarting another server against the same Postgres DB keeps the project and settings intact.
    const c = await createCritiqsHandler({ database: url, project: { id: bootstrapId, name: "Ignored", reviewAccess: "organization" } });
    closers.push(closeHandler(c));
    const winnerOnC = browser(c);
    for (const [k, v] of winner.jar) winnerOnC.jar.set(k, v);
    expect((await winnerOnC.api("project", { projectId: bootstrapId })).body.value).toMatchObject({
      _id: bootstrapId,
      name: "PG Pilot",
      reviewAccess: "anyone",
      isOwner: true,
    });
  });

  test("Postgres: listing 40 threads takes 6 statements, sent one at a time, on Bun.SQL and pg", async () => {
    const pg = await openWithPg(await ready, () => import("pg"));
    closers.push(() => pg.close!());
    const people = ["Dana", "Lee", "Sam", "Riley"].map((name) => reviewer(name));
    for (const driver of [shared, pg]) {
      let statements = 0;
      let running = 0;
      let mostAtOnce = 0;
      const store = new PostgresStore(
        {
          ...driver,
          transaction: (work) =>
            driver.transaction((client) =>
              work({
                query: async (text, params) => {
                  if (!text.startsWith("SET ")) statements++;
                  mostAtOnce = Math.max(mostAtOnce, ++running);
                  return await client.query<never>(text, params).finally(() => running--);
                },
              }),
            ),
        },
        { schema: freshSchema() },
      );
      const projectId = await store.transaction((s) => operations.createProject(s, people[0]!, { name: "Batched", reviewAccess: "anyone" }));
      for (let i = 0; i < 40; i++) {
        await store.transaction((s) => operations.createThread(s, people[i % 4]!, { projectId, anchor, body: `Thread ${i}`, tags: [], capture: failed }));
      }
      statements = 0;
      mostAtOnce = 0;
      const listed = await store.transaction((s) => operations.listThreads(s, people[0]!, { projectId }, page));
      expect(listed.page.map(({ preview, unread }) => ({ preview, unread }))).toEqual(
        Array.from({ length: 40 }, (_, i) => ({ preview: { body: `Thread ${i}`, authorName: people[i % 4]!.name!, authorImageUrl: null }, unread: i % 4 !== 0 })),
      );
      // The reviewer, the project, and the page, then its first messages, read states, and other authors.
      expect({ statements, mostAtOnce }).toEqual({ statements: 6, mostAtOnce: 1 });
    }
  });

  test("Postgres: mention suggestions over 200 people read candidate users in bounded batches on Bun.SQL and pg", async () => {
    const pg = await openWithPg(await ready, () => import("pg"));
    closers.push(() => pg.close!());
    const dana = reviewer("Dana");
    for (const driver of [shared, pg]) {
      let statements = 0;
      let running = 0;
      let mostAtOnce = 0;
      const store = new PostgresStore(
        {
          ...driver,
          transaction: (work) =>
            driver.transaction((client) =>
              work({
                query: async (text, params) => {
                  if (!text.startsWith("SET ")) statements++;
                  mostAtOnce = Math.max(mostAtOnce, ++running);
                  return await client.query<never>(text, params).finally(() => running--);
                },
              }),
            ),
        },
        { schema: freshSchema() },
      );
      const projectId = await store.transaction((s) => operations.createProject(s, dana, { name: "Batched Mentions", reviewAccess: "anyone" }));
      await store.transaction(async (s) => {
        for (let i = 1; i <= 250; i++) {
          const userId = await s.users.insert({
            tokenIdentifier: `https://auth.example|pg-person-${i}`,
            name: `Person${String(i).padStart(3, "0")}`,
            email: `pg-person-${i}@example.com`,
            imageUrl: null,
          });
          await s.participants.insert({ projectId, userId, lastActiveAt: 1_000 + i });
        }
      });

      statements = 0;
      mostAtOnce = 0;
      const empty = await store.transaction((s) => operations.listParticipants(s, dana, { projectId, query: "" }));
      expect(empty.map((person) => person.name)).toEqual(["Person250", "Person249", "Person248", "Person247", "Person246", "Person245", "Person244", "Person243"]);
      expect({ statements, mostAtOnce }).toEqual({ statements: 14, mostAtOnce: 1 });

      statements = 0;
      mostAtOnce = 0;
      expect(await store.transaction((s) => operations.listParticipants(s, dana, { projectId, query: "zzz" }))).toEqual([]);
      expect({ statements, mostAtOnce }).toEqual({ statements: 9, mostAtOnce: 1 });

      statements = 0;
      mostAtOnce = 0;
      const named = await store.transaction((s) => operations.listParticipantsNamed(s, dana, { projectId, name: "Person001" }));
      expect(named.people.map((person) => person.name)).toEqual(["Person001"]);
      expect({ statements, mostAtOnce }).toEqual({ statements: 5, mostAtOnce: 1 });
    }
  });

  test("Postgres: opening and exporting a 50-comment thread batch user reads one statement at a time on Bun.SQL and pg", async () => {
    const pg = await openWithPg(await ready, () => import("pg"));
    closers.push(() => pg.close!());
    const people = ["Dana", "Lee", "Sam", "Riley"].map((name) => reviewer(name));
    const dana = people[0]!;
    for (const driver of [shared, pg]) {
      let statements = 0;
      let running = 0;
      let mostAtOnce = 0;
      const store = new PostgresStore(
        {
          ...driver,
          transaction: (work) =>
            driver.transaction((client) =>
              work({
                query: async (text, params) => {
                  if (!text.startsWith("SET ")) statements++;
                  mostAtOnce = Math.max(mostAtOnce, ++running);
                  return await client.query<never>(text, params).finally(() => running--);
                },
              }),
            ),
        },
        { schema: freshSchema() },
      );
      const projectId = await store.transaction((s) => operations.createProject(s, dana, { name: "Batched Thread", reviewAccess: "anyone" }));
      const userIds: string[] = [];
      for (const person of people) {
        await store.transaction((s) => operations.createThread(s, person, { projectId, anchor, body: `Seed ${person.name}`, tags: [], capture: failed }));
        userIds.push((await store.transaction((s) => s.users.byToken(person.tokenIdentifier)))!._id);
      }
      const threadId = await store.transaction((s) =>
        operations.createThread(s, dana, {
          projectId,
          anchor,
          body: "Opening",
          tags: [],
          capture: failed,
          mentions: people.slice(1).map((p, i) => ({ userId: userIds[i + 1]!, label: p.name! })),
        }),
      );
      for (let i = 1; i < 50; i++) {
        const mentionIdx = (i + 1) % people.length;
        await store.transaction((s) =>
          operations.reply(s, people[i % people.length]!, {
            threadId,
            body: `Reply ${i}`,
            revision: null,
            mentions: [{ userId: userIds[mentionIdx]!, label: people[mentionIdx]!.name! }],
          }),
        );
      }
      await store.transaction((s) => operations.setStatus(s, people[1]!, { threadId, status: "resolved" }));

      statements = 0;
      mostAtOnce = 0;
      const page1 = await store.transaction((s) => operations.getThread(s, dana, { threadId }, page));
      expect(page1.page).toHaveLength(40);
      expect(page1.statusChangedByName).toBe("Lee");
      expect({ statements, mostAtOnce }).toEqual({ statements: 6, mostAtOnce: 1 });

      statements = 0;
      mostAtOnce = 0;
      const page2 = await store.transaction((s) => operations.getThread(s, dana, { threadId }, { numItems: 40, cursor: page1.continueCursor }));
      expect(page2.page).toHaveLength(10);
      expect(page2.isDone).toBe(true);
      expect({ statements, mostAtOnce }).toEqual({ statements: 6, mostAtOnce: 1 });

      statements = 0;
      mostAtOnce = 0;
      const exp1 = await store.transaction((s) => operations.exportThreads(s, dana, { projectId, threadIds: [threadId], threadIndex: 0 }, page));
      expect(exp1.page).toHaveLength(40);
      expect({ statements, mostAtOnce }).toEqual({ statements: 5, mostAtOnce: 1 });

      statements = 0;
      mostAtOnce = 0;
      const exp2 = await store.transaction((s) =>
        operations.exportThreads(s, dana, { projectId, threadIds: [threadId], threadIndex: 0 }, { numItems: 40, cursor: exp1.continueCursor }),
      );
      expect(exp2.page).toHaveLength(10);
      expect(exp2.isDone).toBe(true);
      expect({ statements, mostAtOnce }).toEqual({ statements: 5, mostAtOnce: 1 });
    }
  });

  test("Postgres: a search with 50 results takes at most 35 statements, on Bun.SQL and pg", async () => {
    const pg = await openWithPg(await ready, () => import("pg"));
    closers.push(() => pg.close!());
    for (const driver of [shared, pg]) {
      const statements: string[] = [];
      const counted: PgDriver = {
        ...driver,
        transaction: (work) =>
          driver.transaction((client) =>
            work({
              query: (text, params) => {
                if (!text.startsWith("SET ")) statements.push(text);
                return client.query<never>(text, params);
              },
            }),
          ),
      };
      await expectBatchedSearch(new PostgresStore(counted, { schema: freshSchema() }), statements);
    }
  });

  test("Postgres: v6 project invitations keep their age and a running v6 reader fails closed", async () => {
    const schema = freshSchema();
    const old = `SELECT id FROM "${schema}".project_invites WHERE email = 'sam@example.com' AND accepted_at IS NULL`;
    await shared.transaction(async (client) => {
      await client.query(`CREATE SCHEMA "${schema}"`);
      await client.query(`SET LOCAL search_path TO "${schema}", pg_temp`);
      await client.query("CREATE TABLE critiqs_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
      for (const migration of MIGRATIONS.slice(0, 6)) await client.query(migration);
      await client.query("INSERT INTO critiqs_meta (key, value) VALUES ('schema_version', '6')");
      await client.query("INSERT INTO project_invites (id, organization_id, project_id, email, invited_by, created_at) VALUES ('one', 'org', 'proj', 'sam@example.com', 'admin', 42)");
    });
    expect(await shared.query(old)).toEqual([{ id: "one" }]);
    const store = await PostgresStore.open(shared, { schema });
    await expect(shared.query(old)).rejects.toThrow(/does not exist/);
    expect(await store.transaction((s) => s.projectInvites.get("one"))).toMatchObject({ createdAt: 42, expiresAt: 604800042 });
  });

  test("Postgres: pre-upgrade readers cannot use the old access rules after migration", async () => {
    const schema = freshSchema();
    const old = ["projects", "memberships", "invites"].map((name) => `SELECT * FROM "${schema}".${name} LIMIT 1`);
    await shared.transaction(async (client) => {
      await client.query(`CREATE SCHEMA "${schema}"`);
      await client.query(`SET LOCAL search_path TO "${schema}", pg_temp`);
      await client.query("CREATE TABLE critiqs_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
      for (const migration of MIGRATIONS.slice(0, 5)) await client.query(migration);
      await client.query("INSERT INTO critiqs_meta (key, value) VALUES ('schema_version', '5')");
      for (const statement of old) expect(await client.query(statement)).toEqual([]);
    });
    await PostgresStore.open(shared, { schema });
    for (const statement of old) await expect(shared.query(statement)).rejects.toThrow(/does not exist/);
  });

  test("Postgres: upgrading a version 5 database defaults existing memberships and invites to all projects, backfills creator rows, and creates project_memberships and project_invites", async () => {
    const schema = freshSchema();
    const dana = `u_${"1".repeat(32)}`;
    const lee = `u_${"2".repeat(32)}`;
    const former = `u_${"8".repeat(32)}`;
    const org = `o_${"3".repeat(32)}`;
    const proj = `p_${"4".repeat(32)}`;
    const leeProj = `p_${"9".repeat(32)}`;
    const formerProj = `p_${"a".repeat(32)}`;
    const inviteId = `i_${"5".repeat(32)}`;
    await shared.transaction(async (client) => {
      await client.query(`CREATE SCHEMA "${schema}"`);
      await client.query(`SET LOCAL search_path TO "${schema}", pg_temp`);
      await client.query("CREATE TABLE critiqs_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
      for (const migration of MIGRATIONS.slice(0, 5)) await client.query(migration);
      await client.query("INSERT INTO critiqs_meta (key, value) VALUES ('schema_version', '5')");
      await client.query("INSERT INTO users (id, token, name, email, home_organization_id) VALUES ($1, 'https://auth.example|dana', 'Dana', 'dana@example.com', $2)", [dana, org]);
      await client.query("INSERT INTO users (id, token, name, email) VALUES ($1, 'https://auth.example|lee', 'Lee', 'lee@example.com')", [lee]);
      await client.query("INSERT INTO users (id, token, name, email) VALUES ($1, 'https://auth.example|former', 'Former', 'former@example.com')", [former]);
      await client.query("INSERT INTO organizations (id, name, created_by, created_at) VALUES ($1, 'Dana Org', $2, 1)", [org, dana]);
      await client.query("INSERT INTO memberships (id, organization_id, user_id, role, created_at) VALUES ($1, $2, $3, 'admin', 1)", [`b_${"6".repeat(32)}`, org, dana]);
      await client.query("INSERT INTO memberships (id, organization_id, user_id, role, created_at) VALUES ($1, $2, $3, 'member', 2)", [`b_${"7".repeat(32)}`, org, lee]);
      await client.query("INSERT INTO invites (id, organization_id, email, role, invited_by, created_at) VALUES ($1, $2, 'riley@example.com', 'member', $3, 3)", [inviteId, org, dana]);
      await client.query("INSERT INTO projects (id, name, tags, created_by, created_at, organization_id, review_access) VALUES ($1, 'Legacy App', '[]', $2, 1, $3, 'organization')", [proj, dana, org]);
      await client.query("INSERT INTO projects (id, name, tags, created_by, created_at, organization_id, review_access) VALUES ($1, 'Lee App', '[]', $2, 2, $3, 'organization')", [leeProj, lee, org]);
      await client.query("INSERT INTO projects (id, name, tags, created_by, created_at, organization_id, review_access) VALUES ($1, 'Former App', '[]', $2, 3, $3, 'organization')", [formerProj, former, org]);
    });

    const store = await PostgresStore.open(shared, { schema });
    expect(await shared.query(`SELECT value FROM "${schema}".critiqs_meta WHERE key = 'schema_version'`)).toEqual([{ value: String(SCHEMA_VERSION) }]);
    expect((await store.transaction((s) => s.memberships.find(org, lee)))?.projectScope).toBe("all");
    expect((await store.transaction((s) => s.invites.get(inviteId)))?.projectScope).toBe("all");
    expect((await store.transaction((s) => s.projectMemberships.find(proj, dana)))?.userId).toBe(dana);
    expect((await store.transaction((s) => s.projectMemberships.find(leeProj, lee)))?.userId).toBe(lee);
    expect(await store.transaction((s) => s.projectMemberships.find(formerProj, former))).toBeNull();

    await store.transaction((s) => operations.setReviewAccess(s, reviewer("Dana"), { projectId: leeProj, reviewAccess: "invited" }));
    await store.transaction((s) => removeProjectMember(s, reviewer("Dana"), { projectId: leeProj, userId: lee }));
    for (let attempt = 0; attempt < 2; attempt++) {
      const added = await shared.transaction(async (client) => {
        await client.query(`SET LOCAL search_path TO "${schema}", pg_temp`);
        return client.query(`${BACKFILL_CREATOR_MEMBERSHIPS} RETURNING id`);
      });
      expect(added).toHaveLength(0);
      expect(await store.transaction((s) => s.projectMemberships.find(leeProj, lee))).toBeNull();
      await expect(store.transaction((s) => operations.getProject(s, reviewer("Lee"), { projectId: leeProj }))).rejects.toMatchObject({ code: "forbidden" });
    }

    await store.transaction(async (s) => {
      await s.projects.patch(proj, { reviewAccess: "invited" });
      await s.projectMemberships.insert({ organizationId: org, projectId: proj, userId: lee, addedBy: dana, createdAt: 10 });
      await s.projectInvites.insert({ organizationId: org, projectId: proj, email: "sam@example.com", invitedBy: dana, createdAt: 11 });
    });
    expect((await store.transaction((s) => s.projects.get(proj)))?.reviewAccess).toBe("invited");
    expect((await store.transaction((s) => s.projectMemberships.find(proj, lee)))?.userId).toBe(lee);
    expect((await store.transaction((s) => s.projectInvites.findPending(proj, "sam@example.com")))?.email).toBe("sam@example.com");
  });

  test("Postgres: concurrent invite acceptance, revocation, and scope changes serialize cleanly on populated tables (Bun.SQL and pg)", async () => {
    const pg = await openWithPg(await ready, () => import("pg"));
    closers.push(() => pg.close!());
    const dana = reviewer("Dana");
    const lee = reviewer("Lee");
    const pat = reviewer("Pat");
    const riley = reviewer("Riley");

    for (const [label, driver] of [["Bun.SQL", shared], ["pg", pg]] as const) {
      // 1. Concurrent syncReviewer calls accepting an invite on a populated, analyzed memberships_with_scope table
      // must retry via 40001 instead of leaking a 23505 unique-violation error.
      const schema = freshSchema();
      const s1 = await PostgresStore.open(driver, { schema });
      const s2 = new PostgresStore(driver, { schema });
      const seedId = await s1.transaction((s) => operations.createProject(s, dana, { name: "Seed", reviewAccess: "organization" }));
      const orgId = (await s1.transaction((s) => operations.getProject(s, dana, { projectId: seedId }))).organization!.id;
      const vaultId = await s1.transaction((s) => operations.createProject(s, dana, { organizationId: orgId, name: "Vault", reviewAccess: "invited" }));
      await s1.transaction((s) => operations.syncReviewer(s, riley));
      await driver.transaction(async (client) => {
        await client.query(`SET LOCAL search_path TO "${schema}", pg_temp`);
        await client.query(`
          INSERT INTO users (id, token, name, email)
          SELECT 'u_' || md5('seed-u-' || g), 'https://auth.example|seed-' || g, 'Seed ' || g, 'seed-' || g || '@example.com'
          FROM generate_series(1, 600) g
        `);
        await client.query(
          `INSERT INTO memberships_with_scope (id, organization_id, user_id, role, project_scope, created_at)
           SELECT 'b_' || md5('seed-b-' || g), $1, 'u_' || md5('seed-u-' || g), 'member', 'specific', g
           FROM generate_series(1, 600) g`,
          [orgId],
        );
      });
      await driver.query(`ANALYZE "${schema}".users, "${schema}".memberships_with_scope`);
      await s1.transaction((s) =>
        organizations.inviteMember(s, dana, { organizationId: orgId, email: riley.email!, role: "member", projectScope: "specific", projectIds: [vaultId] }, Date.now()),
      );

      let arrived = 0;
      let release!: () => void;
      const barrier = new Promise<void>((resolve) => (release = resolve));
      const syncAtBarrier = (store: PostgresStore) =>
        store.transaction(async (s) => {
          const wrapped: typeof s = {
            ...s,
            memberships: {
              ...s.memberships,
              find: async (o, u) => {
                const res = await s.memberships.find(o, u);
                if (++arrived === 2) release();
                if (arrived <= 2) await barrier;
                return res;
              },
            },
          };
          return await operations.syncReviewer(wrapped, riley);
        });
      const synced = await Promise.all([syncAtBarrier(s1), syncAtBarrier(s2)]);
      expect([label, synced]).toEqual([label, ["Riley", "Riley"]]);
      expect((await s1.transaction((s) => operations.getProject(s, riley, { projectId: vaultId }))).name).toBe("Vault");

      // 2. Concurrent invite acceptance vs org removal leaves no membership, no orphan grant, and no resurrection on resync.
      const rileyId = (await s1.transaction((s) => operations.requireUser(s, riley)))._id;
      const vault2Id = await s1.transaction((s) => operations.createProject(s, dana, { organizationId: orgId, name: "Vault 2", reviewAccess: "invited" }));
      const danaId = (await s1.transaction((s) => operations.requireUser(s, dana)))._id;
      await s1.transaction((s) => s.projectInvites.insert({ organizationId: orgId, projectId: vault2Id, email: riley.email!, invitedBy: danaId, createdAt: Date.now() }));
      let readInvite!: () => void;
      const inviteRead = new Promise<void>((resolve) => (readInvite = resolve));
      let removeDone!: () => void;
      const waitRemove = new Promise<void>((resolve) => (removeDone = resolve));
      let firstSync = true;
      const racingSync = s1.transaction(async (s) => {
        const isFirst = firstSync;
        firstSync = false;
        const wrapped: typeof s = {
          ...s,
          projectInvites: {
            ...s.projectInvites,
            activeForEmail: async (email, limit, now) => {
              const rows = await s.projectInvites.activeForEmail(email, limit, now);
              if (isFirst) {
                readInvite();
                await waitRemove;
              }
              return rows;
            },
          },
        };
        return await operations.syncReviewer(wrapped, riley);
      });
      await inviteRead;
      await s2.transaction((s) => removeMember(s, dana, { organizationId: orgId, userId: rileyId }));
      removeDone();
      await racingSync;
      await s1.transaction((s) => operations.syncReviewer(s, riley));
      expect([
        label,
        await s1.transaction((s) => s.memberships.find(orgId, rileyId)),
        await s1.transaction((s) => s.projectMemberships.forUserInOrganization(rileyId, orgId, 10)),
      ]).toEqual([label, null, []]);
      await expect(s1.transaction((s) => operations.getProject(s, riley, { projectId: vault2Id }))).rejects.toMatchObject({ code: "forbidden" });

      // 3. Concurrent invite acceptance vs removeProjectMember leaves no project grant after resync.
      await s1.transaction((s) => organizations.inviteMember(s, dana, { organizationId: orgId, email: pat.email!, role: "member", projectScope: "specific" }, Date.now()));
      await s1.transaction((s) => operations.syncReviewer(s, pat));
      const patId = (await s1.transaction((s) => operations.requireUser(s, pat)))._id;
      await s1.transaction((s) => s.projectInvites.insert({ organizationId: orgId, projectId: vaultId, email: pat.email!, invitedBy: danaId, createdAt: Date.now() }));
      let patRead!: () => void;
      const waitPatRead = new Promise<void>((resolve) => (patRead = resolve));
      let patRevoked!: () => void;
      const waitPatRevoked = new Promise<void>((resolve) => (patRevoked = resolve));
      let firstPatSync = true;
      const racingPatSync = s1.transaction(async (s) => {
        const isFirst = firstPatSync;
        firstPatSync = false;
        const wrapped: typeof s = {
          ...s,
          projectInvites: {
            ...s.projectInvites,
            activeForEmail: async (email, limit, now) => {
              const rows = await s.projectInvites.activeForEmail(email, limit, now);
              if (isFirst) {
                patRead();
                await waitPatRevoked;
              }
              return rows;
            },
          },
        };
        return await operations.syncReviewer(wrapped, pat);
      });
      await waitPatRead;
      await s2.transaction((s) => removeProjectMember(s, dana, { projectId: vaultId, userId: patId }));
      patRevoked();
      await racingPatSync;
      await s1.transaction((s) => operations.syncReviewer(s, pat));
      expect(await s1.transaction((s) => s.projectMemberships.find(vaultId, patId))).toBeNull();

      // 4. Concurrent invite acceptance vs projectScope switch ("all" <-> "specific") preserves both changes atomically.
      await s1.transaction((s) => organizations.inviteMember(s, dana, { organizationId: orgId, email: lee.email!, role: "member", projectScope: "all" }, Date.now()));
      await s1.transaction((s) => operations.syncReviewer(s, lee));
      const leeId = (await s1.transaction((s) => operations.requireUser(s, lee)))._id;
      await s1.transaction((s) => s.projectInvites.insert({ organizationId: orgId, projectId: vaultId, email: lee.email!, invitedBy: danaId, createdAt: Date.now() }));
      await Promise.all([
        s1.transaction((s) => operations.syncReviewer(s, lee)),
        s2.transaction((s) => organizations.setMemberProjectScope(s, dana, { organizationId: orgId, userId: leeId, projectScope: "specific" })),
      ]);
      expect((await s1.transaction((s) => s.memberships.find(orgId, leeId)))?.projectScope).toBe("specific");
      expect(await s1.transaction((s) => s.projectMemberships.find(vaultId, leeId))).not.toBeNull();
      expect((await s1.transaction((s) => operations.getProject(s, lee, { projectId: vaultId }))).name).toBe("Vault");
      await expect(s1.transaction((s) => operations.getProject(s, lee, { projectId: seedId }))).rejects.toMatchObject({ code: "forbidden" });
    }
  }, 60_000);

  test("Postgres: concurrent addMember, removeMember, invite, deleteProject, and scope changes keep grant counts and invariants exact", async () => {
    const schema = freshSchema();
    const s1 = new PostgresStore(shared, { schema });
    const s2 = new PostgresStore(shared, { schema });
    const dana = reviewer("Dana");
    const morgan = reviewer("Morgan");
    const lee = reviewer("Lee");
    const pat = reviewer("Pat");
    const riley = reviewer("Riley");

    const seedId = await s1.transaction((s) => operations.createProject(s, dana, { name: "Seed", reviewAccess: "organization" }));
    const orgId = (await s1.transaction((s) => operations.getProject(s, dana, { projectId: seedId }))).organization!.id;
    const now = Date.now();
    await s1.transaction((s) => organizations.inviteMember(s, dana, { organizationId: orgId, email: morgan.email!, role: "admin" }, now));
    await s1.transaction((s) => organizations.inviteMember(s, dana, { organizationId: orgId, email: lee.email!, role: "member", projectScope: "all" }, now));
    await s1.transaction((s) => organizations.inviteMember(s, dana, { organizationId: orgId, email: pat.email!, role: "member", projectScope: "specific" }, now));
    await s1.transaction((s) => operations.syncReviewer(s, morgan));
    await s1.transaction((s) => operations.syncReviewer(s, lee));
    await s1.transaction((s) => operations.syncReviewer(s, pat));
    const leeId = (await s1.transaction((s) => operations.requireUser(s, lee)))._id;
    const patId = (await s1.transaction((s) => operations.requireUser(s, pat)))._id;

    const projects: string[] = [];
    for (let i = 0; i < 12; i++) {
      projects.push(await s1.transaction((s) => operations.createProject(s, dana, { organizationId: orgId, name: `P${i}`, reviewAccess: "invited" })));
    }
    for (const pid of projects.slice(0, 6)) {
      await s1.transaction((s) => organizations.addProjectMember(s, dana, { projectId: pid, userId: patId }, now));
    }

    // Concurrent add/remove across projects while a concurrent reader checks getOrganization vs getMemberProjects in one transaction.
    let stop = false;
    let observedSnapshots = 0;
    const reader = (async () => {
      while (!stop) {
        const snap = await s2.transaction(async (s) => {
          const org = await organizations.getOrganization(s, dana, { organizationId: orgId });
          const view = await organizations.getMemberProjects(s, dana, { organizationId: orgId, userId: patId });
          return {
            orgCount: org.members.find((m) => m.userId === patId)!.projectCount!,
            explicitCount: view.projects.filter((p) => p.explicit).length,
          };
        });
        observedSnapshots++;
        expect(snap.orgCount).toBe(snap.explicitCount);
      }
    })();

    try {
      await Promise.all([
        ...projects.slice(6, 12).map((pid, idx) =>
          (idx % 2 === 0 ? s1 : s2).transaction((s) => organizations.addProjectMember(s, idx % 2 === 0 ? dana : morgan, { projectId: pid, userId: patId }, now)),
        ),
        ...projects.slice(0, 6).map((pid, idx) =>
          (idx % 2 === 0 ? s2 : s1).transaction((s) => removeProjectMember(s, idx % 2 === 0 ? morgan : dana, { projectId: pid, userId: patId })),
        ),
      ]);
    } finally {
      stop = true;
      await reader;
    }
    expect(observedSnapshots).toBeGreaterThan(0);

    const finalOrg = await s1.transaction((s) => organizations.getOrganization(s, dana, { organizationId: orgId }));
    const finalView = await s1.transaction((s) => organizations.getMemberProjects(s, dana, { organizationId: orgId, userId: patId }));
    expect(finalOrg.members.find((m) => m.userId === patId)?.projectCount).toBe(6);
    expect(finalView.projects.filter((p) => p.explicit)).toHaveLength(6);

    // Duplicate concurrent addProjectMember returns exact [added, already-member] with one row.
    const dupTarget = projects[0]!;
    const dupAdded = await Promise.all([
      s1.transaction((s) => organizations.addProjectMember(s, dana, { projectId: dupTarget, userId: patId }, now)),
      s2.transaction((s) => organizations.addProjectMember(s, morgan, { projectId: dupTarget, userId: patId }, now)),
    ]);
    expect(dupAdded.map((r) => r.status).sort()).toEqual(["added", "already-member"]);
    expect((await s1.transaction((s) => organizations.getOrganization(s, dana, { organizationId: orgId }))).members.find((m) => m.userId === patId)?.projectCount).toBe(7);

    // Concurrent inviteToProject + inviteMember(projectIds) for the same (projectId, email) produces exactly one pending project invite.
    await Promise.all([
      s1.transaction((s) => organizations.inviteToProject(s, dana, { projectId: dupTarget, email: riley.email! }, now)),
      s2.transaction((s) => organizations.inviteMember(s, morgan, { organizationId: orgId, email: riley.email!, role: "member", projectScope: "specific", projectIds: [dupTarget] }, now)),
    ]);
    const pendingRows = await shared.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM "${schema}".project_invites_with_expiry WHERE project_id = $1 AND email = $2 AND accepted_at IS NULL`,
      [dupTarget, riley.email!],
    );
    expect(pendingRows[0]!.count).toBe(1);

    // Concurrent createProject vs setMemberProjectScope("specific"): either succeeds with an explicit creator row or fails forbidden.
    const [created, scoped] = await Promise.allSettled([
      s1.transaction((s) => operations.createProject(s, lee, { organizationId: orgId, name: "Lee Race" })),
      s2.transaction((s) => organizations.setMemberProjectScope(s, dana, { organizationId: orgId, userId: leeId, projectScope: "specific" })),
    ]);
    expect(scoped.status).toBe("fulfilled");
    if (created.status === "fulfilled") {
      expect(await s1.transaction((s) => s.projectMemberships.find(created.value, leeId))).not.toBeNull();
      expect((await s1.transaction((s) => operations.getProject(s, lee, { projectId: created.value }))).isOwner).toBe(true);
    } else {
      expect(created.reason).toMatchObject({ code: "forbidden" });
    }

    // Concurrent addProjectMember vs deleteProject keeps projectCount exact while deleted and after restore.
    const deleteTarget = projects[2]!;
    const [addVsDelete, deletedProj] = await Promise.allSettled([
      s1.transaction((s) => organizations.addProjectMember(s, dana, { projectId: deleteTarget, userId: patId }, now)),
      s2.transaction((s) => projectDeletion.deleteProject(s, morgan, { projectId: deleteTarget }, now)),
    ]);
    expect(deletedProj.status).toBe("fulfilled");
    const countWhileDeleted = (await s1.transaction((s) => organizations.getOrganization(s, dana, { organizationId: orgId }))).members.find((m) => m.userId === patId)?.projectCount;
    expect(countWhileDeleted).toBe(7);
    if (addVsDelete.status === "fulfilled") {
      await s1.transaction((s) => projectDeletion.restoreProject(s, dana, { projectId: deleteTarget }, now + 10));
      const countAfterRestore = (await s1.transaction((s) => organizations.getOrganization(s, dana, { organizationId: orgId }))).members.find((m) => m.userId === patId)?.projectCount;
      expect(countAfterRestore).toBe(8);
    } else {
      expect(addVsDelete.reason).toMatchObject({ code: "not-found" });
    }

    // Concurrent addProjectMember vs removeMember never leaves orphan project_memberships rows.
    const [addVsRemove, removedOrg] = await Promise.allSettled([
      s1.transaction((s) => organizations.addProjectMember(s, dana, { projectId: projects[1]!, userId: patId }, now)),
      s2.transaction((s) => removeMember(s, morgan, { organizationId: orgId, userId: patId })),
    ]);
    expect(removedOrg.status).toBe("fulfilled");
    if (addVsRemove.status === "rejected") expect(addVsRemove.reason).toMatchObject({ code: "not-found" });
    expect(await s1.transaction((s) => s.projectMemberships.forUserInOrganization(patId, orgId, 50))).toEqual([]);
  }, 60_000);

  test("Postgres: concurrent withdrawal or resend cannot undo invitation acceptance", async () => {
    const dana = reviewer("Dana");
    const riley = reviewer("Riley");

    // Order A: syncReviewer reads the invite, then withdrawProjectInvite commits first -> syncReviewer retries and grants nothing.
    {
      const schema = freshSchema();
      const s1 = new PostgresStore(shared, { schema });
      const s2 = new PostgresStore(shared, { schema });
      const projId = await s1.transaction((s) => operations.createProject(s, dana, { name: "Vault", reviewAccess: "invited" }));
      const orgId = (await s1.transaction((s) => operations.getProject(s, dana, { projectId: projId }))).organization!.id;
      const invited = await s1.transaction((s) => organizations.inviteToProject(s, dana, { projectId: projId, email: riley.email! }, Date.now()));
      if (invited.status !== "invited") throw new Error(invited.status);
      let readDone!: () => void;
      const waitRead = new Promise<void>((resolve) => (readDone = resolve));
      let withdrawn!: () => void;
      const waitWithdrawn = new Promise<void>((resolve) => (withdrawn = resolve));
      let first = true;
      const syncing = s1.transaction(async (s) => {
        const isFirst = first;
        first = false;
        const wrapped: typeof s = {
          ...s,
          projectInvites: {
            ...s.projectInvites,
            activeForEmail: async (email, limit, now) => {
              const rows = await s.projectInvites.activeForEmail(email, limit, now);
              if (isFirst) {
                readDone();
                await waitWithdrawn;
              }
              return rows;
            },
          },
        };
        return await operations.syncReviewer(wrapped, riley);
      });
      await waitRead;
      await s2.transaction((s) => organizations.withdrawProjectInvite(s, dana, { inviteId: invited.inviteId }));
      withdrawn();
      await syncing;
      const rileyId = (await s1.transaction((s) => operations.requireUser(s, riley)))._id;
      expect(await s1.transaction((s) => s.memberships.find(orgId, rileyId))).toBeNull();
      expect(await s1.transaction((s) => s.projectMemberships.find(projId, rileyId))).toBeNull();
      await expect(s1.transaction((s) => operations.getProject(s, riley, { projectId: projId }))).rejects.toMatchObject({ code: "forbidden" });
    }

    // Acceptance commits after the admin reads the pending invitation but before the write.
    for (const action of ["withdraw", "resend"]) {
      const schema = freshSchema();
      const s1 = new PostgresStore(shared, { schema });
      const s2 = new PostgresStore(shared, { schema });
      const projId = await s1.transaction((s) => operations.createProject(s, dana, { name: "Vault", reviewAccess: "invited" }));
      const invited = await s1.transaction((s) => organizations.inviteToProject(s, dana, { projectId: projId, email: riley.email! }, Date.now()));
      if (invited.status !== "invited") throw new Error(invited.status);
      let readDone!: () => void;
      const waitRead = new Promise<void>((resolve) => (readDone = resolve));
      let accepted!: () => void;
      const waitAccepted = new Promise<void>((resolve) => (accepted = resolve));
      let first = true;
      const managing = s2.transaction(async (s) => {
        const isFirst = first;
        first = false;
        const wrapped: typeof s = {
          ...s,
          projectInvites: {
            ...s.projectInvites,
            get: async (id) => {
              const row = await s.projectInvites.get(id);
              if (isFirst) {
                readDone();
                await waitAccepted;
              }
              return row;
            },
          },
        };
        const args = { inviteId: invited.inviteId };
        if (action === "resend") return organizations.resendProjectInvite(wrapped, dana, args, Date.now());
        return organizations.withdrawProjectInvite(wrapped, dana, args);
      });
      await waitRead;
      await s1.transaction((s) => operations.syncReviewer(s, riley));
      accepted();
      await expect(managing).rejects.toMatchObject({ code: "not-found" });
      expect((await s1.transaction((s) => operations.getProject(s, riley, { projectId: projId }))).name).toBe("Vault");
    }

    // Live concurrent burst across two stores: every round is strictly either withdraw-won or accept-won.
    for (let round = 0; round < 6; round++) {
      const schema = freshSchema();
      const s1 = new PostgresStore(shared, { schema });
      const s2 = new PostgresStore(shared, { schema });
      const projId = await s1.transaction((s) => operations.createProject(s, dana, { name: "Vault", reviewAccess: "invited" }));
      const invited = await s1.transaction((s) => organizations.inviteToProject(s, dana, { projectId: projId, email: riley.email! }, Date.now()));
      if (invited.status !== "invited") throw new Error(invited.status);
      const [wRes, sRes] = await Promise.allSettled([
        s2.transaction((s) => organizations.withdrawProjectInvite(s, dana, { inviteId: invited.inviteId })),
        s1.transaction((s) => operations.syncReviewer(s, riley)),
      ]);
      expect(sRes.status).toBe("fulfilled");
      if (wRes.status === "fulfilled") {
        await expect(s1.transaction((s) => operations.getProject(s, riley, { projectId: projId }))).rejects.toMatchObject({ code: "forbidden" });
      } else {
        expect(wRes.reason).toMatchObject({ code: "not-found" });
        expect((await s1.transaction((s) => operations.getProject(s, riley, { projectId: projId }))).name).toBe("Vault");
      }
    }
  }, 60_000);

  test("Postgres: an active pre-upgrade v5 reader waits atomically across a live upgrade and fails closed afterward", async () => {
    const schema = freshSchema();
    const dana = reviewer("Dana");
    const danaId = `u_${"1".repeat(32)}`;
    const orgId = `o_${"3".repeat(32)}`;
    const projId = `p_${"4".repeat(32)}`;
    await shared.transaction(async (client) => {
      await client.query(`CREATE SCHEMA "${schema}"`);
      await client.query(`SET LOCAL search_path TO "${schema}", pg_temp`);
      await client.query("CREATE TABLE critiqs_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
      for (const migration of MIGRATIONS.slice(0, 5)) await client.query(migration);
      await client.query("INSERT INTO critiqs_meta (key, value) VALUES ('schema_version', '5')");
      await client.query("INSERT INTO users (id, token, name, email, home_organization_id) VALUES ($1, $2, 'Dana', 'dana@example.com', $3)", [danaId, dana.tokenIdentifier, orgId]);
      await client.query("INSERT INTO organizations (id, name, created_by, created_at) VALUES ($1, 'Dana Org', $2, 1)", [orgId, danaId]);
      await client.query("INSERT INTO memberships (id, organization_id, user_id, role, created_at) VALUES ($1, $2, $3, 'admin', 1)", [`b_${"6".repeat(32)}`, orgId, danaId]);
      await client.query("INSERT INTO projects (id, name, tags, created_by, created_at, organization_id, review_access) VALUES ($1, 'Legacy App', '[]', $2, 1, $3, 'organization')", [projId, danaId, orgId]);
    });

    const staleReader = await openPostgres(await ready);
    closers.push(() => staleReader.close!());
    let v5ReadStarted!: () => void;
    const waitV5Read = new Promise<void>((resolve) => (v5ReadStarted = resolve));
    let releaseV5!: () => void;
    const waitReleaseV5 = new Promise<void>((resolve) => (releaseV5 = resolve));
    let upgraded = false;

    const inFlightV5 = staleReader.transaction(async (client) => {
      await client.query("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE");
      await client.query(`SET LOCAL search_path TO "${schema}", pg_temp`);
      const before = await client.query<{ id: string }>("SELECT id FROM projects WHERE id = $1", [projId]);
      v5ReadStarted();
      await waitReleaseV5;
      const after = await client.query<{ id: string }>("SELECT id FROM projects WHERE id = $1", [projId]);
      return { before, after, upgradedDuringTx: upgraded };
    });

    await waitV5Read;
    const liveUpgrade = PostgresStore.open(shared, { schema }).then((store) => {
      upgraded = true;
      return store;
    });
    const concurrentV6 = new PostgresStore(shared, { schema }).transaction((s) => operations.getProject(s, dana, { projectId: projId }));

    await Bun.sleep(50);
    expect(upgraded).toBe(false);
    releaseV5();

    const v5Outcome = await inFlightV5;
    expect(v5Outcome).toEqual({ before: [{ id: projId }], after: [{ id: projId }], upgradedDuringTx: false });
    await liveUpgrade;
    expect((await concurrentV6).name).toBe("Legacy App");

    // After the live upgrade commits, every subsequent query from the stale v5 server fails closed (SQLSTATE 42P01).
    for (const table of ["projects", "memberships", "invites"]) {
      const error = await staleReader
        .transaction(async (client) => {
          await client.query(`SET LOCAL search_path TO "${schema}", pg_temp`);
          return await client.query(`SELECT * FROM ${table} LIMIT 1`);
        })
        .catch((caught: unknown) => caught);
      expect(sqlState(error)).toBe("42P01");
    }
  }, 30_000);
}

/** The schema a test store was given. */
function schemaOf(store: PostgresStore): string {
  return (store as unknown as { schema: string }).schema;
}

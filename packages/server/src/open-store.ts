import { isPostgresUrl, type PgDriver } from "./postgres/driver.ts";
import type { ServerStore } from "./server-store.ts";
import type { SqlDriver } from "./sqlite/driver.ts";

// Opens the database a server names: a SQLite file or driver, or a Postgres
// URL or driver. Each store loads only when used, so SQLite servers never load
// Postgres code, and the other way around.

/** The store for `database`: Postgres for a Postgres URL or driver, SQLite otherwise. */
export async function openStore(database: string | SqlDriver | PgDriver): Promise<ServerStore> {
  if (typeof database === "string" && isPostgresUrl(database)) {
    const { openPostgres, PostgresStore } = await import("./postgres/index.ts");
    const driver = await openPostgres(database);
    // A store that can't open its database closes the connections it made.
    return await PostgresStore.open(driver).catch(async (error: unknown) => {
      await driver.close?.();
      throw error;
    });
  }
  if (typeof database !== "string" && "transaction" in database) {
    const { PostgresStore } = await import("./postgres/store.ts");
    return await PostgresStore.open(database);
  }
  const { SqliteStore } = await import("./sqlite/store.ts");
  return new SqliteStore(typeof database === "string" ? await openDatabase(database) : database);
}

async function openDatabase(path: string): Promise<SqlDriver> {
  const { bunDriver, preparedDriver } = await import("./sqlite/driver.ts");
  if (typeof (globalThis as { Bun?: unknown }).Bun !== "undefined") {
    const { Database } = await import("bun:sqlite");
    const db = new Database(path, { create: true });
    db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    return bunDriver(db);
  }
  const { DatabaseSync } = await import("node:sqlite").catch((error: unknown) => {
    if ((error as { code?: string }).code !== "ERR_UNKNOWN_BUILTIN_MODULE") throw error;
    throw new Error("Critiqs's built-in SQLite server requires Node.js 22.13 or later, or Bun. Node.js 20 supports the browser package and CLI, but not this SQLite server.", { cause: error });
  });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  return preparedDriver(db as never);
}

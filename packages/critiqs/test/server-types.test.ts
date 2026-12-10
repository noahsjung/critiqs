import { expect, test } from "bun:test";
import type * as Real from "@critiqs/server/http";
import type * as Published from "../src/server.d.ts";

// The published types are written by hand; they must stay interchangeable with the real ones.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
// Test-only options (`mailer`, `aiModel`, `aiFetch`, `webhookFetch`, and the address check's fake network) stay out of the published types.
const options: Same<Omit<Published.CritiqsHandlerOptions, "database" | "addressCheck">, Omit<Real.CritiqsHandlerOptions, "database" | "mailer" | "aiModel" | "aiFetch" | "webhookFetch" | "addressCheck">> = true;
// Optional properties don't affect assignability, so compare the option names too: a server option the published types forgot fails here.
const optionNames: Same<keyof Published.CritiqsHandlerOptions, Exclude<keyof Real.CritiqsHandlerOptions, "mailer" | "aiModel" | "aiFetch" | "webhookFetch">> = true;
const addressCheck: Same<Published.CritiqsHandlerOptions["addressCheck"], false | undefined> = true;
// Developer setup emails need both addresses: the website setup links open, and this server's public one for report links.
const emailLinks: Same<Pick<Published.CritiqsHandlerOptions, "webUrl" | "publicUrl">, { webUrl?: string; publicUrl?: string }> = true;
const user: Same<Published.HostUser, Real.HostUser> = true;
const bootstrapProject: Same<Published.CritiqsBootstrapProject, Real.CritiqsBootstrapProject> = true;
const ai: Same<Published.CritiqsAiOptions, Real.CritiqsAiOptions> = true;
const handler: Same<Omit<Published.CritiqsHandler, never>, Omit<Real.CritiqsHandler, "store">> = true;
// Postgres: the drivers and what they take, and a URL, a SQLite driver, or a Postgres driver as the database.
const pg: Same<[Published.PgDriver, Published.PgQueryClient, Published.PgValue], [Real.PgDriver, Real.PgQueryClient, Real.PgValue]> = true;
const pgInputs: Same<[Published.BunSql, Published.PgClient, Published.PgPool, Published.PgResult], [Real.BunSql, Real.PgClient, Real.PgPool, Real.PgResult]> = true;
const drivers: Same<[typeof Published.pgDriver, typeof Published.bunPgDriver], [typeof Real.pgDriver, typeof Real.bunPgDriver]> = true;
const database: Same<Exclude<Published.CritiqsHandlerOptions["database"], Published.SqlDriver>, Exclude<Real.CritiqsHandlerOptions["database"], Real.CritiqsHandlerOptions["database"] & { exec: unknown }>> = true;

test("critiqs/server's published types match the server", () => {
  expect([options, optionNames, addressCheck, emailLinks, user, bootstrapProject, ai, handler, pg, pgInputs, drivers, database]).toEqual(Array(12).fill(true));
});

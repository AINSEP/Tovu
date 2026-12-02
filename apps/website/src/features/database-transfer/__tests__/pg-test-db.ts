import { createPsqlPostgresTarget } from "@jini-ai/db/transfer";
import { TRANSFER_APPLICATION_NAME } from "../copy-engine.js";

/**
 * @file Throwaway-database helpers for this feature's live-Postgres tests, built on the feature's own
 * `psql` target (the shared `platform/db/migration/pg-fixture.ts` is fenced to `platform/db/__tests__`).
 * Local default: Homebrew Postgres 14 on localhost:5432 as role `la`; `PGHOST`/`PGPORT`/`PGUSER`
 * override it for CI. The admin database is always `postgres`; only the caller's own distinctively
 * named database is ever dropped.
 */

export function connectionFor({ database }: { database: string }, optional: {
  user?: string; password?: string; env?: NodeJS.ProcessEnv;
} = {}): string {
  const env = optional.env ?? process.env;
  const url = new URL("postgresql://localhost");
  url.username = encodeURIComponent(optional.user ?? env.PGUSER ?? "la");
  // The transfer target intentionally removes inherited PG variables; carry auth explicitly.
  url.password = encodeURIComponent(optional.password ?? env.PGPASSWORD ?? "");
  url.port = env.PGPORT ?? "5432";
  url.pathname = `/${encodeURIComponent(database)}`;
  if (env.PGHOST !== undefined) url.searchParams.set("host", env.PGHOST);
  return url.href;
}

/** Runs one statement; rows joined by newlines, cells by tabs. Throws on any error. */
export async function sql(database: string, statement: string): Promise<string> {
  const result = await createPsqlPostgresTarget({ connectionString: connectionFor({ database }) }, { applicationName: TRANSFER_APPLICATION_NAME }).query(statement);
  if (!result.ok) throw new Error(`${database}: ${result.error}`);
  return result.value.map((row) => row.join("\t")).join("\n");
}

export async function recreateDatabase(database: string): Promise<void> {
  await sql("postgres", `DROP DATABASE IF EXISTS ${database}`);
  await sql("postgres", `CREATE DATABASE ${database}`);
}

export async function dropDatabase(database: string): Promise<void> {
  await sql("postgres", `DROP DATABASE IF EXISTS ${database}`);
}

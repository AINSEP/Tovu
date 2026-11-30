import { createPsqlPostgresTarget } from "@jini-ai/db/transfer";
import { TRANSFER_APPLICATION_NAME } from "../copy-engine.js";

/**
 * @file Throwaway-database helpers for this feature's live-Postgres tests, built on the feature's own
 * `psql` target (the shared `platform/db/migration/pg-fixture.ts` is fenced to `platform/db/__tests__`).
 * Local default: Homebrew Postgres 14 on localhost:5432 as role `la`; `PGHOST`/`PGPORT`/`PGUSER`/`PGPASSWORD`
 * override it for CI. The admin database is always `postgres`; only the caller's own distinctively
 * named database is ever dropped.
 */

const USER = process.env.PGUSER ?? "la";
const PORT = process.env.PGPORT ?? "5432";
const HOST = process.env.PGHOST;
// The psql target strips every inherited PG* variable (the connection string is its only authority),
// so a password-authenticated server (CI's postgres:16 service) needs PGPASSWORD written into the URL.
const ENV_PASSWORD = process.env.PGPASSWORD;

export function connectionFor(database: string, password: string | undefined = ENV_PASSWORD, user: string = USER): string {
  const auth = password === undefined ? user : `${user}:${encodeURIComponent(password)}`;
  return `postgresql://${auth}@localhost:${PORT}/${database}${HOST !== undefined ? `?host=${encodeURIComponent(HOST)}` : ""}`;
}

/** Runs one statement; rows joined by newlines, cells by tabs. Throws on any error. */
export async function sql(database: string, statement: string): Promise<string> {
  const result = await createPsqlPostgresTarget({ connectionString: connectionFor(database) }, { applicationName: TRANSFER_APPLICATION_NAME }).query(statement);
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

import { createPsqlPostgresTarget } from "@jini-ai/db/transfer";
import { TRANSFER_APPLICATION_NAME } from "../copy-engine.js";

/**
 * @file Throwaway-database helpers for this feature's live-Postgres tests, built on the feature's own
 * `psql` target (the shared `platform/db/migration/pg-fixture.ts` is fenced to `platform/db/__tests__`).
 * Local default: Homebrew Postgres 14 on localhost:5432 as role `la`; `PGHOST`/`PGPORT`/`PGUSER`
 * override it for CI. The admin database is always `postgres`; only the caller's own distinctively
 * named database is ever dropped.
 */

const USER = process.env.PGUSER ?? "la";
const PORT = process.env.PGPORT ?? "5432";
const HOST = process.env.PGHOST;

export function connectionFor(database: string, password = process.env.PGPASSWORD, role = USER): string {
  const user = encodeURIComponent(role);
  const auth = password === undefined ? user : `${user}:${encodeURIComponent(password)}`;
  return `postgresql://${auth}@localhost:${PORT}/${database}${HOST !== undefined ? `?host=${encodeURIComponent(HOST)}` : ""}`;
}

/** Runs one statement; rows joined by newlines, cells by tabs. Throws on any error. */
export async function sql(database: string, statement: string): Promise<string> {
  const result = await createPsqlPostgresTarget({ connectionString: connectionFor(database) }, { applicationName: TRANSFER_APPLICATION_NAME }).query(statement);
  if (!result.ok) throw new Error(`${database}: ${result.error}`);
  return result.value.map((row) => row.join("\t")).join("\n");
}

export async function recreateDatabase(database: string, owner?: string): Promise<void> {
  await sql("postgres", `DROP DATABASE IF EXISTS ${database}`);
  await sql("postgres", `CREATE DATABASE ${database}${owner === undefined ? "" : ` OWNER ${owner}`}`);
}

/** A login role with its own password, so a test can choose the password a server really checks. */
export async function recreateLoginRole(role: string, password: string): Promise<void> {
  await sql("postgres", `DROP ROLE IF EXISTS ${role}`);
  await sql("postgres", `CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
}

export async function dropRole(role: string): Promise<void> {
  await sql("postgres", `DROP ROLE IF EXISTS ${role}`);
}

export async function dropDatabase(database: string): Promise<void> {
  await sql("postgres", `DROP DATABASE IF EXISTS ${database}`);
}

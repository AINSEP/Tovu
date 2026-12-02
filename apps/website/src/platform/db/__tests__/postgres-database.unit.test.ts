import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { pgContentSchemaSql } from "./pg-content-schema.js";

type PsqlStep = { args: string[]; status: number; stderr: string };
type FixtureEnvironment = { PGHOST?: string; PGUSER?: string; PGPORT?: string };

// Exercise the actual subprocess boundary. The stand-in refuses any arguments outside the plan,
// so a wrong database, missing ON_ERROR_STOP, extra CREATE or malformed DDL cannot pass unnoticed.
const PSQL_STAND_IN = `#!${process.execPath}
const assert = require('node:assert/strict');
const fs = require('node:fs');
const file = process.env.TOVU_PSQL_PLAN;
const steps = JSON.parse(fs.readFileSync(file, 'utf8'));
assert.ok(steps.length > 0, 'unexpected psql invocation');
const step = steps.shift();
assert.deepEqual(process.argv.slice(2), step.args);
fs.writeFileSync(file, JSON.stringify(steps));
process.stderr.write(step.stderr);
process.exitCode = step.status;
`;

function psqlStep({ connection, database, statement, status, stderr }: {
  connection: string[]; database: string; statement: string; status: number; stderr: string;
}, _optional: Record<string, never> = {}): PsqlStep {
  return { args: [...connection, "-d", database, "-v", "ON_ERROR_STOP=1", "-q", "-t", "-A", "-c", statement], status, stderr };
}

function checkFixture({ env, steps, script, expected }: {
  env: FixtureEnvironment; steps: PsqlStep[]; script: string; expected: unknown;
}, _optional: Record<string, never> = {}): void {
  const dir = mkdtempSync(join(tmpdir(), "tovu-postgres-wrapper-"));
  try {
    const plan = join(dir, "plan.json");
    writeFileSync(plan, JSON.stringify(steps));
    writeFileSync(join(dir, "psql"), PSQL_STAND_IN, { mode: 0o755 });
    // A fresh module graph is essential: the fixture captures libpq settings at import time.
    const childEnv: NodeJS.ProcessEnv = { ...process.env, PATH: dir, TOVU_PSQL_PLAN: plan };
    delete childEnv.PGHOST;
    delete childEnv.PGUSER;
    delete childEnv.PGPORT;
    Object.assign(childEnv, env);
    const moduleUrl = new URL("./postgres-database.ts", import.meta.url).href;
    const source = `import assert from 'node:assert/strict';
      const { freshPostgresDatabase, freshPostgresContentDatabase } = await import(${JSON.stringify(moduleUrl)});
      ${script}`;
    const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", source], {
      env: childEnv, encoding: "utf8", timeout: 60_000,
    });
    assert.equal(child.error, undefined);
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(JSON.parse(child.stdout), expected);
    assert.deepEqual(JSON.parse(readFileSync(plan, "utf8")), [], "every planned psql call must run exactly once");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("freshPostgresDatabase uses the default socket and role with no port when libpq variables are absent", () => {
  const connection = ["-h", "/tmp", "-U", "la"];
  checkFixture({ env: {}, steps: [
    psqlStep({ connection, database: "postgres", statement: "DROP DATABASE IF EXISTS tovu_wrapper_default;", status: 0, stderr: "" }),
    psqlStep({ connection, database: "postgres", statement: "CREATE DATABASE tovu_wrapper_default;", status: 0, stderr: "" }),
  ], script: 'console.log(JSON.stringify(freshPostgresDatabase("tovu_wrapper_default")));',
  expected: "postgresql://la@/tovu_wrapper_default?host=%2Ftmp" });
});

test("freshPostgresDatabase escapes the configured role and socket and forwards the configured port to psql", () => {
  const connection = ["-h", "/tmp/socket dir?#", "-U", "fixture role@tenant", "-p", "5544"];
  checkFixture({ env: { PGHOST: "/tmp/socket dir?#", PGUSER: "fixture role@tenant", PGPORT: "5544" }, steps: [
    psqlStep({ connection, database: "postgres", statement: "DROP DATABASE IF EXISTS tovu_wrapper_configured;", status: 0, stderr: "" }),
    psqlStep({ connection, database: "postgres", statement: "CREATE DATABASE tovu_wrapper_configured;", status: 0, stderr: "" }),
  ], script: 'console.log(JSON.stringify(freshPostgresDatabase("tovu_wrapper_configured")));',
  expected: "postgresql://fixture%20role%40tenant@/tovu_wrapper_configured?host=%2Ftmp%2Fsocket%20dir%3F%23&port=5544" });
});

test("freshPostgresDatabase preserves explicit empty libpq host and role and omits an empty port", () => {
  const connection = ["-h", "", "-U", ""];
  checkFixture({ env: { PGHOST: "", PGUSER: "", PGPORT: "" }, steps: [
    psqlStep({ connection, database: "postgres", statement: "DROP DATABASE IF EXISTS tovu_wrapper_empty;", status: 0, stderr: "" }),
    psqlStep({ connection, database: "postgres", statement: "CREATE DATABASE tovu_wrapper_empty;", status: 0, stderr: "" }),
  ], script: 'console.log(JSON.stringify(freshPostgresDatabase("tovu_wrapper_empty")));',
  expected: "postgresql://@/tovu_wrapper_empty?host=" });
});

test("freshPostgresContentDatabase creates the reference schema in the new database and returns its URL", () => {
  const connection = ["-h", "/tmp", "-U", "la"];
  checkFixture({ env: {}, steps: [
    psqlStep({ connection, database: "postgres", statement: "DROP DATABASE IF EXISTS tovu_wrapper_content;", status: 0, stderr: "" }),
    psqlStep({ connection, database: "postgres", statement: "CREATE DATABASE tovu_wrapper_content;", status: 0, stderr: "" }),
    psqlStep({ connection, database: "tovu_wrapper_content", statement: pgContentSchemaSql(), status: 0, stderr: "" }),
  ], script: 'console.log(JSON.stringify(freshPostgresContentDatabase("tovu_wrapper_content")));',
  expected: "postgresql://la@/tovu_wrapper_content?host=%2Ftmp" });
});

test("freshPostgresContentDatabase refuses a failed schema creation with the database name and original diagnostic", () => {
  const connection = ["-h", "/tmp", "-U", "la"];
  checkFixture({ env: {}, steps: [
    psqlStep({ connection, database: "postgres", statement: "DROP DATABASE IF EXISTS tovu_wrapper_refused;", status: 0, stderr: "" }),
    psqlStep({ connection, database: "postgres", statement: "CREATE DATABASE tovu_wrapper_refused;", status: 0, stderr: "" }),
    psqlStep({ connection, database: "tovu_wrapper_refused", statement: pgContentSchemaSql(), status: 1, stderr: "permission denied for schema public" }),
  ], script: `assert.throws(() => freshPostgresContentDatabase("tovu_wrapper_refused"), {
      name: "Error", message: 'creating the content schema in "tovu_wrapper_refused" failed: permission denied for schema public',
    }); console.log(JSON.stringify("schema refused"));`, expected: "schema refused" });
});

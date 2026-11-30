import "../helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { dropDatabase, freshPostgresDatabase, psql } from "#src/platform/db/__tests__/postgres-database";

import { initSite } from "#src/server/runtime/composition/site-dir";
import { readSealedConnectionString, STORAGE_SECRET_FILENAME } from "#src/server/runtime/composition/storage-secret";
import { initSite as initSiteWithDeps } from "../../init-site.js";
import { InternalError, ValidationError } from "../../errors.js";
import type { InitSiteDeps } from "../../ports.js";
import { readSiteDir } from "../../read-site-dir.js";
import { assertSiteOwnerLogin } from "../helpers/assert-site-owner-login.js";

/** `initSite`'s empty-database admission names few occupied tables exactly. Real Postgres, one temp database. */
const DATABASE = "tovu_init_site_occupied";
const parent = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-init-site-pg-"));

after(() => {
  dropDatabase({ database: DATABASE });
  fs.rmSync(parent, { recursive: true, force: true });
});

test("a Postgres database holding one foreign table is refused by name, before any folder is made", async () => {
  const connectionString = freshPostgresDatabase(DATABASE);
  const created = psql({ database: DATABASE, sql: "CREATE TABLE someone_elses (id int); INSERT INTO someone_elses VALUES (1);" });
  assert.ok(created.ok, created.stderr);
  const dir = path.join(parent, "site");
  await assert.rejects(initSite({ dir, storage: { kind: "postgres", secretRef: "site" }, connectionString }), {
    name: "ValidationError",
    message: "initSite: the Postgres database already holds data (public.someone_elses); a new site needs an empty database. " +
      "Adopting an existing Tovu database into a new site folder is a separate step that is not available yet.",
  });
  assert.equal(fs.existsSync(dir), false);
});

test("a new sealed Postgres site can reopen its connection and authenticate its chosen owner", async () => {
  const connectionString = freshPostgresDatabase(DATABASE);
  const dir = path.join(parent, "sealed-site");
  const created = await initSite({ dir, name: "Sealed Postgres", adminPassword: "sealed-owner-password",
    storage: { kind: "postgres", secretRef: "site" }, connectionString });
  const { config, meta } = readSiteDir({ dir: created.dir });
  assert.equal(config.name, "Sealed Postgres");
  assert.equal(meta.siteId, created.siteId);
  assert.equal(meta.siteKeyId, created.siteId);
  assert.deepEqual(meta.storage, { kind: "postgres", secretRef: "site" });
  assert.equal(await readSealedConnectionString({ siteDir: created.dir }), connectionString);
  assert.equal(fs.readFileSync(path.join(created.dir, STORAGE_SECRET_FILENAME), "utf8").includes(connectionString), false);
  assert.equal(fs.readFileSync(path.join(created.dir, ".site-meta.json"), "utf8").includes(connectionString), false);
  // A fresh opener must use the committed key/secret, not the sealer borrowed during init.
  await assertSiteOwnerLogin({ dir: created.dir, password: "sealed-owner-password", rejectedPassword: "tovu-dev" });
});

test("a failed Postgres connection seal removes the partial site before opening its store", async () => {
  const connectionString = freshPostgresDatabase(DATABASE);
  const dir = path.join(fs.realpathSync(parent), "failed-seal");
  const refusal = new InternalError({ message: "fixture connection sealing refused" });
  const calls: Array<{ siteDir: string; siteKeyId: string; connectionString: string }> = [];
  let allocatedId: string | undefined;
  const deps: InitSiteDeps = {
    runBootDataRepairs: async () => assert.fail("a Postgres opener owns repairs"),
    seedNewSiteOwner: async () => assert.fail("a failed seal must prevent owner seeding"),
    openSiteStore: async () => assert.fail("a failed seal must prevent opening the store"),
    sealConnectionStringForNewSite: async required => {
      calls.push(required);
      assert.equal(fs.existsSync(path.join(dir, "config.json")), true);
      assert.equal(fs.existsSync(path.join(dir, ".site-meta.json")), false);
      throw refusal;
    },
  };
  await assert.rejects(initSiteWithDeps({ dir, deps, storage: { kind: "postgres", secretRef: "site" }, connectionString }, {
    onAllocated: ({ siteId }) => { allocatedId = siteId; },
  }), error => error === refusal);
  assert.equal(typeof allocatedId, "string");
  assert.deepEqual(calls, [{ siteDir: path.resolve(dir), siteKeyId: allocatedId, connectionString }]);
  assert.equal(fs.existsSync(dir), false);
  const tables = psql({ database: DATABASE, sql: "SELECT table_name FROM information_schema.tables WHERE table_schema IN ('public', 'ai_chat') ORDER BY table_name;" });
  assert.equal(tables.ok, true, tables.stderr);
  assert.equal(tables.stdout.trim(), "", "a failed seal must leave the empty database untouched");
});

for (const count of [5, 6]) {
  test(`an occupied Postgres target with ${count} tables names five and reports the exact remainder`, async () => {
    const connectionString = freshPostgresDatabase(DATABASE);
    const names = ["zulu", "quebec", "mike", "golf", "delta", "alpha"].slice(0, count);
    const seeded = psql({ database: DATABASE, sql: names.map(name =>
      `CREATE TABLE ${name} (id int); INSERT INTO ${name} VALUES (1);`).join("\n") });
    assert.equal(seeded.ok, true, seeded.stderr);
    const dir = path.join(parent, `occupied-${count}`);
    await assert.rejects(initSite({ dir, storage: { kind: "postgres", secretRef: "site" }, connectionString }), error => {
      assert.ok(error instanceof ValidationError);
      const match = /^initSite: the Postgres database already holds data \(([^)]+)\); a new site needs an empty database\. Adopting an existing Tovu database into a new site folder is a separate step that is not available yet\.$/.exec(error.message);
      assert.notEqual(match, null, "the refusal must retain the complete operator diagnosis");
      const entries = match![1].split(", ");
      assert.equal(entries.length, count);
      assert.deepEqual(entries.slice(5), count === 6 ? ["and 1 more"] : []);
      const named = entries.slice(0, 5);
      assert.equal(new Set(named).size, 5);
      // Catalog ordering belongs to the adapter; the diagnostic promises five real table names.
      for (const table of named) assert.equal(names.map(name => `public.${name}`).includes(table), true, table);
      return true;
    });
    assert.equal(fs.existsSync(dir), false);
    const remaining = psql({ database: DATABASE, sql: names.map(name => `SELECT count(*) FROM ${name};`).join("\n") });
    assert.equal(remaining.ok, true, remaining.stderr);
    assert.deepEqual(remaining.stdout.trim().split("\n"), Array.from({ length: count }, () => "1"));
  });
}

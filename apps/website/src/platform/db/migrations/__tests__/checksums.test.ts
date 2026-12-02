import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { stripComments } from "../../kernel/__tests__/raw-sqlite-scan.js";
import { LEGACY_BASELINE_ID, legacyBaselineChecksum } from "../0000_legacy_baseline.js";
import { MIGRATION_CHECKSUMS } from "../checksums.js";
import { CHAT_MIGRATIONS, COMMERCE_MIGRATIONS, CONTENT_MIGRATIONS, PROJECT_MIGRATIONS } from "../index.js";
import { FROZEN_CHAIN, LEGACY_DRIZZLE_DIR } from "../legacy-sqlite.js";
import { MIGRATION_SOURCE_DIGESTS } from "../source-digests.js";

/**
 * @file Holds the migration history immutable (ADR-066 §3, §7):
 * - every step's source hashes to its source digest (`source-digests.ts`) or, without one, to its pinned checksum, so editing a shipped step
 *   goes red here instead of differing silently between databases;
 * - the legacy drizzle folder cannot grow (schema changes are TS steps now).
 *
 * `UPDATE_MIGRATION_CHECKSUMS=1` pins NEW ids only; it never rewrites an existing checksum.
 */

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, "..");
const CHECKSUMS_FILE = path.join(MIGRATIONS_DIR, "checksums.ts");

/** A TS step's checksum: its source with comments removed and whitespace collapsed. */
function sourceChecksum(id: string): string {
  const file = path.join(MIGRATIONS_DIR, `${id}.ts`);
  const text = stripComments(file, fs.readFileSync(file, "utf8")).replace(/\s+/g, " ").trim();
  return crypto.createHash("sha256").update(text).digest("hex");
}

/** What a step's source must hash to: its reviewed source digest when it has one, else its ledger checksum. */
const expectedSource = (id: string) => MIGRATION_SOURCE_DIGESTS[id] ?? MIGRATION_CHECKSUMS[id];

const derive = (id: string) => (id === LEGACY_BASELINE_ID ? legacyBaselineChecksum() : sourceChecksum(id));

/** Every pinned history as `[pin key, step]`: content ids as they are, chat ids under `chat/`. */
const PINNED = [...CONTENT_MIGRATIONS.map((step) => [step.id, step] as const), ...CHAT_MIGRATIONS.map((step) => [`chat/${step.id}`, step] as const),
  ...PROJECT_MIGRATIONS.map((step) => [`project/${step.id}`, step] as const),
  ...COMMERCE_MIGRATIONS.map((step) => [`commerce/${step.id}`, step] as const)];

test("every step's pinned checksum matches its sources", () => {
  const unpinned = PINNED.map(([id]) => id).filter((id) => MIGRATION_CHECKSUMS[id] === undefined);
  if (process.env.UPDATE_MIGRATION_CHECKSUMS === "1" && unpinned.length > 0) {
    const lines = unpinned.map((id) => `  "${id}": "${derive(id)}",\n`).join("");
    fs.writeFileSync(CHECKSUMS_FILE, fs.readFileSync(CHECKSUMS_FILE, "utf8").replace(/\n};\n$/, `\n${lines}};\n`));
    return;
  }
  assert.deepEqual(unpinned, [], "pin new steps with UPDATE_MIGRATION_CHECKSUMS=1");
  for (const [id, step] of PINNED) {
    assert.equal(derive(id), expectedSource(id), `${id} changed after it was pinned; add a new step instead`);
    assert.equal(step.checksum, MIGRATION_CHECKSUMS[id]);
  }
});

test("source digests only refine ledger checksums of TS steps", () => {
  for (const id of Object.keys(MIGRATION_SOURCE_DIGESTS)) {
    assert.notEqual(MIGRATION_CHECKSUMS[id], undefined, `${id} has a source digest but no ledger checksum`);
    assert.notEqual(id, LEGACY_BASELINE_ID, "the legacy baseline hashes the drizzle chain, not a source file");
  }
});

test("the checksum catalog has exactly the registered migration keys and lowercase SHA-256 values", () => {
  // The manifests are the independent inventory; an orphan pin would otherwise evade the source check above.
  assert.deepEqual(Object.keys(MIGRATION_CHECKSUMS).sort(), PINNED.map(([id]) => id).sort());
  for (const [id, checksum] of Object.entries(MIGRATION_CHECKSUMS)) {
    assert.match(checksum, /^[0-9a-f]{64}$/, `${id} must contain a lowercase SHA-256 digest`);
  }
});

test("the legacy drizzle chain is frozen", () => {
  const sqlFiles = fs.readdirSync(LEGACY_DRIZZLE_DIR).filter((name) => name.endsWith(".sql"));
  assert.equal(sqlFiles.length, FROZEN_CHAIN.length, "no new drizzle migrations: write a TS step in platform/db/migrations");
  assert.ok(sqlFiles.sort().at(-1)?.startsWith(FROZEN_CHAIN.lastTag));
});

test("0012 activation appends the final checksum after 0011 without replacing history", () => {
  assert.deepEqual(CONTENT_MIGRATIONS.filter(step => step.id <= "0012_secrets_vault").slice(-2).map(step => step.id), ["0011_drop_empty_core_commerce_tables", "0012_secrets_vault"]);
  assert.equal(expectedSource("0012_secrets_vault"), sourceChecksum("0012_secrets_vault"));
  assert.equal(MIGRATION_CHECKSUMS["0011_drop_empty_core_commerce_tables"], "047fc0b89a63c6a42a82e63d3e6d5f5065be0359a99e8740779ef794a4b0b9ad");
});

test("0013 activation pins the data-only conversion after the historical vault step", () => {
  assert.deepEqual(CONTENT_MIGRATIONS.filter(step => step.id <= "0013_unify_vault_credentials").slice(-2).map(step => step.id), ["0012_secrets_vault", "0013_unify_vault_credentials"]);
  assert.equal(expectedSource("0013_unify_vault_credentials"), sourceChecksum("0013_unify_vault_credentials"));
});

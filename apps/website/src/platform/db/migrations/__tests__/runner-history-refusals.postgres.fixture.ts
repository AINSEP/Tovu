import assert from "node:assert/strict";
import { sql } from "kysely";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import type { MigrationStep } from "@jini-ai/core/contracts/storage";
import { MigrationChecksumError, UnknownAppliedMigrationError } from "@jini-ai/db/migrate";

import {
  CHAT_MIGRATIONS, CONTENT_MIGRATIONS, migrateChatDatabase, migrateContentDatabase,
} from "../index.js";
import { runMigrations } from "../runner.js";

type History = "content" | "chat";
type Refusal = "checksum" | "unknown";

export async function prepareHistoryRefusals({ kernel }: { kernel: KyselyKernel<unknown> }, _optional = {}): Promise<void> {
  await migrateContentDatabase({ kernel });
  await migrateChatDatabase({ kernel });
  await kernel.execute(sql`CREATE TABLE t19_history_probe (id text PRIMARY KEY, value text NOT NULL)`);
  await kernel.execute(sql`INSERT INTO t19_history_probe VALUES ('preserve', 'original')`);
}

async function readLedgers({ kernel }: { kernel: KyselyKernel<unknown> }, _optional = {}) {
  return {
    content: await kernel.query(sql`SELECT id, checksum, applied_at FROM public.tovu_migrations ORDER BY id`),
    chat: await kernel.query(sql`SELECT id, checksum, applied_at FROM ai_chat.tovu_chat_migrations ORDER BY id`),
  };
}

/** Mutate only this test runtime's step list; shipped sources, pins and recorded history remain untouched. */
function runtimeWithBadHistory(
  { history, refusal }: { history: History; refusal: Refusal }, _optional = {},
) {
  const original = history === "content" ? CONTENT_MIGRATIONS : CHAT_MIGRATIONS;
  const last = original[original.length - 1]!;
  const expected = last.checksum === "f".repeat(64) ? "e".repeat(64) : "f".repeat(64);
  const steps = refusal === "unknown" ? original.slice(0, -1) :
    original.map(step => step.id === last.id ? { ...step, checksum: expected } : step);
  return { original, steps, last, expected };
}

function pendingProbe({ onAttempt }: { onAttempt: () => void }, _optional = {}): MigrationStep<KyselyKernel<unknown>> {
  return {
    id: "9999_t19_pending_probe", checksum: "a".repeat(64),
    up: async kernel => {
      onAttempt();
      // Explicit public qualification also detects an incorrectly admitted schema-scoped chat run.
      await kernel.execute(sql`CREATE TABLE public.t19_pending_probe (id text PRIMARY KEY)`);
      await kernel.execute(sql`UPDATE public.t19_history_probe SET value = 'changed' WHERE id = 'preserve'`);
    },
  };
}

export async function assertHistoryRefusal(
  { kernel, history, refusal }: { kernel: KyselyKernel<unknown>; history: History; refusal: Refusal }, _optional = {},
): Promise<void> {
  const before = await readLedgers({ kernel });
  const runtime = runtimeWithBadHistory({ history, refusal });
  const options = history === "chat" ? { ledgerTable: "tovu_chat_migrations", schema: "ai_chat" } : {};
  let attempts = 0;
  const pending = pendingProbe({ onAttempt: () => { attempts += 1; } });
  await assert.rejects(runMigrations({ kernel, steps: [...runtime.steps, pending] }, options), error => {
    if (refusal === "unknown") {
      assert.ok(error instanceof UnknownAppliedMigrationError);
      assert.deepEqual(error.ids, [runtime.last.id]);
    } else {
      assert.ok(error instanceof MigrationChecksumError);
      assert.equal(error.id, runtime.last.id);
      assert.equal(error.recorded, runtime.last.checksum);
      assert.equal(error.expected, runtime.expected);
    }
    return true;
  });
  assert.equal(attempts, 0, "a rejected history must not enter pending migration code, even if it would roll back");
  assert.deepEqual(await readLedgers({ kernel }), before, "both ledgers retain their exact ids, checksums and timestamps");
  assert.deepEqual(await kernel.query(sql`SELECT id, value FROM public.t19_history_probe`), [{ id: "preserve", value: "original" }]);
  assert.deepEqual(await kernel.query(sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 't19_pending_probe'`), []);
  const retry = await runMigrations({ kernel, steps: runtime.original }, options);
  assert.deepEqual(retry.applied, []);
  assert.deepEqual(retry.alreadyApplied, runtime.original.map(step => step.id));
  assert.deepEqual(await readLedgers({ kernel }), before, "a correct runtime can reopen the database after refusal without repairing history");
}

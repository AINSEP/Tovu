import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";

import { contentKernel } from "#src/platform/db/content-kernel";
import { bindProcessIncidentReporter } from "#src/platform/observability/process-incident-reporter";
import { assertReporterDiagnostics, recordingComposedReporter } from "#src/server/__tests__/helpers/composed-reporter-probe";
import { staleColumnsOnSecondRead } from "../../../../features/plugins/__tests__/stale-columns-proxy.js";
import { recordedDataModuleInstaller } from "../site-deps/data-module-report.js";

const column = (name: string, primaryKey = false) => ({ name, type: "TEXT" as const, primaryKey });
const decl = (columns: ReturnType<typeof column>[]) => ({
  pluginId: "hello",
  pluginTier: "tier-2" as const,
  provenance: { sourceUrl: "test://hello", publisher: "test" },
  tables: [{ name: "widgets", columns }],
});

test("a failed boot table install records the database's own error and logs its error id", async t => {
  const db = new Database(":memory:");
  t.after(() => { db.close(); bindProcessIncidentReporter({ reporter: undefined }); });
  const { reporter, records } = recordingComposedReporter();
  bindProcessIncidentReporter({ reporter });
  const lines: string[] = [];
  const install = recordedDataModuleInstaller({ logger: { warn: ({ message }) => { lines.push(message); }, error: ({ message }) => { lines.push(message); } } });
  await install({ db: contentKernel({ store: db }), dbPath: ":memory:", decl: decl([column("id", true)]) });

  // Verification inside the DDL transaction cannot see the new column, so the install fails.
  const proxied = staleColumnsOnSecondRead(db, "p_hello__widgets");
  const result = await install({ db: contentKernel({ store: proxied }), dbPath: ":memory:", decl: decl([column("id", true), column("sku")]) });

  assert.equal(result.error?.code, "DDL_FAILED");
  assertReporterDiagnostics({ records, operation: "data-module.install", diagnostics: [/post-DDL verification failed/] });
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /^\[data-module\] The tables for plugin hello could not be created or altered; the change was rolled back\. \(error ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}\)$/);
});

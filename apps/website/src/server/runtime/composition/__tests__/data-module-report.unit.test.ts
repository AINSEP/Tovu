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

/** The installer over a recording reporter and log, on a disposable database. */
function installerProbe(t: test.TestContext) {
  const db = new Database(":memory:");
  t.after(() => { db.close(); bindProcessIncidentReporter({ reporter: undefined }); });
  const { reporter, records } = recordingComposedReporter();
  bindProcessIncidentReporter({ reporter });
  const lines: string[] = [];
  const install = recordedDataModuleInstaller({ logger: { warn: () => {}, error: ({ message }) => { lines.push(message); } } });
  return { db, records, lines, install };
}
const ERROR_ID = String.raw`\(error ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}\)$`;

test("an invalid table declaration is recorded once and the result is returned unchanged", async t => {
  const { db, records, lines, install } = installerProbe(t);

  const result = await install({ db: contentKernel({ store: db }), dbPath: ":memory:", decl: decl([]) });

  assert.equal(result.ok, false);
  assert.equal(result.error?.code, "NO_COLUMNS");
  assertReporterDiagnostics({ records, operation: "data-module.install", diagnostics: [/NO_COLUMNS: table widgets declares no columns/] });
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, new RegExp(String.raw`^\[data-module\] table widgets declares no columns ` + ERROR_ID));
});

test("a refused change of plugin identity is recorded once, in plain words", async t => {
  const { db, records, lines, install } = installerProbe(t);
  await install({ db: contentKernel({ store: db }), dbPath: ":memory:", decl: decl([column("id", true)]) });

  const other = { ...decl([column("id", true), column("sku")]), provenance: { sourceUrl: "test://other", publisher: "other" } };
  const result = await install({ db: contentKernel({ store: db }), dbPath: ":memory:", decl: other });

  assert.equal(result.error?.code, "IDENTITY_ADOPTION_REQUIRES_CONSENT");
  assertReporterDiagnostics({ records, operation: "data-module.install", diagnostics: [/IDENTITY_ADOPTION_REQUIRES_CONSENT/] });
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, new RegExp(String.raw`^\[data-module\] Plugin hello has saved data from a different source, so its tables were not changed\. Your consent is needed before it can reuse that data\. ` + ERROR_ID));
});

test("an error thrown while installing is recorded once and rethrown", async t => {
  const { db, records, lines, install } = installerProbe(t);
  // Jini asks which file is open outside its own error handling, so this failure is thrown.
  const failing = new Proxy(db, {
    get(target, prop) {
      const value = Reflect.get(target, prop) as unknown;
      if (typeof value !== "function") return value;
      const bound = (value as (...args: unknown[]) => unknown).bind(target);
      if (prop !== "prepare") return bound;
      return (text: string) => {
        if (text.includes("pragma_database_list")) throw new Error("the open database file could not be read");
        return bound(text);
      };
    },
  });

  await assert.rejects(
    install({ db: contentKernel({ store: failing }), dbPath: "/nonexistent/site.db", decl: decl([column("id", true)]) }),
    /the open database file could not be read/,
  );

  assertReporterDiagnostics({ records, operation: "data-module.install", diagnostics: [/the open database file could not be read/] });
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, new RegExp(String.raw`^\[data-module\] The tables for plugin hello could not be installed\. ` + ERROR_ID));
});

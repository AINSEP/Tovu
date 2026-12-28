# Database and migrations

[`apps/website/src/server/runtime/composition/open-site-store.ts`](../../apps/website/src/server/runtime/composition/open-site-store.ts) opens the site's content and chat stores and returns a close function. Paths below start at `apps/website/src/` unless marked otherwise.

## Locate the data

- On SQLite, [`platform/site-dir/site-databases.ts`](../../apps/website/src/platform/site-dir/site-databases.ts) resolves `content.db` and `chat.db` in the site or in app data. App-data placement requires a stable site identity and checks ownership. Copying the site directory alone can leave the databases behind.
- [`server/runtime/composition/site-paths.ts`](../../apps/website/src/server/runtime/composition/site-paths.ts) handles overrides. A regular file given as `TOVU_CONTENT_DB` must still be named `content.db`. The operations journal defaults to `ops/database-journal.db` beside it. Chat attachments default to a directory under site uploads.
- [`server/runtime/composition/open-site-store.ts`](../../apps/website/src/server/runtime/composition/open-site-store.ts) also accepts Postgres and PGlite. The PGlite owner starts the database and other clients wait for its socket. Both Postgres paths run content and chat migrations against a common kernel. Chat uses the `ai_chat` schema in [`platform/db/migrations/index.ts`](../../apps/website/src/platform/db/migrations/index.ts).

## Where SQLite changes drivers

[`platform/db/kernel/drivers/sqlite.ts`](../../apps/website/src/platform/db/kernel/drivers/sqlite.ts) passes Tovu's opener to the shared `@jini-ai/db/kernel/sqlite` functions. The kernel accepts a native handle or a wrapper with `$client`. The opener is the place to trace driver behavior.

[`platform/db/kernel/drivers/sqlite-driver.ts`](../../apps/website/src/platform/db/kernel/drivers/sqlite-driver.ts) checks for `node:sqlite` once. When available, it wraps `DatabaseSync` and maps numeric errors to symbolic SQLite codes. It loads `better-sqlite3` only when the built-in driver is absent. An open or query error never triggers a second driver attempt. A `better-sqlite3` type annotation alone does not identify the running driver.

To change the driver adapter, run [`platform/db/kernel/__tests__/sqlite-driver.test.ts`](../../apps/website/src/platform/db/kernel/__tests__/sqlite-driver.test.ts). It repeats the contract in a child process with built-in SQLite disabled. The tests cover bindings, rollback, locking, snapshots and backups.

## How a site reaches the current schema

1. [`server/runtime/composition/open-site-content-db.ts`](../../apps/website/src/server/runtime/composition/open-site-content-db.ts) opens SQLite and recovers interrupted plugin data migrations first. It reopens the connection after a snapshot restore. Only then does it migrate content and call `prepareContentStore` for the watermark and seed data.
2. [`platform/db/sqlite/content-db.ts`](../../apps/website/src/platform/db/sqlite/content-db.ts) supplies a pre-migration copy path under `ops/` for file databases. Check the warnings if a copy was skipped. [`platform/db/migrations/0000_legacy_baseline.ts`](../../apps/website/src/platform/db/migrations/0000_legacy_baseline.ts) and [`platform/db/migrations/legacy-sqlite.ts`](../../apps/website/src/platform/db/migrations/legacy-sqlite.ts) handle adoption of the frozen SQLite history.
3. [`platform/db/migrations/index.ts`](../../apps/website/src/platform/db/migrations/index.ts) lists ordered steps for content, chat, project and opt-in commerce. Each has its own ledger. [`platform/db/migrations/runner.ts`](../../apps/website/src/platform/db/migrations/runner.ts) calls `@jini-ai/db/migrate` with `tovu_migrations` as the default ledger.
4. A rerun skips recorded steps. Unknown IDs or changed checksums stop migration. A failing step rolls back and blocks later steps. See [`platform/db/migrations/__tests__/runner.test.ts`](../../apps/website/src/platform/db/migrations/__tests__/runner.test.ts).

**ADR exception.** Repository file [`ADS-memory/reports/architecture/ADR-066-kysely-query-layer.md`](../../ADS-memory/reports/architecture/ADR-066-kysely-query-layer.md) supersedes ADR-015's Drizzle query and migration decisions. Its statement that the frozen chain never runs through Drizzle again is too broad. The synchronous `openContentDb` in [`platform/db/sqlite/content-db.ts`](../../apps/website/src/platform/db/sqlite/content-db.ts) still calls Drizzle when fresh bootstrap does not apply. That path does not run the full site history. Use `openContentDbReadOnly` there for inspection.

## Add a content migration

Follow [`platform/db/migrations/0050_ledger_actor_kind.ts`](../../apps/website/src/platform/db/migrations/0050_ledger_actor_kind.ts). Give a new step a unique ordered ID and an `up` function. Register it in [`platform/db/migrations/index.ts`](../../apps/website/src/platform/db/migrations/index.ts). Keep the fresh SQLite bootstrap in sync where it uses the same statements, as in [`platform/db/sqlite/fresh-content-db.ts`](../../apps/website/src/platform/db/sqlite/fresh-content-db.ts).

Compute the new SHA-256 pin with the `sourceChecksum` rule in [`platform/db/migrations/__tests__/checksums.test.ts`](../../apps/website/src/platform/db/migrations/__tests__/checksums.test.ts). It strips comments and collapses whitespace. Add the pin to [`platform/db/migrations/checksums.ts`](../../apps/website/src/platform/db/migrations/checksums.ts) before loading the history. The test contains an `UPDATE_MIGRATION_CHECKSUMS=1` branch, but `pinned()` in [`platform/db/migrations/index.ts`](../../apps/website/src/platform/db/migrations/index.ts) throws on an absent key during import, before the test can run.

Preserve existing ledger checksums. For some reviewed edits the test compares source text against [`platform/db/migrations/__tests__/source-digests.ts`](../../apps/website/src/platform/db/migrations/__tests__/source-digests.ts) separately. Test upgrades and fresh databases following [`platform/db/migrations/__tests__/ledger-actor-kind-step.test.ts`](../../apps/website/src/platform/db/migrations/__tests__/ledger-actor-kind-step.test.ts) and [`platform/db/migrations/__tests__/runner.postgres.test.ts`](../../apps/website/src/platform/db/migrations/__tests__/runner.postgres.test.ts).

## Run content contracts across database engines

Content contract suites that use the shared test matrix run on SQLite and PGlite by default. Set `TEST_CONTENT_POSTGRES=1` to add a real PostgreSQL target using the same contract assertions. Set `PGHOST`, `PGPORT`, and `PGUSER` for a disposable PostgreSQL fixture server. The test role needs database creation permission. Each test process creates, migrates and removes its own database on that server.

```sh
TEST_CONTENT_POSTGRES=1 npm test
```

The setting adds PostgreSQL wherever the content matrix is used. Engine-specific and chat suites use their own fixtures.

## Moving a site to Postgres

The storage move command supports a stopped PGlite site. Stop the site and
its workers before starting the move. The mover holds the PGlite owner lock
through the copy, verification and metadata switch, then retains the source
directory for inspection. Restart the site and verify it is using Postgres
before removing the old data.

The database transfer tools copy snapshots for use in a separate destination.
The running site continues to use its current database, and changes after the
snapshot stay at the source.

Live cutover requires an engine-level write barrier covering every process that
writes to the source, including the web server, agent, jobs, and plugin
workers. The barrier must reject new writes, drain in-flight transactions,
and remain held through the final verified copy and connection switch.
Recovery must leave exactly one writable source and must be tested with a
process that restarts during the cutover. An operation lock or an unchanged
revision watermark alone cannot establish that guarantee.

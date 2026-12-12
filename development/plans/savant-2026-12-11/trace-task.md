# Task: wire Jini's SQLite trace into Tovu (dev and test only)

Repo AINSEP/Tovu. Base on origin/fix/jini-0715-wiring at 800b25a381 or later. Fetch first. Jini 0.7.16 is already bumped on that branch (ac19dfc2db), so do not change any dependency.
Push one branch, codex/trace-wiring. No PR.

## Read first
- `node_modules/@jini-ai/provider-plugins/plugins/observability-sqlite-trace/0.7.16/README.md` and `jini.plugin.json`. The package export `@jini-ai/provider-plugins/observability-sqlite-trace` resolves to the manifest.
- `apps/website/src/server/runtime/composition/provider-plugins.ts`. It already loads `ai_trace` and `observability` providers from installed plugins: `replaceSlot` calls `host.initialize(...)` with `factoryOptions` from `exportOptions(contract)`. Today `exportOptions` supplies no `open`, `exactSecrets` or `onFailure`, so `sqlite_trace` cannot start.
- `apps/website/src/server/runtime/composition/error-reporter.ts` (`createTovuErrorReporter`, `trackerReportPort`).
- `apps/website/src/platform/db/kernel/drivers/sqlite-driver.ts`. It is the node:sqlite seam, with better-sqlite3 only as a fallback.

## Facts from the Jini steward (verify each against the installed types before relying on it)
- Provider id `sqlite_trace`. Contracts: `ai_trace` and `observability`.
- `host.initialize({ contract, id: 'sqlite_trace', input }, { factoryOptions })` returns a lease `{ port, isCurrent, dispose }`, or undefined when unavailable. Use `lease.port`. Dispose the leases first, then the host.
- Conflicting notes on `validate`: one note says it receives the port itself, another shows `({ provider }) => …`. Read the `@jini-ai/plugins/host` types and use what they declare. Report which one is right.
- Integrity: refuse `server/index.mjs` when its sha256 does not match `manifest.integrity`. Tovu's existing loader may already do this; confirm it does and do not duplicate it.
- `readTraceTimeline` (`…/observability-sqlite-trace/reader`) returns `{ traces, run, events, notice? }`. `run` is an array.
- `trace-run.mjs` prints Node's SQLite experimental warning; set `NODE_NO_WARNINGS=1` when calling it.

## Build
1. Use Tovu's existing provider host. Do not build a second loader.
2. Turn the trace on only when env `TOVU_AI_TRACE_PATH` is set. Input: `{ path, app: 'tovu', scenario: TOVU_AI_TRACE_SCENARIO ?? 'default', commit: <git short sha or 'unknown'> }`.
3. factoryOptions:
   - `open`: an adapter over the existing sqlite-driver seam.
   - `exactSecrets`: the host's known secret values, for redaction.
   - `onFailure`: logs one plain line and never crashes the server.
4. Refuse a trace path that is `content.db`, `chat.db` or any other app database, with a plain message (owner rule: no generic errors).
5. Every incident from `createTovuErrorReporter` must land in the trace's `errors` table with its `ERR-…` id plus `trace_id` and `span_id`. Check whether `trackerReportPort` already does this. If it doesn't, give the reporter the sqlite port, with SQLite first in `combineObservabilityPorts` as the README says.
6. Add npm script `dev:traced`. It starts the normal dev server with `TOVU_AI_TRACE_PATH` defaulting to `.tovu-trace/tovu-trace.sqlite`. Add `.tovu-trace/` to `.gitignore`.

## Tests (each must fail without the change)
- With the env set, a reporter incident can be read back through `readTraceTimeline({ by: { incidentId } })`, with trace_id and span_id present.
- An assistant turn run through the existing fake-model/headless assistant harness (find the one the admin assistant integration tests use) writes a run with at least one model event and one tool event to the trace.
- Without the env, no trace file is created.
- An app-database path is refused with the plain message.

Test integrity: no skips, no ignore comments, no weakened assertions, and no mocking the unit under test. Report the test count before and after.

## Then: headless traced run (report only)
Run the existing admin-assistant integration/unit suites that use fake models once with `TOVU_AI_TRACE_PATH` set. Then run `trace-run.mjs <trace> --json` and summarize:
- runs recorded;
- errors table rows (ERR ids);
- any tool failures or refusals visible in the trace that the tests did not assert.
Do not fix those. List each with its ERR id, run id and a one-line description.

## Final message
- files changed;
- how to start a traced dev server;
- which `validate` shape is correct;
- the headless trace summary;
- gaps in the Jini plugin you hit (these go to Jini).

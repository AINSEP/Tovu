# Run log — old reds, TARGET=tovu

## 2026-11-30T07:00:58Z — STARTED

- Tovu HEAD: 55815342e1 on fix/old-reds-tovu (checkout OK).
- Jini: 8730901c (main), read-only reference.
- Plan: set up Node 24 + deps, run admin vitest once, build work list from tovu-main-fails.txt, group, dispatch ≤3 subagents.

## 2026-11-30T07:03:33Z — PROGRESS

- Node 24.22.3 in ~/.local/node24. `npm ci` 0, sdk build 0, `npm ci --prefix apps/admin` 0, `npm ci --prefix apps/site-chat` 0.
- ASSUMPTION/deviation from brief: a local Postgres 16 IS available in the image (/usr/lib/postgresql/16). Started it (`service postgresql start`), set postgres password, created `commerce_test` — same as CI's service container. So pg-backed tests are NOT env-only here.
- Re-running the 209 failing root files (from tovu-main-fails.txt) locally, concurrency 3, then admin vitest --maxWorkers=2. Local result is the work list.

## 2026-11-30T07:17:11Z — PROGRESS

- Local rerun of the 209 CI-failing root files (concurrency 3): `root exit 1`, 2448 ok / 379 not-ok top-level TAP entries; 490 failing leaf tests (incl. ~99 cancelledByParent noise) in **196 files**. Per-file list: `old-reds-2026-11-29/tovu-local-rerun/fails.tsv`.
- Confirmed pg tests run for real here (e.g. search-index.postgres.test.ts fails on a stale deep-equal missing `createdByKind: 'person'`, not on connection).
- Grouped into 13 groups (g01–g13, ~16 files each, path-sorted; g13 also carries the desktop websites-width test). Group files in `tovu-local-rerun/gNN.txt`.
- Dispatched g01, g02, g03 (opus-high subagents, max 3 concurrent). Admin vitest (`--maxWorkers=2`) is still running in the background.

# Run log — old reds, TARGET=tovu

## 2026-11-30T07:00:58Z — STARTED

- Tovu HEAD: 55815342e1 on fix/old-reds-tovu (checkout OK).
- Jini: 8730901c (main), read-only reference.
- Plan: set up Node 24 + deps, run admin vitest once, build work list from tovu-main-fails.txt, group, dispatch ≤3 subagents.

## 2026-11-30T07:03:33Z — PROGRESS

- Node 24.22.3 in ~/.local/node24. `npm ci` 0, sdk build 0, `npm ci --prefix apps/admin` 0, `npm ci --prefix apps/site-chat` 0.
- ASSUMPTION/deviation from brief: a local Postgres 16 IS available in the image (/usr/lib/postgresql/16). Started it (`service postgresql start`), set postgres password, created `commerce_test` — same as CI's service container. So pg-backed tests are NOT env-only here.
- Re-running the 209 failing root files (from tovu-main-fails.txt) locally, concurrency 3, then admin vitest --maxWorkers=2. Local result is the work list.

# Cloud fix — Tovu run 2 (2026-12-02)

TARGET=tovu BRANCH=integ/all-1202-tovu RUN=2 HARD-STOP=20:00 UTC.

## 2026-12-02T17:03:25Z — STARTED

- Tovu: integ/all-1202-tovu checked out at 0dc6634064b917c83448987b6927379faf4c60f3 (ok). Log in worktree /home/user/tovu-log on cloud/fix-1202.
- Jini (read-only): 5275010fe069c730225cc5d41d9358161dc3c418 (branch: detached).
- Input tovu-ci-fails.txt has 328 entries. ASSUMPTION: `tovu-ci-failed.log` is NOT present on cloud/fix-1202 (only tovu-ci-fails.txt + jini-new-fails.txt exist) — will derive errors by running tests locally.
- Next: Node 24 + npm ci + sdk/contracts build, then run failing test files grouped by file.

## 2026-12-02T17:11:01Z — PROGRESS

- Setup: Node v24.23.0 tarball; `npm ci` root + admin OK (exit 0). FAILURE-ish: npm 11 `allowScripts` skipped install scripts for better-sqlite3, argon2, esbuild, node-pty — fixed with `npm rebuild better-sqlite3 argon2 esbuild node-pty` (root) and `npm rebuild esbuild` (admin). sdk + contracts built.
- Full admin vitest and full root `npm run test:ci` (TEST_CONCURRENCY=2) running in background to get the real local failure list.
- `tsc -p tsconfig.tests.json` (exit 2, 239 errors total; most are type-only and may pre-exist on main) used to enumerate missing exports/modules.
- Fixed + pushed to integ/all-1202-tovu: 0ef30a6012 (routing adapter / project-key host / media contributions), plus a second commit: tests retargeted at cut owners, export modifiers restored, pre-consent-cache seam restored. 14 root test files now pass locally.

# Run log — old reds, TARGET=jini

## 2026-11-30T07:01:14Z — STARTED

Jini checkout: OK, branch fix/old-reds-jini from origin/main @ 8730901cddf6a312c4409385fddefdbe220de236.
Tovu checkout: OK, fix/old-reds-tovu @ 55815342e1bba1901294c91dd5f7fff05b9001d5 (log worktree /home/user/tovu-log; main Tovu checkout detached so the worktree can hold the branch).
Next: install Node 24 + pnpm, build Jini, run script tests + pnpm -r test to re-derive the failing list.

## 2026-11-30T07:15:18Z — PROGRESS

Setup OK: Node v24.22.3, pnpm install OK, pnpm --no-bail -r build exit 0. Script vitest (scripts/__tests__): 11 failed files / 59 passed — matches CI log count. 4 of them are 5s/10s timeouts (likely load-only; will re-run with longer timeout). pnpm -r test running in background.

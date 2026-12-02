# Cloud fix — Tovu run 4 (2026-12-02)

TARGET=tovu BRANCH=integ/all-1202-tovu (start head 18cc0753d9, Jini 0.7.5-next.3) RUN=4 HARD-STOP=01:30 UTC.
Run-4 difference: Jini fixes allowed on Jini branch `codex/fix-run4` (from Jini main), logged under JINI CHANGES.

## 2026-12-02T22:42:36Z — STARTED

- Tovu: integ/all-1202-tovu at 18cc0753d9; log worktree /home/user/tovu-log on cloud/fix-1202.
- Jini checkout: e2c01175 (branch: detached).
- Inputs: merge-fix-1202/tovu-ci-fails-run4.txt (14 tests), tovu-ci-run4-notes.md.
- Plan: (1) the 14 tests; (2) desktop pre-push gates (`apps/desktop: npm run gates`) — tests, renderer typecheck, typecheck-e2e; then push 71c76a5ad2 patch normally.

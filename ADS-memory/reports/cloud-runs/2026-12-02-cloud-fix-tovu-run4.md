# Cloud fix — Tovu run 4 (2026-12-02)

TARGET=tovu BRANCH=integ/all-1202-tovu (start head 18cc0753d9, Jini 0.7.5-next.3) RUN=4 HARD-STOP=01:30 UTC.
Run-4 difference: Jini fixes allowed on Jini branch `codex/fix-run4` (from Jini main), logged under JINI CHANGES.

## 2026-12-02T22:42:36Z — STARTED

- Tovu: integ/all-1202-tovu at 18cc0753d9; log worktree /home/user/tovu-log on cloud/fix-1202.
- Jini checkout: e2c01175 (branch: detached).
- Inputs: merge-fix-1202/tovu-ci-fails-run4.txt (14 tests), tovu-ci-run4-notes.md.
- Plan: (1) the 14 tests; (2) desktop pre-push gates (`apps/desktop: npm run gates`) — tests, renderer typecheck, typecheck-e2e; then push 71c76a5ad2 patch normally.

## 2026-12-02T22:49:35Z — PROGRESS

- Setup: Node v24.23.0, root/admin npm ci + rebuild native (same npm 11 allowScripts issue as run2), sdk+contracts built.
- Local run of the 9 root files from tovu-ci-fails-run4: 9 CI-listed tests failing; import-plugin-state ×2 and collections-entries-real-composition PASS locally (CI-only; recheck later).
- Pushed to integ/all-1202-tovu: 415974029e (onHealError wiring from Jini next.3 → publish-credentials.tw4 ×2; product-contracts sign-in approval; Chrome default ON per owner commit c5acd23f65), da0a7ec70d (Recharts approval + version pins → next.3; members-oidc no-pin premise).
- Desktop gates baseline (`apps/desktop: npm run gates`): tree-quiet OK, single-jini OK, typecheck red (renderer ChatBridgePort), typecheck-e2e red (Jini 0.7.5 type drift). Subagent dispatched on desktop gates.

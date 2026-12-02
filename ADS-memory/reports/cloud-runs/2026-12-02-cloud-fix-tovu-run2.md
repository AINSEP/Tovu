# Cloud fix — Tovu run 2 (2026-12-02)

TARGET=tovu BRANCH=integ/all-1202-tovu RUN=2 HARD-STOP=20:00 UTC.

## 2026-12-02T17:03:25Z — STARTED

- Tovu: integ/all-1202-tovu checked out at 0dc6634064b917c83448987b6927379faf4c60f3 (ok). Log in worktree /home/user/tovu-log on cloud/fix-1202.
- Jini (read-only): 5275010fe069c730225cc5d41d9358161dc3c418 (branch: detached).
- Input tovu-ci-fails.txt has 328 entries. ASSUMPTION: `tovu-ci-failed.log` is NOT present on cloud/fix-1202 (only tovu-ci-fails.txt + jini-new-fails.txt exist) — will derive errors by running tests locally.
- Next: Node 24 + npm ci + sdk/contracts build, then run failing test files grouped by file.

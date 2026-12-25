# Testing and CI

Choose the runner that owns the file. The root, admin and desktop suites have separate entry points in [`package.json`](../../package.json), [`apps/admin/package.json`](../../apps/admin/package.json) and [`apps/desktop/package.json`](../../apps/desktop/package.json). All paths here start at the repository root.

## Run the right suite

| Command from the root | Scope and setup |
| --- | --- |
| `npm test` | [`package.json`](../../package.json) runs Node's `--test` with `tsx`, module mocks and [`development/test-support/composed-bundle-env.ts`](../../development/test-support/composed-bundle-env.ts). Its globs cover website, shared packages, site chat, agent plugin tests and selected development tests. `TEST_CONCURRENCY` and `TEST_SHARD` control parallelism and partitioning. |
| `npm --prefix apps/admin test` | [`apps/admin/package.json`](../../apps/admin/package.json) runs Vitest. [`apps/admin/vitest.config.ts`](../../apps/admin/vitest.config.ts) uses jsdom and [`apps/admin/src/__tests__/setup.ts`](../../apps/admin/src/__tests__/setup.ts). Append `--` and a test path relative to the admin app to narrow the run. |
| `npm --workspace apps/desktop test` | [`.github/workflows/test-branch.yml`](../../.github/workflows/test-branch.yml) runs the desktop workspace as a unit. [`development/scripts/affected-tests.ts`](../../development/scripts/affected-tests.ts) selects the suite as a boolean because desktop has two loader passes. |

When reproducing a full root shard, check [`.github/workflows/test-branch.yml`](../../.github/workflows/test-branch.yml) for Node 24, the SDK build, separate site-chat install, Chromium, Postgres 16, the commerce database and FFmpeg. A single Node test can have fewer prerequisites.

## What runs on a branch?

[`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) runs type checks, boundary checks, lint and the hook injection check on pushes to `main` and pull requests targeting `main` or `general-work`. The test matrices have their own triggers.

[`.github/workflows/test-branch.yml`](../../.github/workflows/test-branch.yml) runs on pushes and pull requests targeting `main`, `general-work` or `release/**`, matching version tags and manual dispatch. It passes the PR base SHA, previous push SHA or dispatch base to the planner. Tags, release branches, forced pushes and a zero previous SHA clear the base for a full plan.

Preview with `npm run test:affected:plan -- --base origin/main`. [`development/scripts/affected-tests.ts`](../../development/scripts/affected-tests.ts) compares against the merge base. Local previews include edits and untracked files. GitHub mode compares commits. The script prints a plan. The workflow executes it.

- [`development/scripts/affected-tests.ts`](../../development/scripts/affected-tests.ts) recognizes changed tests directly. For eligible source files it follows imports with [`development/scripts/coverage-changed-discovery.ts`](../../development/scripts/coverage-changed-discovery.ts). Each changed source needs an importing test before the planner can narrow the run. Unknown paths, deletions and uncertain scans select all suites.
- A narrow plan uses one root shard per 250 tests, capped at eight, and one admin shard per 300, capped at two. Non-desktop source changes select browser journeys. A full plan selects eight root shards, two admin shards, desktop and journeys. See [`development/scripts/affected-tests.ts`](../../development/scripts/affected-tests.ts).
- Empty shard lists skip their jobs. Selected root files go to Node and admin files go to Vitest. [`.github/workflows/test-branch.yml`](../../.github/workflows/test-branch.yml) also tests the planner in [`development/scripts/__tests__/affected-tests.unit.test.ts`](../../development/scripts/__tests__/affected-tests.unit.test.ts). The docs exclusion in [`development/scripts/affected-tests.ts`](../../development/scripts/affected-tests.ts) covers the root README and specific development paths. Files under `docs/architecture/` still trigger a full plan when compared.

## Scheduled suites and coverage

Despite its name, [`.github/workflows/nightly.yml`](../../.github/workflows/nightly.yml) runs Wednesdays and Saturdays at 04:43 UTC and on manual dispatch. Several steps continue after errors. The final gate checks the outcomes of root `test:ci`, admin tests and the admin build. Inspect that summary as well as individual steps.

[`.github/workflows/coverage-report.yml`](../../.github/workflows/coverage-report.yml) runs on demand. It collects 32 root shards, eight admin shards and four desktop shards with separate Node and TSX results. The report job runs even after failures. [`development/scripts/coverage-report.ts`](../../development/scripts/coverage-report.ts) reads LCOV and status files, counts missing shards and writes a full report and a summary of the worst 40 files. The workflow uploads both as the `coverage-report` artifact. Partial results are lower bounds.

## Pre-push gates and new tests

[`development/scripts/prepare-desktop-hooks.mjs`](../../development/scripts/prepare-desktop-hooks.mjs) configures the per-clone hook. [`apps/desktop/scripts/hooks/pre-push`](../../apps/desktop/scripts/hooks/pre-push) checks pushed refs for changes under desktop or to the root ESLint and Oxlint configs. For a new branch it checks commits absent from remote-tracking refs. A gated commit must match the checked-out HEAD.

[`apps/desktop/quality-gates.json`](../../apps/desktop/quality-gates.json) keeps tree, single-Jini, lint, type and JavaScript backslide checks local. The hook's `--pre-push` mode skips tests, coverage and complexity. [`.github/workflows/desktop.yml`](../../.github/workflows/desktop.yml) runs the full manifest on its schedule or manual dispatch.

To add a root test, match a quoted glob in [`package.json`](../../package.json). For new test locations, check both the runner and the planner's suite classification in [`development/scripts/affected-tests.ts`](../../development/scripts/affected-tests.ts). Add a selection case in [`development/scripts/__tests__/affected-tests.unit.test.ts`](../../development/scripts/__tests__/affected-tests.unit.test.ts) before relying on a narrow run.

## Test baseline for a module

Use the module spec to identify its public operations, invariants and failure modes. Update the spec alongside any behavior change and cover the change at the lowest layer that can reproduce it.

- Use unit tests for rules, validation and error mapping. Inject dependencies at ports so the tests can cover failure paths without starting services.
- Use integration tests for persistence, transactions and composition. Give every adapter for a shared port the same contract cases, including missing records, invalid input and any ordering or retry promises made by the port. Keep adapter-specific behavior in the adapter's own suite.
- Use a small set of journeys for behavior that depends on actual boundaries, such as a browser session, a desktop bridge or a background worker. Keep regressions for authorization, isolation and data loss at the boundary where the failure was observable.
- Use performance smoke checks for high-risk paths. Fix the fixture size and workload, measure an explicit operation, and record the runner and threshold beside the check. Prefer operation counts for a stable CI gate when elapsed time varies substantially across runners.

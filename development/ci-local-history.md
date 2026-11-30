# Historical local-gate notes (superseded 2026-11-30)

These verbatim notes preserve the original incident rationale. Counts, paths,
workflow enablement, Jini setup, and parity claims below are historical and must
not be used as current instructions. See `host-ci-hygiene-round3-contract.md` and
the current script header for the checked-in command contract.

```bash
#!/usr/bin/env bash
# ==============================================================================
# ci-local.sh -- local mirror of .github/workflows/ci.yml, for when Actions can't run
# ==============================================================================
# 2026-11-30: Node preflight and the moved-specifier gate are enforced below. Workflow
# enablement, historical failure counts and parity statements in the dated notes have
# not been reverified by this code-only dispatch; full gate reconciliation is still pending.
#
# ## Why this exists (2026-08-19), and what changed (2026-09-12)
#
# ORIGINALLY: GitHub Actions was billing-blocked on this account -- every job died in ~3s with
# "recent account payments have failed or your spending limit needs to be increased," zero steps
# executed. The owner's call was to stop depending on Actions and run CI locally instead. This
# script is that local runner.
#
# THAT REASON NO LONGER HOLDS, and this comment asserted it for weeks after it stopped being true.
# Measured 2026-09-12 with `gh workflow list --all`:
#
#   CI                        disabled_manually
#   Deploy to Fly.io          active
#   Jini Published Typecheck  active
#   Publish Image to GHCR     active
#
# The account bills fine; three workflows ran successfully on 2026-09-10 and 2026-09-11. `ci.yml`
# specifically is switched off in the GitHub UI, and `gh run list --workflow=ci.yml` returns
# nothing at all. Re-enabling it is one `gh workflow enable CI`, NOT a billing problem.
#
# It is deliberately still off, though, and this script is still the thing that runs. As of
# 2026-09-12 `ci.yml` would arrive red on at least four blocking gates -- check:boundaries (19
# errors), check:architecture (3 regressed metrics), check:src-complexity-drift (4 new violations),
# check:coverage-integrity (28 contaminated files) -- so turning it on without first baselining
# those means a wall of red that people learn to ignore. (Those four were measured on a working
# tree carrying uncommitted work, so re-measure from a clean checkout before acting on the counts.)
#
# A wrong comment explaining why a gate is off is exactly how a gate stays off: anyone auditing
# this reads a confident, stale reason and stops looking. If the state changes again, change this.
#
# ## What it runs, and in what order
#
# Default (no flags): 12 BLOCKING gates, each one run even if an earlier one failed --
# see `run_gate` below. That mirrors the "report every gate in one run" behavior
# ci.yml's own Gate summary step got in commit a4331961, for the same reason: GitHub
# (and a plain `&&` chain) halts at the first failure, so a run reports exactly one
# problem even when several exist.
#
#   check:moved-specifiers -> typecheck (root) -> check:boundaries -> check:architecture -> check:inventory ->
#   check:src-complexity-drift -> check:seed-content-drift -> check:admin-screens-drift ->
#   check:test-safety -> complexity (eslint) -> typecheck (admin) -> admin:build
#
# The first 8 mirror the `build-and-test` job in ci.yml, same order. `check:seed-content-
# drift` (added 2026-08-21, see that script's own header for why -- src/server/seed.ts
# and src/templates/starter/seed-content.json drifted twice in one day with no generator
# between them) does NOT yet exist in ci.yml -- ci.yml was not touched, only this local
# runner. If ci.yml is ever restored to service, add it there too or this comment goes
# stale in the other direction.
#
# `check:admin-screens-drift` (added 2026-09-15) is in the same position: not in ci.yml. It runs
# apps/admin's `admin-screens-manifest.unit.test.ts`, which fails when the checked-in
# `apps/website/src/features/site-inspection/admin-screens.generated.ts` (the admin screen list
# `site_describe_capabilities` reports) has drifted from `ADMIN_PANELS`. Nothing else ran that
# test: it lives in the admin vitest suite, and no website test can see the admin panels.
#
# `--with-tests` additionally runs `npm run test:ci` (the full repo-wide suite) --
# SEE THE MEMORY WARNING BELOW before using this flag.
#
# `--route-coverage` additionally runs the `route-coverage` job's 5 gates, scoped to
# `src/server/**` (test:cov:server, test:cov:server:tiered, then the 3 real gates:
# check:route-coverage-floor, check:route-coverage-diff, check:route-test-baseline).
# check:route-coverage-diff needs a diff base to compare against -- it reads
# $ROUTE_COVERAGE_DIFF_BASE if set, else falls back to `origin/main` locally (there is
# no GITHUB_BASE_REF / GITHUB_EVENT_BEFORE outside Actions). See that script's own
# header for the full fallback chain.
#
# Non-blocking steps from ci.yml (the `test` step in build-and-test, `npm run lint`
# [Biome]) are deliberately NOT included here -- they're `continue-on-error: true` in
# the workflow and don't gate the job, so a local runner that's meant to answer "would
# this branch pass CI" doesn't need them either. `--with-tests` covers the same ground
# as that non-blocking `test` step, just opt-in and reported as a real gate here.
#
# ## Deliberately differs from ci.yml -- do not try to make this identical
#
# - **No Jini clone/build.** ci.yml clones AINSEP/Jini fresh and runs `pnpm -r run
#   build` because a GitHub runner starts with nothing on disk. Locally, the Jini
#   sibling at ../Jini is already checked out and already built -- rebuilding it here
#   would be slow and is not this script's job.
# - **No Postgres service container.** ci.yml spins up a throwaway `postgres:14`
#   Docker container. Locally, a real Postgres is expected to already be running (see
#   `reference_tovu_local_postgres`: `pg_ctl -D /usr/local/var/postgresql@14 start`,
#   socket at /tmp, role `la`, matching src/db/migration/pg-fixture.ts's own fallback
#   defaults). `--with-tests` checks for it with `pg_isready` and fails with an
#   actionable message instead of letting Postgres-dependent tests fail confusingly.
#   (`--route-coverage`'s tests are scoped to src/server/**, which ci.yml's own header
#   notes needs no psql/pg-fixture/PGHOST, so no Postgres check runs for that flag.)
#
# ## MEMORY WARNING -- read before using --with-tests
#
# The full local test suite is a memory bomb. `npm run test:cov:server` measured on
# this machine 2026-08-19: fanned out to one worker per CPU (13 workers) and hit
# 5.4 GB RAM, had to be killed, and orphaned 9 child processes that survived killing
# the parent. `TEST_CONCURRENCY=2` fixed it -- measured 0.42 GB the same night. Both
# `--with-tests` and `--route-coverage` below therefore default TEST_CONCURRENCY to 2
# unless the caller already set it. The npm scripts only apply the flag when the env
# var is set (`${TEST_CONCURRENCY:+--test-concurrency=$TEST_CONCURRENCY}`), so setting
# it here is load-bearing -- an unset TEST_CONCURRENCY silently reverts to full
# per-CPU fan-out.
#
# ## Dated baseline (2026-08-19, NOT a permanent fact -- re-check before citing)
#
# All 8 blocking gates PASS on general-work as of tonight. `npm run test:ci` (full
# repo-wide suite) had 75 failures across 23 files -- five other agents were actively
# fixing those at the time this script was written, so treat that count as stale; use
# `npm run check:test-baseline` / `check:route-test-baseline` to see what's genuinely
# new vs already-known debt.
#
# ## Usage
#   development/scripts/ci-local.sh                    # 12 fast gates only (default)
#   development/scripts/ci-local.sh --with-tests        # + full suite (npm run test:ci)
#   development/scripts/ci-local.sh --route-coverage    # + route-coverage job's 5 gates
#   development/scripts/ci-local.sh --with-tests --route-coverage   # everything
#
# Also wired as npm scripts: `npm run ci:local`, `ci:local:tests`, `ci:local:route-coverage`.
#
# No `set -e`: a failed gate must not stop the rest from running (that's the entire
# point -- see "report every gate in one run" above). `set -uo pipefail` still catches
# unset-variable typos and broken pipes without aborting on a gate's own non-zero exit.
```

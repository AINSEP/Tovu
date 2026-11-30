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
set -uo pipefail

cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)" || exit 1

WITH_TESTS=0
ROUTE_COVERAGE=0
for arg in "$@"; do
  case "$arg" in
    --with-tests) WITH_TESTS=1 ;;
    --route-coverage) ROUTE_COVERAGE=1 ;;
    -h|--help)
      cat <<'EOF'
Usage:
  development/scripts/ci-local.sh                    # 12 fast gates only (default)
  development/scripts/ci-local.sh --with-tests        # + full suite (npm run test:ci)
  development/scripts/ci-local.sh --route-coverage    # + route-coverage job's 5 gates
  development/scripts/ci-local.sh --with-tests --route-coverage   # everything

See this file's own header comment for what each mode runs, how it differs from
.github/workflows/ci.yml, and the TEST_CONCURRENCY memory warning for --with-tests.
EOF
      exit 0
      ;;
    *)
      echo "Unknown argument: $arg (expected --with-tests and/or --route-coverage)" >&2
      exit 1
      ;;
  esac
done

# Refuse evidence from a different runtime before any gate; --help still works without Node.
bash development/scripts/check-node-version.sh || exit $?

RESULTS=()
run_gate() {
  local label="$1"; shift
  echo ""
  echo "=================================================================="
  echo ">>> GATE: $label"
  echo "=================================================================="
  if "$@"; then
    RESULTS+=("PASS  $label")
  else
    RESULTS+=("FAIL  $label")
  fi
}

# Fails the calling flag's block with a clear message instead of letting Postgres-
# dependent tests fail confusingly (see "Deliberately differs from ci.yml" above).
postgres_available() {
  command -v pg_isready >/dev/null 2>&1 && pg_isready -h "${PGHOST:-/tmp}" ${PGPORT:+-p "$PGPORT"} >/dev/null 2>&1
}

# --- local blocking gates -----------------------------------------------------
# NOT a faithful mirror of ci.yml, despite what this comment used to claim ("the 8 blocking gates,
# same order as ci.yml" -- it lists 9). ci.yml additionally has check:coverage-integrity,
# check:seal-aad and check:default-credential as blocking steps, and none of them runs here. With
# ci.yml disabled, that means NOTHING runs those three. Verified 2026-09-12: check:coverage-integrity
# exits 1 today (28 CONTAMINATED files).
run_gate "check:moved-specifiers"      npm run check:moved-specifiers
run_gate "typecheck (root)"            npm run typecheck
run_gate "check:boundaries"            npm run check:boundaries
run_gate "check:architecture"          npm run check:architecture
run_gate "check:inventory"             npm run check:inventory
run_gate "check:src-complexity-drift"  npm run check:src-complexity-drift
run_gate "check:seed-content-drift"    npm run check:seed-content-drift
run_gate "check:admin-screens-drift"   npm run check:admin-screens-drift
run_gate "check:test-safety"           npm run check:test-safety
run_gate "complexity (eslint)"         npm run complexity
run_gate "typecheck (admin)"           npm --prefix apps/admin run typecheck
run_gate "admin:build"                 npm run admin:build

# --- optional: full test suite (memory-heavy -- see header) ---------------------
if [[ "$WITH_TESTS" -eq 1 ]]; then
  if ! postgres_available; then
    echo ""
    echo "=================================================================="
    echo ">>> GATE: test:ci (full suite)"
    echo "=================================================================="
    echo "FAIL: no local Postgres server detected (pg_isready against PGHOST=${PGHOST:-/tmp}${PGPORT:+:$PGPORT} failed)." >&2
    echo "src/db/__tests__/migration-manifest-postgres.test.ts is fail-closed against a real Postgres" >&2
    echo "server -- it does not skip when one is absent, it fails, and every downstream failure in" >&2
    echo "this run would be confusing noise rather than this one clear cause." >&2
    echo "Start one, e.g.: pg_ctl -D /usr/local/var/postgresql@14 start" >&2
    echo "Then re-run with --with-tests. Falls back to PGHOST=/tmp, PGUSER=la, no PGPORT -- same" >&2
    echo "defaults src/db/migration/pg-fixture.ts itself uses for local development." >&2
    RESULTS+=("FAIL  test:ci (full suite) -- no local Postgres detected")
  else
    export TEST_CONCURRENCY="${TEST_CONCURRENCY:-2}"
    echo ""
    echo "NOTE: TEST_CONCURRENCY=$TEST_CONCURRENCY. Full per-CPU fan-out hit 5.4 GB / 13 workers and" \
         "had to be killed on 2026-08-19 -- see this script's header before raising this."
    run_gate "test:ci (full suite)" npm run test:ci
  fi
fi

# --- optional: route-coverage job's 5 gates (src/server/** scoped) --------------
if [[ "$ROUTE_COVERAGE" -eq 1 ]]; then
  export TEST_CONCURRENCY="${TEST_CONCURRENCY:-2}"
  run_gate "test:cov:server"            npm run test:cov:server
  run_gate "test:cov:server:tiered"     npm run test:cov:server:tiered
  run_gate "check:route-coverage-floor" npm run check:route-coverage-floor
  run_gate "check:route-coverage-diff"  npm run check:route-coverage-diff
  run_gate "check:route-test-baseline"  npm run check:route-test-baseline
fi

echo ""
echo "=================================================================="
echo "GATE SUMMARY"
echo "=================================================================="
FAILED=0
for r in "${RESULTS[@]}"; do
  echo "  $r"
  [[ "$r" == FAIL* ]] && FAILED=1
done
exit $FAILED

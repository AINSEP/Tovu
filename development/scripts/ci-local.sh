#!/usr/bin/env bash
# Repository gate runner; command contract: development/host-ci-hygiene-round3-contract.md.
# Mirrors the current build-and-test blocking checks in .github/workflows/ci.yml,
# plus moved-specifier/admin-screen guards and admin build. Does not install dependencies.
# Root/admin dependencies must already be installed. SDK build is a prerequisite.
# No sibling Jini build is needed: manifests consume published registry packages.
# Hosted workflow enablement and real gate results require separate cloud evidence.
#
# Review base: CI_LOCAL_BASE_REF (default origin/main); fetch it before running.
# Build-and-test diff checks use this selection. Persisted names use its merge-base with HEAD
# and explicitly report the CI bootstrap case when the base has no registry.
#
# No set -e: report every gate after a check failure, then fail the summary. Setup
# prerequisite failures stop immediately so later gates cannot report invalid evidence.
# Bounded test concurrency avoids the historical per-CPU memory blow-up; caller can override.
# --with-tests additionally requires caller-provided Postgres via PGHOST/PGPORT.
# --route-coverage keeps the legacy opt-in checks and their own base selection
# (no corresponding job in current ci.yml).
# Historical incident/why notes are preserved verbatim in development/ci-local-history.md.
#
# Usage: ci-local.sh [--with-tests] [--route-coverage]
# Help is available without Node or a fetched review base.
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
  development/scripts/ci-local.sh                    # current blocking checks + local guards
  development/scripts/ci-local.sh --with-tests        # + full suite (npm run test:ci)
  development/scripts/ci-local.sh --route-coverage    # + 5 legacy route checks
  development/scripts/ci-local.sh --with-tests --route-coverage   # everything

See this file's own header comment for what each mode runs, how it differs from
.github/workflows/ci.yml, and the TEST_CONCURRENCY memory warning for --with-tests.
Set CI_LOCAL_BASE_REF to a fetched review base (default origin/main).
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

# One fetched review target prevents local diff checks silently comparing different histories.
CI_LOCAL_BASE_REF="${CI_LOCAL_BASE_REF:-origin/main}"
if REVIEW_MERGE_BASE=$(git merge-base "$CI_LOCAL_BASE_REF" HEAD 2>/dev/null); then
  export COMPLEXITY_BASE_REF="$CI_LOCAL_BASE_REF"
  export SIZE_BASE_REF="$CI_LOCAL_BASE_REF"
  export WHY_COMMENTS_BASE_REF="$CI_LOCAL_BASE_REF"
else
  echo "Local CI could not resolve its review base. Fetch origin/main or select a fetched ref with CI_LOCAL_BASE_REF, then retry." >&2
  exit 1
fi
export TEST_CONCURRENCY="${TEST_CONCURRENCY:-2}"

# Like workflow setup steps, failed prerequisites stop rather than making later results meaningless.
if npm run build --workspace=packages/sdk; then
  :
else
  prerequisite_status=$?
  echo "Local CI SDK prerequisite failed. Check the workspace build output and installed root dependencies, then retry." >&2
  exit "$prerequisite_status"
fi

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
# dependent tests fail confusingly (original rationale is in ci-local-history.md).
postgres_available() {
  command -v pg_isready >/dev/null 2>&1 && pg_isready -h "${PGHOST:-/tmp}" ${PGPORT:+-p "$PGPORT"} >/dev/null 2>&1
}

check_persisted_names() {
  local registry
  if ! registry=$(git ls-tree --name-only "$REVIEW_MERGE_BASE" -- development/scripts/persisted-names.json); then
    echo "Local CI could not inspect the reviewed persisted-name registry. Check the fetched review history and retry." >&2
    return 1
  fi
  if [[ -z "$registry" ]]; then
    echo "Reviewed merge-base has no persisted-name registry; this change is the bootstrap baseline."
    return 0
  fi
  SEMGREP_BASE="$REVIEW_MERGE_BASE" node --import tsx --test --test-concurrency="$TEST_CONCURRENCY" development/scripts/__tests__/persisted-names.test.ts
}

check_admin_copy() {
  (cd apps/admin && npx --no-install vitest run --maxWorkers=2 src/lib/__tests__/admin-literal-copy.unit.test.ts src/lib/__tests__/untranslated-copy.unit.test.ts)
}

# --- workflow blocking checks plus retained local guards ----------------------
run_gate "check:moved-specifiers"      npm run check:moved-specifiers
run_gate "persisted-name comparison"   check_persisted_names
run_gate "typecheck (root)"            npm run typecheck
run_gate "typecheck (tests)"           npm run typecheck:tests
run_gate "shipped theme/reference/reset drift" node --import tsx --test --test-concurrency="$TEST_CONCURRENCY" \
  apps/website/src/features/theme/__tests__/shipped-site-theme-drift.canary.test.ts \
  apps/website/src/features/theme/__tests__/shipped-theme-original-drift.canary.test.ts
run_gate "check:boundaries"            npm run check:boundaries
run_gate "check:architecture"          npm run check:architecture
run_gate "check:inventory"             npm run check:inventory
run_gate "check:complexity"            npm run check:complexity
run_gate "check:size"                  npm run check:size
run_gate "check:hooks"                 npm run check:hooks
run_gate "check:env"                   npm run check:env
run_gate "check:why-comments"          npm run check:why-comments -- --merge-base
run_gate "check:error-rule-copies"     npm run check:error-rule-copies
run_gate "check:errors (WARN mode)"    npm run check:errors
run_gate "check:seed-content-drift"    npm run check:seed-content-drift
run_gate "check:admin-screens-drift"   npm run check:admin-screens-drift
run_gate "check:coverage-integrity"    npm run check:coverage-integrity
run_gate "check:seal-aad"              npm run check:seal-aad
run_gate "check:default-credential"    npm run check:default-credential
run_gate "check:test-safety"           npm run check:test-safety -- "$CI_LOCAL_BASE_REF"
# The workflow disables only size/complexity rules here; separate ratchets enforce their debt.
run_gate "complexity (ESLint import boundaries)" npm run complexity -- \
  --rule 'complexity: off' --rule 'sonarjs/cognitive-complexity: off' \
  --rule 'max-lines: off' --rule 'max-lines-per-function: off'
run_gate "admin untranslated copy and dictionary parity" check_admin_copy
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

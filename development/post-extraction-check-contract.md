# T55 round 2: enforce the existing completed-move inventory

The moved-specifier scanner already lists three deleted shells and tests the old
import spellings. The root test suite runs that test, but the default local gates
and release commands do not enforce it. A scanner violation must prevent release
work, even when nobody opts into the full test suite.

Keep the existing inventory unchanged: these are the three moves already recorded
as complete, not permission to declare other extractions finished. Add a named npm
check, run it as a blocking local gate, and run it before root, admin, site-chat
and desktop primary build/release-input commands. Existing npm prebuild lifecycle
prerequisites still run before their build script. This is repository-specific wiring of an existing
guard; it introduces no generic scanner or platform module.

Acceptance:

- The real CLI exits 1 on an old import or a revived shell and exits 0 on clean
  source, including a checkout whose path contains spaces, a symlinked entrypoint
  and an unrelated cwd.
- Local gates keep reporting later results after a scanner failure and exit 1.
- Primary release command chains start with the scanner and stop before their
  remaining commands on failure.
- Existing local development build alternatives remain available as before.

Use real temporary filesystem fixtures and the existing node:test runner. Do not
modify guard inventory, thresholds, baselines or workflows. Larger inventory
reconciliation and clean published-peer closure remain follow-ups.

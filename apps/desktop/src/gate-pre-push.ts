/**
 * @file The manifest's per-gate `localPrePush` field: which gates the pre-push hook runs on this
 * machine and which it leaves to CI. Pure functions only, so the rule is testable without spawning
 * anything; `scripts/check-gates.ts` is the part that applies it.
 *
 * Why it exists (2026-12-10): the hook ran every gate, and `tests` + `coverage` alone pushed the
 * Mac's load to about 236. Owner rule: tests and coverage run in CI, never locally before a push.
 * The list of gates stays ONE list — `quality-gates.json` — and a gate opts out of the local run with
 * `"localPrePush": false`. CI runs `npm run gates` with no flag, so it still runs all of them.
 *
 * This lives here rather than in `@jini-ai/devops/checks/quality-gates` (where the other manifest
 * fields are validated) because that module is a published package, versioned with Jini, and this
 * field is desktop's own policy.
 */

/** The slice of a manifest entry this rule reads. `localPrePush` is `unknown` until checked. */
export interface PrePushGate {
  id?: string;
  enabled?: boolean;
  localPrePush?: unknown;
}

/**
 * True when a `--pre-push` run leaves this gate to CI: it is enabled and says `localPrePush: false`.
 * A DISABLED gate is not "skipped" — its dated disablement is what must stay visible instead.
 * @complexity O(1).
 */
export function isSkippedInPrePush({ gate }: { gate: PrePushGate }, _options = {}): boolean {
  return gate.enabled !== false && gate.localPrePush === false;
}

/**
 * Every gate whose `localPrePush` is present but not a boolean. A string like `"false"` would
 * otherwise read as "not false" and quietly run the gate the author meant to skip (or the reverse),
 * so it is a manifest problem rather than a coercion.
 * @returns human-readable problems, one per offending gate.
 * @complexity O(n) in gates.
 */
export function localPrePushProblems({ gates }: { gates: readonly PrePushGate[] }, _options = {}): string[] {
  return gates
    .filter((gate) => gate.localPrePush !== undefined && typeof gate.localPrePush !== "boolean")
    .map((gate) => `gate "${gate.id ?? "(no id)"}" has "localPrePush": ${JSON.stringify(gate.localPrePush)}; it must be true or false.`);
}

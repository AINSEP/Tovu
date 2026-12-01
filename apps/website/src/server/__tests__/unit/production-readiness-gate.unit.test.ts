import assert from "node:assert/strict";
import test from "node:test";

import { runProductionReadinessGate } from "../../runtime/boot/production-readiness-gate.js";
import type { CapabilityInventoryEntry } from "../../runtime/configuration/capability-inventory.js";

/**
 * @file SPEC-022 C-003/C-004 — the boot-time containment gate (REQ-03/04/05/06/07/08,
 * INV-01, INV-03, EC-03, AC-05/06/07/08/09/10/12/13/14/15).
 *
 * behavior.spec.md §2.1: every failing check must be aggregated, never short-circuited on
 * the first failure — most tests below assert on `.failures` as an array, not a single value.
 */

function entry(overrides: Partial<CapabilityInventoryEntry> = {}): CapabilityInventoryEntry {
  return {
    name: "test-capability",
    ownerModule: "test",
    classification: "production",
    sourceOfTruth: "sqlite",
    readinessDependencies: [],
    startupCriticality: "critical",
    securityDependencies: [],
    restartTestOwner: "test-owner",
    hasDurableAdapter: true,
    ...overrides,
  };
}

test("AC-07: all production capabilities durable, no unsafe defaults -> boot succeeds", async () => {
  const result = await runProductionReadinessGate({
    mode: "production",
    inventory: [entry({ name: "a" }), entry({ name: "b" })],
    envSnapshot: { hasDevSecretPlaceholder: false, hasDefaultOwnerPassword: false, hasMissingSiteKey: false },
  });
  assert.equal(result.ok, true);
});

test("AC-05/INV-01: a production capability missing its durable adapter refuses boot, names it", async () => {
  const result = await runProductionReadinessGate({
    mode: "production",
    inventory: [entry({ name: "undurable-capability", hasDurableAdapter: false })],
    envSnapshot: { hasDevSecretPlaceholder: false, hasDefaultOwnerPassword: false, hasMissingSiteKey: false },
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    const match = result.failures.find((f) => f.code === "PRODUCTION_CAPABILITY_NOT_DURABLE");
    assert.ok(match, "expected a PRODUCTION_CAPABILITY_NOT_DURABLE failure");
    assert.equal(match!.details.capabilityName, "undurable-capability");
  }
});

test("AC-06: a dev-only secret placeholder refuses boot before any route would register", async () => {
  const result = await runProductionReadinessGate({
    mode: "production",
    inventory: [entry()],
    envSnapshot: { hasDevSecretPlaceholder: true, hasDefaultOwnerPassword: false, hasMissingSiteKey: false },
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.failures.some((f) => f.code === "PRODUCTION_BOOT_UNSAFE_DEFAULT" && f.details.checkName === "dev-secret-placeholder"));
  }
});

test("behavior.spec.md §2.1: multiple simultaneous failures are all aggregated, not just the first", async () => {
  const result = await runProductionReadinessGate({
    mode: "production",
    inventory: [entry({ name: "undurable-1", hasDurableAdapter: false }), entry({ name: "undurable-2", hasDurableAdapter: false })],
    envSnapshot: { hasDevSecretPlaceholder: true, hasDefaultOwnerPassword: true, hasMissingSiteKey: false },
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    // 2 undurable capabilities + 2 unsafe defaults = 4 distinct failures, not 1.
    assert.ok(result.failures.length >= 4, `expected >=4 aggregated failures, got ${result.failures.length}`);
    assert.deepEqual(result.failures.map((failure) => ({ code: failure.code, details: failure.details })), [
      { code: "PRODUCTION_BOOT_UNSAFE_DEFAULT", details: { checkName: "dev-secret-placeholder" } },
      { code: "PRODUCTION_BOOT_UNSAFE_DEFAULT", details: { checkName: "default-owner-password" } },
      { code: "PRODUCTION_CAPABILITY_NOT_DURABLE", details: { capabilityName: "undurable-1", missingRequirement: "durable-adapter" } },
      { code: "PRODUCTION_CAPABILITY_NOT_DURABLE", details: { capabilityName: "undurable-2", missingRequirement: "durable-adapter" } },
    ]);
  }
});

test("EC-03/INV-03: a durability check that throws is treated as a failure, never as a passed check", async () => {
  const throwingEntry = entry({
    name: "throws-on-check",
    hasDurableAdapter: (() => {
      throw new Error("simulated capabilities() crash");
    }) as unknown as boolean,
  });
  const result = await runProductionReadinessGate({
    mode: "production",
    inventory: [throwingEntry],
    envSnapshot: { hasDevSecretPlaceholder: false, hasDefaultOwnerPassword: false, hasMissingSiteKey: false },
  });
  assert.equal(result.ok, false, "a throwing check must never be interpreted as a passed check");
});

test("§2.1 step 1 / local mode: the gate is entirely inert outside production, even with undurable capabilities", async () => {
  const result = await runProductionReadinessGate({
    mode: "local",
    inventory: [entry({ name: "undurable", hasDurableAdapter: false })],
    envSnapshot: { hasDevSecretPlaceholder: true, hasDefaultOwnerPassword: true, hasMissingSiteKey: true },
  });
  assert.equal(result.ok, true, "local mode must never refuse boot regardless of unsafe defaults or undurable capabilities");
});

test("§4.2: production + default owner password refuses boot, names the check", async () => {
  const result = await runProductionReadinessGate({
    mode: "production",
    inventory: [entry()],
    envSnapshot: {
      hasDevSecretPlaceholder: false,
      hasDefaultOwnerPassword: true,
      hasMissingSiteKey: false,
    },
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.failures.some((f) => f.code === "PRODUCTION_BOOT_UNSAFE_DEFAULT" && f.details.checkName === "default-owner-password"));
  }
});

test("§4.2: production + a custom owner password boots normally", async () => {
  const result = await runProductionReadinessGate({
    mode: "production",
    inventory: [entry()],
    envSnapshot: {
      hasDevSecretPlaceholder: false,
      hasDefaultOwnerPassword: false,
      hasMissingSiteKey: false,
    },
  });
  assert.equal(result.ok, true);
});

test("§4.2 / §2.1 step 1: a default owner password is inert outside production mode", async () => {
  const result = await runProductionReadinessGate({
    mode: "local",
    inventory: [entry()],
    envSnapshot: {
      hasDevSecretPlaceholder: false,
      hasDefaultOwnerPassword: true,
      hasMissingSiteKey: false,
    },
  });
  assert.equal(result.ok, true, "local mode must never refuse boot due to the default owner password");
});

/**
 * 2026-09-09 site-key fix (RED-first regression): before this check existed, a
 * production boot with `TOVU_SITE_KEY` unset returned `{ ok: true }` here — the real
 * bug this suite now pins closed. `EnvOrFileKeyring`'s generated-file fallback resolves against the
 * container's own ephemeral rootfs, not the persistent volume, so an unset var used to boot fine and
 * silently mint a fresh, throwaway site key on every redeploy.
 */
test("2026-09-09 fix: a missing TOVU_SITE_KEY refuses production boot, names the check", async () => {
  const result = await runProductionReadinessGate({
    mode: "production",
    inventory: [entry()],
    envSnapshot: {
      hasDevSecretPlaceholder: false,
      hasDefaultOwnerPassword: false,
      hasMissingSiteKey: true,
    },
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.failures.some((f) => f.code === "PRODUCTION_BOOT_UNSAFE_DEFAULT" && f.details.checkName === "missing-site-key"));
  }
});

test("2026-09-09 fix: a set TOVU_SITE_KEY boots normally alongside every other safe default", async () => {
  const result = await runProductionReadinessGate({
    mode: "production",
    inventory: [entry()],
    envSnapshot: {
      hasDevSecretPlaceholder: false,
      hasDefaultOwnerPassword: false,
      hasMissingSiteKey: false,
    },
  });
  assert.equal(result.ok, true);
});

test("2026-09-09 fix: a missing TOVU_SITE_KEY is inert outside production mode — a local developer with no env var set must still boot", async () => {
  const result = await runProductionReadinessGate({
    mode: "local",
    inventory: [entry()],
    envSnapshot: {
      hasDevSecretPlaceholder: false,
      hasDefaultOwnerPassword: false,
      hasMissingSiteKey: true,
    },
  });
  assert.equal(result.ok, true, "local mode must never refuse boot due to a missing integrations site key");
});

test("2026-09-09 fix: aggregates alongside other unsafe defaults and undurable capabilities, not just reported alone", async () => {
  const result = await runProductionReadinessGate({
    mode: "production",
    inventory: [entry({ name: "undurable", hasDurableAdapter: false })],
    envSnapshot: {
      hasDevSecretPlaceholder: true,
      hasDefaultOwnerPassword: false,
      hasMissingSiteKey: true,
    },
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    // undurable capability + dev-secret-placeholder + missing-site-key = 3 distinct
    // failures, none short-circuited by the others (behavior.spec.md §2.1).
    assert.equal(result.failures.length, 3);
    assert.ok(result.failures.some((f) => f.code === "PRODUCTION_CAPABILITY_NOT_DURABLE"));
    assert.ok(result.failures.some((f) => f.details.checkName === "dev-secret-placeholder"));
    assert.ok(result.failures.some((f) => f.details.checkName === "missing-site-key"));
  }
});

test("a non-production capability without a durable adapter is not a durability refusal", async () => {
  const result = await runProductionReadinessGate({
    mode: "production",
    inventory: [entry({ name: "local-only-capability", classification: "local-only", hasDurableAdapter: false })],
    envSnapshot: { hasDevSecretPlaceholder: false, hasDefaultOwnerPassword: false, hasMissingSiteKey: false },
  });
  assert.deepEqual(result, { ok: true });
});

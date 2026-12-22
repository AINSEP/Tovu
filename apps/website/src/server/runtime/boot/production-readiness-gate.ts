/**
 * @file SPEC-022 C-003/C-004 — the boot-time containment gate (REQ-03/04/05/06/07/08,
 * INV-01, INV-03, EC-03).
 *
 * behavior.spec.md §2.1: every failing check is aggregated, never short-circuited on the first
 * failure, so an operator fixes everything in one pass. §2.1 step 1: entirely inert outside
 * `production` mode.
 */

import type { CapabilityInventoryEntry } from "../configuration/capability-inventory.js";
import type { RuntimeMode } from "@jini-ai/core/contracts/site/core-runtime-mode";

interface EnvSnapshot {
  hasDevSecretPlaceholder: boolean;
  /** SPEC-022 §4.2: true when the seeded owner account still has the publicly-documented default password.
   * The boot adapter omits it: only the stored hash can answer (`default-owner-password-warning.ts`). */
  hasDefaultOwnerPassword?: boolean;
  /**
   * True when NEITHER `TOVU_SITE_KEY` NOR a valid, already-generated key file
   * resolves to usable site-key material (`features/webhooks/keyring.env.ts`'s
   * `inspectSiteKeyMaterial()`).
   *
   * Before the 2026-09-09 durability fix, `EnvOrFileKeyring`'s generated-file fallback resolved
   * under `homedir()` — inside the shipped container (`Dockerfile`'s `USER node`) that resolved to
   * the image rootfs, not the mounted data volume, so the file (and the site key it held) did not
   * survive a redeploy, and this check covered only the env var for exactly that reason. The key
   * file now defaults to `<cwd>/sites/.tovu/site-key.hex` in production — ON the
   * mounted volume — so a valid file there is durable and this check now accepts it too. Left
   * unchecked (missing both), a production boot succeeds silently and (depending on which keyring
   * instance hits it first) either mints an ephemeral site key or throws mid-request — this check
   * turns that into a loud boot-time refusal instead.
   */
  hasMissingSiteKey: boolean;
}

type BootRefusalCode =
  | "PRODUCTION_BOOT_UNSAFE_DEFAULT"
  | "PRODUCTION_CAPABILITY_NOT_DURABLE";

export interface BootRefusalFailure {
  code: BootRefusalCode;
  message: string;
  occurredAt: string;
  correlationId: string | null;
  details: Record<string, unknown>;
}

export interface RunProductionReadinessGateOptions {
  mode: RuntimeMode;
  inventory: readonly CapabilityInventoryEntry[];
  envSnapshot: EnvSnapshot;
}

type ProductionReadinessGateResult = { ok: true } | { ok: false; failures: BootRefusalFailure[] };

function nowIso(): string {
  return new Date().toISOString();
}

function unsafeDefaultFailure({ checkName }: { checkName: string }, _optional = {}): BootRefusalFailure {
  return {
    code: "PRODUCTION_BOOT_UNSAFE_DEFAULT",
    message: `Refusing to boot in production mode: ${checkName} detected.`,
    occurredAt: nowIso(),
    correlationId: null,
    details: { checkName },
  };
}

/**
 * EC-03/INV-03: `hasDurableAdapter` must resolve as a checked value, never trusted blindly — a
 * throwing check (or a non-boolean shape reaching here despite the type) is always a failure,
 * never interpreted as a passed check.
 */
function resolveDurability(entry: CapabilityInventoryEntry): boolean {
  try {
    const raw = entry.hasDurableAdapter as unknown;
    if (typeof raw === "function") {
      return (raw as () => boolean)() === true;
    }
    return raw === true;
  } catch {
    return false;
  }
}

// §2.1 step 2: dev-only unsafe defaults.
function collectUnsafeDefaultFailures(envSnapshot: EnvSnapshot): BootRefusalFailure[] {
  const failures: BootRefusalFailure[] = [];
  if (envSnapshot.hasDevSecretPlaceholder) failures.push(unsafeDefaultFailure({ checkName: "dev-secret-placeholder" }));
  if (envSnapshot.hasDefaultOwnerPassword) failures.push(unsafeDefaultFailure({ checkName: "default-owner-password" }));
  if (envSnapshot.hasMissingSiteKey) failures.push(unsafeDefaultFailure({ checkName: "missing-site-key" }));
  return failures;
}

// §2.1 step 3: every production-classified capability must be durable.
function collectDurabilityFailures(inventory: readonly CapabilityInventoryEntry[]): BootRefusalFailure[] {
  const failures: BootRefusalFailure[] = [];
  for (const capability of inventory) {
    if (capability.classification !== "production" || resolveDurability(capability)) continue;
    failures.push({
      code: "PRODUCTION_CAPABILITY_NOT_DURABLE",
      message: `Refusing to boot in production mode: capability "${capability.name}" is classified production but has no durable adapter configured.`,
      occurredAt: nowIso(),
      correlationId: null,
      details: { capabilityName: capability.name, missingRequirement: "durable-adapter" },
    });
  }
  return failures;
}

export async function runProductionReadinessGate(
  options: RunProductionReadinessGateOptions
): Promise<ProductionReadinessGateResult> {
  // §2.1 step 1: entirely inert outside production mode.
  if (options.mode !== "production") {
    return { ok: true };
  }

  const failures: BootRefusalFailure[] = [
    ...collectUnsafeDefaultFailures(options.envSnapshot),
    ...collectDurabilityFailures(options.inventory),
  ];

  return failures.length === 0 ? { ok: true } : { ok: false, failures };
}

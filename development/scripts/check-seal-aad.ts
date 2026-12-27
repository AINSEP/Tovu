import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { findSealCallsWithoutAad as find, createNonSecretSealCallPredicate, runSealAadCheck } from "@jini-ai/integrations/webhooks/site/seal-aad-invariant.node";

/**
 * @file Enforces, as a repo-scanning static check, that no production call to
 * `SecretSealerPort.seal()` under `apps/website/src` omits `aad`.
 *
 * ## The gap this closes
 * `ports.ts`'s own header documents `aad` as optional at the PORT level, on purpose: the sealer is
 * a general-purpose AEAD primitive (see Jini `packages/platform/src/secrets/__tests__/secret-sealer.aesgcm.test.ts`'s "backward compatibility: a
 * value sealed with no aad still opens with no aad" case), and a hypothetical table with no natural
 * row identity to bind is explicitly allowed to seal with none. That is the right call for the
 * PRIMITIVE. It is the wrong call for CREDENTIAL STORES specifically: every credential-shaped table
 * in this codebase has an obvious identity to bind (workspace + provider + credential id, at
 * minimum), and the 2026-09-02 audit found `external_mcp_servers` had shipped sealing OAuth tokens
 * with no `aad` for exactly that reason — nothing enforced that every store actually uses the
 * binding the primitive makes available. This file is that enforcement, layered ON TOP of the
 * deliberately-permissive primitive rather than changing it: `SecretSealerPort.seal()`'s `aad`
 * parameter stays optional (removing the `?` would also invalidate the sealer's own documented
 * backward-compatibility contract and its regression test), and this check instead makes "every
 * ACTUAL call site in this codebase happens to always pass aad" an enforced fact instead of an
 * unenforced accident.
 *
 * ## Why an AST scan, not a type-level port change
 * See above — the port's optionality is a deliberate, tested, documented design choice for the
 * primitive, not an oversight. Narrowing it to `aad: string` would contradict that design and break
 * Jini `packages/platform/src/secrets/__tests__/secret-sealer.aesgcm.test.ts`'s own backward-compatibility test. The invariant this codebase
 * actually wants ("every CREDENTIAL STORE call site passes aad") is a policy about call sites, not
 * about the primitive's shape, so it belongs in a call-site check, not the type.
 *
 * ## Why an AST scan, not a one-line grep
 * A single-line regex on `.seal(` misses any call whose arguments span multiple lines —
 * `connector credential sealing`'s `sealCredentials` helper is exactly this shape, and is the
 * concrete case that produced a wrong AAD count earlier in this effort. This walks the real
 * `ts.SourceFile` AST (same technique `ts-escape-metrics.mjs` already uses in this repo for
 * AST-accurate `any`/non-null-assertion counts) so call-site shape and formatting can never hide an
 * argument from it.
 *
 * ## Scope and precision trade-off
 * This matches every `CallExpression` whose callee is a property access named exactly `seal`,
 * anywhere under `apps/website/src` (excluding test files) — NOT resolved through the type checker
 * against `SecretSealerPort` specifically. That is a deliberate simplicity/robustness trade-off, not
 * an oversight: a full `ts.Program` + checker resolution would be strictly more precise (it could
 * tell a `SecretSealerPort.seal()` call apart from an unrelated future `.seal()` method on some
 * other type), but building a type-checked program over this monorepo's `@jini-ai/*` packages is
 * slower and more failure-prone than this check needs to be. Two unrelated methods now exist:
 * `PluginSourcePort.seal()` and `createPluginContributionCapture()`'s `seal()`. The exclusions below
 * pin each to its exact repo-relative file, receiver, method AND complete call text (apart from
 * whitespace). They do not exempt either file or receiver generally: a credential seal added in
 * either file, even on the same receiver name, still has its arguments checked. Unrecognized calls
 * remain fail-closed; a changed non-secret call needs review rather than a broader exemption.
 *
 * ## What counts as a violation
 * A matched call whose single argument is an object literal with:
 *   - no `aad` property at all (`reason: "missing-aad"`), or
 *   - an `aad` property whose value is the literal identifier `undefined`
 *     (`reason: "aad-literally-undefined"`).
 * A matched call whose argument is NOT a single plain object literal — built via a spread, passed
 * as a pre-built variable, or anything else this scan can't statically see into — is fail-closed
 * reported as `"unresolved-argument-shape"` rather than silently treated as compliant. Every one of
 * the 11 credential `.seal()` call sites checked when this was written passed a literal object
 * inline, so this fail-closed branch had zero real hits then; a future call site would have to
 * actively choose a shape this scan can't see through, and gets flagged rather than waved past
 * by default.
 *
 * `open()` is deliberately NOT covered here: its `aad` stays conditional on each row's own
 * `aadVersion`/`oauthAadVersion` field so legacy pre-migration rows (sealed before this codebase
 * required aad) can still be decrypted — see each store's own `sealCredentials`/`openCredentials`
 * pair. Enforcing "always pass aad" on `open()` would break that legitimate backward-compatibility
 * path, not catch a bug.
 *
 * Usage: npx tsx development/scripts/check-seal-aad.ts
 * Not part of the server build: the root `tsconfig.json` excludes this file, because it imports
 * `typescript` (a devDependency) and dist/ ships whole in the desktop payload. `typecheck:tests`
 * still type-checks it.
 * Exit codes: 0 = every non-exempt `.seal()` call site under scope supplies `aad`.
 *             1 = at least one does not, or has a shape this scan can't verify.
 */

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const DEFAULT_SCAN_ROOT = path.join(REPO_ROOT, "apps", "website", "src");

// These Jini plugin lifecycle calls seal source versions/contributions, never credentials.
// Exact arguments also prevent a SecretSealerPort call on `port` or `capture` from being exempted.
const NON_SECRET_SEAL_CALLS: Readonly<Record<string, string>> = {
  "apps/website/src/features/plugin-runtime/source-tools.ts": "port.seal({ id: pluginId }, {})",
  "apps/website/src/server/runtime/composition/plugin-runtime.ts": "capture.seal({ sdk: scopedSdk })",
};

// A credential seal the scan cannot read: the sign-in secret recovery seals through Jini's MfaSecretPort,
// which takes no aad argument because its adapter binds the row identity itself (user-management
// `createSealedMfaSecrets` passes `["owner-totp-v1", workspaceId, principalId]`, and its sealer type
// requires `aad: string`). `seal-aad-invariant.test.ts` pins that binding. Exact path and exact call
// text, like the exemptions above, so no other seal in the file or on another receiver rides it.
const AAD_BOUND_PORT_SEAL_CALLS: Readonly<Record<string, string>> = {
  "apps/website/src/platform/db/sealed-secret-recovery.ts": "deps.target.seal({ ...scope, secret })",
};
const EXEMPT_SEAL_CALLS: Readonly<Record<string, string>> = { ...NON_SECRET_SEAL_CALLS, ...AAD_BOUND_PORT_SEAL_CALLS };

export const isNonSecretSealCall = createNonSecretSealCallPredicate({ exemptions: EXEMPT_SEAL_CALLS });
export const findSealCallsWithoutAad = (_required: Record<string, never> = {}, { scanRoot = DEFAULT_SCAN_ROOT }: { scanRoot?: string } = {}) =>
  find({ repoRoot: REPO_ROOT, scanRoot, fs, ast: ts, isExempt: isNonSecretSealCall });

// Guarded, matching `check-theme-replaced-elements.ts`/`check-src-complexity-drift.ts`: this file's
// exported functions are imported directly by `__tests__/seal-aad-invariant.test.ts`, and an
// unguarded `main()` would scan the real repo (and `process.exit(1)` if it ever regresses) as a
// side effect of that import.
const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  process.exitCode = runSealAadCheck({ repoRoot: REPO_ROOT, scanRoot: DEFAULT_SCAN_ROOT, fs, ast: ts,
    exemptions: EXEMPT_SEAL_CALLS, stdout: text => console.log(text), stderr: text => console.error(text),
    copy: {
      clean: "check:seal-aad — OK: every SecretSealerPort.seal() call site under apps/website/src supplies aad.",
      findings: count => `check:seal-aad — ${count} .seal() call site(s) do not verifiably supply aad:`,
      guidance: `\nEvery credential store's seal() call must pass its own row-identity aad (see any of the\nexisting */aad.ts helpers for the pattern) — or, if this really is a call this scan can't see\nthrough safely, resolve it explicitly rather than leaving it unresolved.`,
    },
  });
}

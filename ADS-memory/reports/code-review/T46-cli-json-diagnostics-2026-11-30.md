# T46 — CLI site JSON diagnostic remediation evidence

Date: 2026-11-30. Status: implementation and regression tests written; execution and independent review pending. This is a bounded remediation note, not a Code Inspection or Security acceptance result.

## Scope and historical finding

Source inspected: final Tovu code under `apps/website/src/cli/` and `apps/website/src/platform/site-dir/`. No Jini internals, generated output or historical source was audited. MCP graph tools were unavailable in the tool catalog; discovery used scoped `rg` and direct reads.

[SEC-003-05](../security/SEC-003-site-install-dir-2026-07-28.md#sec-003-05--untrusted-install-dir-bytes-reach-the-terminal-unsanitized) describes two independent problems: terminal controls in provenance warnings, and JSON parser diagnostics that disclose file bytes. The second remained in present source: `readJsonFile` appended the caught parser's message to `SiteDirInvalidError`. `mapSiteDirError` then copied that message into the CLI diagnostic. A symlink to a readable non-JSON file followed the same path because the regular-file check follows symlinks.

## Implemented behavior and trace

| Step | Evidence | Result |
|---|---|---|
| Parse a bounded regular site file | [read-site-dir.ts](../../../apps/website/src/platform/site-dir/read-site-dir.ts), `readJsonFile` | Existing missing-file, regular-file and 64 KiB checks precede `JSON.parse`. |
| Reject malformed JSON | Same function's parse catch | Emits `<file> is not valid JSON (SyntaxError; file contents redacted)`. No V8 diagnostic or parser cause is retained. Applies to `config.json` and `.site-meta.json`, including the `readSiteConfig` entry point. |
| Report to CLI | [errors.ts](../../../apps/website/src/cli/errors.ts), `mapSiteDirError` / `mapErrorToCliOutcome` | Existing typed mapping keeps `SITE_DIR_INVALID`, exit 3, and the one-line `tovu:` diagnostic. No mapper change was needed. |
| Write stderr | [main.ts](../../../apps/website/src/cli/main.ts), `main` catch | Existing writer prints the mapped diagnostic plus its terminating newline. Process execution remains a cloud check. |

This is Tovu's install-directory validation, not a new generic parser, logging API or error utility. No shared implementation was copied into Tovu. Existing CLI diagnostics in this neighborhood are English; no new UI translation surface is introduced.

The parser's byte/character offset is not reported: the implementation discards the entire engine diagnostic rather than extracting metadata from its unstable prose. The filename and SyntaxError kind remain actionable. Symlinks remain supported; the change prevents their contents from being echoed on parse failure.

## Regression proof prepared

[site-json-diagnostics.unit.test.ts](../../../apps/website/src/cli/__tests__/unit/site-json-diagnostics.unit.test.ts) uses `node:test` + strict assertions, real temporary files and actual reader/error-mapper functions. It registers six cases: three reader/file combinations, each with a regular file and a symlink to private fixture data outside the site directory.

Each case requires a typed rejection, the exact redacted filename-specific message, no private sentinel in the error, no retained parser cause, the exact CLI exit-3 outcome, and unchanged fixture bytes. The callback always fails if the reader unexpectedly accepts the input. Tests were added before changing production code. The prior implementation's `"is not valid JSON: " + err.message` cannot satisfy the new exact-message assertion; modern V8 also exposes the sentinel prefix. This is source-level failure reasoning, not a claimed executed red run.

No tests, builds, installs, typechecks, servers or executable review gates ran in this dispatch.

## Reconciliation with existing T46 evidence

- SPEC-003 already records July **CHANGES REQUIRED** and the historical security High in its [pipeline ledger](../pipeline/003-site-install-dir/pipeline-state.md). Preserve those results. The October reconciliation already corrected the old claim that inspection never ran.
- SPEC-005 and SPEC-006 already have October inspection/security evidence-gap rows. Their gates must not be recreated as though these rows were missing, or changed to accepted from this CLI fix.
- A [cross-surface embeds draft](../../specs/043-widgets/cross-surface-embeds.spec.md) already covers Posts/Pages and the unified Embed control. Its DRAFT status and parent-package promotion work remain; writing the same spec again would duplicate existing work.
- Existing [embed route tests](../../../apps/website/src/server/inbound/public-http/routes/site/__tests__/embeds-everywhere.route.test.ts) exercise Post-body menu/post-preview markers and widgets shared by marketing pages and templated posts. Their presence corrects a blanket no-tests claim; it does not certify all widget/media paths or prove a cloud pass.

## Remaining acceptance boundary

SEC-003-05 remains **PARTIAL**. `bootSiteDir`'s SQLite branch and `bootStoreSiteDir` in `platform/site-dir/boot-site-dir.ts` still interpolate `templateId` and the target path in provenance warnings. Terminal-control handling needs separate tests and remediation at the owning output boundary. Other file validation errors and CLI messages have not been certified free of control characters or secrets. This change does not claim to sanitize every diagnostic.

The remaining CR-003/SEC-003 findings, package execution, feature-wide inspection, human ship sign-off and SPEC-005/006/ADR-047 gates remain open as previously recorded. The owner already accepted the CJS coverage-scaffolding explanation; no new coverage exception or gate change is requested.

VERIFY IN CLOUD — run the new test file and the existing `platform/site-dir/__tests__/unit/read-site-dir.unit.test.ts` and `cli/__tests__/unit/errors-l149.unit.test.ts` suites with the repository's normal website runner. Then exercise `tovu serve` with malformed config/metadata (including a symlink to disposable non-JSON fixture data), and verify exit 3 and no file bytes in captured diagnostics. Do not use real credential files for this check.

# Site key name guard

Binding specification: `ADS-memory/.local-artifacts/plan-site-key-BCD-2026-09-24.md`, section 2.
The coordinator runs `bash development/scripts/check-site-key-names.sh` and the accompanying
Node tests. Neither was run for this 2026-11-30 inventory closeout.

The scan includes tracked and untracked source, with the specification's history exclusions;
unstaged deleted files are omitted. Adjacent shell quotes keep the guard's own pattern from
counting itself. `SITE_KEY_LEGACY_EXPECTED` supports retirement work and test fixtures.

## Frozen lines in the webhook adapter: 3

Never change their cryptographic bytes. The extraction salt declaration in
`apps/website/src/features/webhooks/keyring.env.ts`, the known-answer derivation in
`apps/website/src/features/webhooks/__tests__/keyring.env.test.ts`, and the independent
derivation in `apps/website/src/features/webhooks/__tests__/sealing-wire-format.pinned.test.ts`
are the three current marked lines. The former `keyring.memory.ts` salt use is no longer a
local implementation.

The pinned wire-format test spells the salt as a literal on purpose, so it checks stored
bytes independently of `HKDF_EXTRACTION_SALT`. Importing the constant, or splitting the
string to dodge the guard, would let a change to the salt pass unnoticed.

## Confirmed compatibility inventory closeout

The legacy environment name is no longer read at all (removed 2026-10-05, owner:
single-user install); the host binding reads only `TOVU_SITE_KEY`. Existing contracts in
`apps/website/src/features/webhooks/__tests__/site-key-env.unit.test.ts` retain this check.

The former platform import/export retirement rows are complete in Tovu:

- `apps/website/src/features/webhooks/keyring.env.ts` imports the canonical
  `FixedSiteKeyKeyring`, `UnusableSiteKeyError`, `parseSiteKeyHex`, `fingerprintSiteKeyHex`,
  `generateFileSiteKey`, and `SiteKeyFileAlreadyExistsError` exports. Local import aliases
  distinguish platform and host bindings; they do not read deprecated environment names.
- The installed boundary uses `bindSiteKeyrings`; the former error-name compatibility
  implementation is gone. `keyring.env.jini-boundary.unit.test.ts` already checks the
  canonical imports and boundary behavior.
- `apps/website/src/features/webhooks/ports.ts` is gone. Its forwarding-line removal is
  documented in `apps/website/src/features/webhooks/INFO.md`.

These source observations retire the stale inventory rows, not cryptographic material or
supported on-disk filenames. They do not claim a passing cloud run or a completed migration
of every supported site's key file.

## Compatibility work remaining

| Path | Reason | Retirement condition |
|---|---|---|
| `apps/website/src/features/webhooks/site-key-read-bindings.ts` | One marked legacy filename, used by both shared and legacy-volume source paths | D3 only after the owner confirms migration and recovery for every supported site; the 2026-11-01 comment date alone is insufficient |
| `@jini-ai/analytics/site/salt` | Analytics seed argument compatibility remains in the read-only Jini reference checkout | WAITING ON JINI: canonical analytics argument, byte-identical salt tests, published 0.x release, then Tovu consumption |
| `@jini-ai/analytics/site/jini-adapters` | Analytics seed dependency compatibility remains in the read-only Jini reference checkout | WAITING ON JINI: the same contract migration and release |

Historical labels in `development/todos.md` are not live environment reads and are not
evidence for deleting an active source. Keep history accurate when the rename closes.

## Guard and schema follow-up

The shell script still pins three frozen lines and thirteen compatibility lines, while
`development/scripts/__tests__/check-site-key-names.test.mjs` still expects four frozen
lines in its repository assertion and fixtures. Those pre-existing counts disagree. The
one remaining compatibility marker above is scoped to the webhook adapter, not a new
whole-repository baseline. This documentation change leaves guard baselines and assertions
untouched; a separately scoped reconciliation must verify the complete scan set before
changing them. Do not override the expected count merely to obtain a green result.

The old staged-comment note is also stale: the two previously cited obsolete-name comments
are absent from the current `apps/website/src/platform/db/schema.sqlite.ts`. No schema or
migration change is needed for that historical note. Shipped migrations remain frozen.

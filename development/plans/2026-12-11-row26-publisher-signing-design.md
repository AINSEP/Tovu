# Owner-orders row 26 — publisher signing

## Gemini points

| Point | Decision | Why |
|---|---|---|
| Specify publisher-key configuration for server and headless import | Accepted | Both paths call `composeSiteImportBackend`, which can bind the same process configuration. |
| Separate Agent Plugin execution warnings from publisher status | Accepted | The installed upload engine hardcodes the unverified-publisher prefix, and Tovu repeats it in the assistant tool description. |
| Separate CMS plugin tier from publisher status | Accepted | `host-binding.ts` enforces execution policy, while Jini’s `AddPluginPanel` independently labels every local preview “unverified publisher.” |
| Give Desktop a publisher result outside `warnings` | Accepted | The import toast counts warnings as items kept off or set aside. |
| Name the theme discovery, admin and assistant wiring | Accepted | Startup builds the roster, `presentation.ts` exposes it, and `theme-tool-view.ts` projects it for `theme_list`. |
| Name the Agent Plugin admin upload and preview surfaces | Accepted | Admin mounts install and update only. Assistant ZIP and folder installs already use the engine preview. |
| Name the peer surfaces and distinguish peer from publisher | Accepted | The peer label comes from the transport credential. The bundle and run reports have separate projections. |
| Define the assistant result fields | Accepted | Installed tool outputs expose integrity and lifecycle fields but have no publisher verification field. |
| Correct verifier, handshake and incidental citation offsets | Accepted | The cited lines pointed to a payload builder, challenge issuance, comments or a type declaration. |
| Keep the existing plugin install digests separate from the signed digest | Accepted | Agent Plugins hash the raw ZIP. CMS Plugins hash every retained file, including the proof. |
| Keep verification informational and use pinned Ed25519 keys | Accepted | Peer admission, archive integrity, activation and plugin tiers already have their own enforcement points. |
| Export Registry crypto on a lightweight subpath | Accepted | The root entry exports registry backends. A direct export of the implementation gives headless import a narrow dependency. |
| Put shared proof and receipt types in Protocol | Rejected | The four receiving engines already use Core contracts and do not declare a direct Protocol dependency in either the installed or source manifests. |
| Drop Tovu outbound signing from v1 | Accepted | The existing keyring authenticates installations, and the outbound paths have no publisher signer configuration. |
| Decide staged-bundle persistence up front | Accepted | `StagedBundleRecord` has no receipt slot, and a plan can be rebuilt from that row after staging. |
| Define subjects and canonical encoding per artifact | Accepted | The receiver generates `bundleId` during staging, and a site share has a format and schema identity rather than a package version. |
| Use a `.json` proof filename for declarative CMS plugins | Accepted | `DECLARATIVE_DATA_FILE` already allows JSON and rejects unlisted extensions. |
| Keep proof swaps covered by the preview digest | Accepted | `commitSitePlugin` compares the current full snapshot digest with the preview digest. |
| Keep verified identity separate from CMS `publisherId` | Accepted | The existing `publisherId` comes from manifest-declared identity. |
| Omit the original proof when duplicating a theme | Accepted | The duplicate copies the source tree and rewrites the theme ID and version. |
| Bound theme verification, ignore OS metadata and keep rescan synchronous | Accepted | Discovery is synchronous, and the existing copy and publish paths already define file limits and OS metadata rules. |
| Hash Agent Plugin paths relative to the package root | Accepted | `locatePackage` and `withinPrefix` strip an optional ZIP wrapper before extraction. |
| Check site imports before key removal or projection and define static-copy scope | Accepted | The verifier removes saved-key ciphertext immediately after the bounded read, and inventory handling skips the static download copy. |
| Derive the peer missing-files notice from current blob state | Accepted | The staged row contains the manifest, while transfer-time missing and deferred lists describe only that attempt. |
| Document key retirement for historical and live checks | Accepted | An install or import records an event. Theme rescan observes the files and configuration at scan time. |
| Relabel baseline tests and add the four missing cases | Accepted | Existing tests already cover unsigned install behavior, tier enforcement, blob integrity and revocation. The new tests must assert publisher results. |

## 1. Already done

- **Registry verifies signed registry metadata.** `verifyRegistrySignature` supports `github-oidc` with configured certificate roots and an identity allowlist. Static resolution checks signatures against the resolved name, version and declared digest. The verifier receives registry metadata and a signature. The artifact receiver still needs to establish what bytes arrived. [Jini verifier](/Users/la/Programming/Jini/packages/registry/src/trust.ts:175), [static resolver](/Users/la/Programming/Jini/packages/registry/src/static-backend.ts:105), [installed verifier](/Users/la/Programming/Tovu/node_modules/@jini-ai/registry/dist/trust.js:118)
- **Peer publishing authenticates installations and checks revocation.** Session creation verifies possession of the source installation key. The request gate consults the grant and revocation stores. The existing test exercises a successful request followed by `401` after disconnect and restart. The inspected `deploy/publish-trust.json` contains `[]`. [Handshake](/Users/la/Programming/Tovu/apps/website/src/server/runtime/composition/modules/publish-trust.ts:106), [request gate](/Users/la/Programming/Tovu/apps/website/src/server/inbound/admin-http/publish-trust-auth.ts:234), [revocation test](/Users/la/Programming/Tovu/apps/website/src/server/__tests__/routes/publish-trust-revocation-gate.test.ts:159), [peer grants](/Users/la/Programming/Tovu/deploy/publish-trust.json:1)
- **Both plugin families pin the package selected for install.** Agent Plugin ZIP install and update share the upload engine with the assistant. The engine checks the raw ZIP digest. The CMS installer hashes its retained snapshot, including the manifest, and checks the digest again on install. Tovu applies the existing CMS execution-tier policy. [Agent Plugin route](/Users/la/Programming/Tovu/apps/website/src/server/runtime/composition/modules/agent-plugin-install-route.ts:35), [installed Agent Plugin digest check](/Users/la/Programming/Tovu/node_modules/@jini-ai/agent-plugins/dist/site/install-upload.js:202), [CMS digest](/Users/la/Programming/Jini/packages/plugins/src/host/node/install.ts:351), [CMS install](/Users/la/Programming/Jini/packages/plugins/src/host/node/install.ts:424), [tier policy](/Users/la/Programming/Tovu/apps/website/src/features/plugin-runtime/host-binding.ts:54)
- **Themes arrive through folder discovery, site restore and peer apply.** Admin and assistant use the same roster. Peer apply stages and checks the theme tree before swapping it into place. The standalone marketplace has been removed. [Startup discovery](/Users/la/Programming/Tovu/apps/website/src/server/runtime/composition/site-deps/publishing-stores-themes.ts:58), [admin rescan](/Users/la/Programming/Tovu/apps/website/src/server/runtime/composition/modules/presentation.ts:69), [assistant rescan and list](/Users/la/Programming/Tovu/apps/website/src/features/theme/theme-read-tools.ts:41), [restore placement](/Users/la/Programming/Tovu/apps/website/src/features/site-backup/import-restore-placement.ts:31), [peer theme apply](/Users/la/Programming/Tovu/apps/website/src/features/theme/publish-content.ts:704), [marketplace removal](/Users/la/Programming/Tovu/apps/website/src/server/runtime/composition/modules/content.ts:65)
- **Site and peer imports already check integrity.** Site import checks the restore inventory before projection and can keep edited code units off. Desktop invokes the same backend through `import-local`. Peer pull checks blob bytes before staging, while inbound push stages through the bundle route. [Installed site verifier](/Users/la/Programming/Tovu/node_modules/@jini-ai/devops/dist/backup/site/import-verifier.js:10), [edited-unit handling](/Users/la/Programming/Jini/packages/devops/src/backup/site/import-verifier-inventory.ts:268), [shared import composition](/Users/la/Programming/Tovu/apps/website/src/server/runtime/composition/site-import-backend.ts:34), [peer pull](/Users/la/Programming/Jini/packages/cms/src/publish/content/pull.ts:65), [inbound staging](/Users/la/Programming/Jini/packages/cms/src/admin-http/routes/publish-content/bundle-create.ts:221)

The inspected install and root lockfile agree on Agent Plugins and Protocol `0.7.16`, and Registry, CMS, Plugins and DevOps `0.7.12`. These versions have no shared publisher-proof verifier or end-to-end receipt contract. [Root lockfile](/Users/la/Programming/Tovu/package-lock.json)

## 2. Gap list

| Gap | Owner outcome | Side and files to touch |
|---|---|---|
| **A. Publisher identity and verification** | See which configured publisher signed the artifact and whether the received content matches. | **Jini** Registry implements verification. Core owns the shared receipt type. **Tovu** binds public keys once for runtime and headless import. |
| **B. Plugin install and update** | See publisher status during review or install and later on the installed version. | **Tovu now** `features/agent-plugins/install-tool.ts` and `features/plugin-runtime/host-binding.ts`. **Jini and Tovu after release** upload, inspection, version metadata, list projections and existing admin panels. |
| **C. Theme receipt** | See the last signature check on the Themes roster and through `theme_list`. | **Tovu after release** `theme-discovery.ts`, `duplicate-theme.ts`, `theme-tool-view.ts`, startup and rescan composition, and the Themes roster. **Jini** retains the field through the presentation response. |
| **D. Site package import** | See publisher status for the received restore payload in admin, history, assistant and Desktop. | **Jini** DevOps verifier and history, with the existing Core import contracts. **Tovu after release** shared import composition, `SiteImportTab.tsx`, `import-local.ts` and Desktop’s result and toast. |
| **E. Peer bundle receipt** | See the receiver’s check in push and pull reports, including when a plan is reopened. | **Jini** CMS transport, common staging, repository and report projections. **Tovu after release** peer ingest and pull bindings, SQLite and Postgres schema, and existing admin and assistant report bindings. |

## 3. Design per gap

**A. Bind one verifier from process configuration.** After release, put the Tovu binding in `apps/website/src/server/runtime/composition/publisher-verification.ts`. Read one optional environment variable, `TOVU_PUBLISHER_KEYS_JSON`, from the receiving process. Its value is a JSON array of `{ keyId, publisherId, displayName, publicKey, scopes }`. `keyId` is unique across the array. `publicKey` is an unpadded base64url Ed25519 SPKI DER public key. `scopes` is a nonempty array drawn from `agent-plugin`, `cms-plugin`, `theme`, `site-share`, and `peer-bundle`. Missing configuration means an empty key set. Invalid JSON, duplicate key IDs, invalid keys or invalid scopes make verification unavailable and produce a fixed operator diagnostic without logging configuration values.

Bind the same parser in runtime composition and `composeSiteImportBackend`. Desktop’s existing `buildCliEnv` inheritance supplies the variable to `import-local` when it is set on the Desktop process. Publish grants continue to authorize transport peers. The verification adapter resolves publishers exclusively from the configured public keys. [Desktop child environment](/Users/la/Programming/Tovu/apps/desktop/src/site-archive-import.ts:89)

Use `publisherVerification` in owner-facing results. Its fields are `status`, `reason`, `publisher` (`{ id, name }` or `null`), `digest` (observed lowercase SHA-256 hex or `null`), `checkedAt` (UTC ISO timestamp) and `message`. A verified signer may be named for a payload mismatch after its signature and expected subject have both been checked. Rows predating verification can omit the field and display “Publisher signature was not checked.” Use fixed reason codes and plain messages.

| Status and reason | Owner sees |
|---|---|
| `verified` · `match` | “Signed by Northwind. The received files match what they signed.” |
| `missing` · `missing_proof` | “No publisher signature was supplied.” |
| `unverified` · `unknown_key` | “This site couldn’t verify the publisher’s signing key.” |
| `unverified` · `scope_not_allowed` | “This signing key isn’t configured for this kind of package.” |
| `unverified` · `invalid_proof` or `subject_mismatch` | “The publisher signature couldn’t be verified for this package.” |
| `mismatch` · `digest_mismatch` | “The received files differ from what Northwind signed.” |
| `unavailable` · `verification_unavailable` | “The publisher signature couldn’t be checked.” |

Display only bounded, configured publisher names and fixed messages. Proofs, paths, URLs and raw exceptions stay out of results. Verification is informational. Existing integrity checks, permissions, execution policy and activation behavior govern the operation. This work adds zero approval or confirmation steps.

**B. Verify each plugin family at its existing inspection boundary.** For Agent Plugins, use the validated, wrapper-stripped extraction that preview, install and explicit update already use. For CMS Plugins, use the retained byte snapshot before manifest canonicalization. Keep each existing install digest intact, including the proof bytes. Associate the server-generated receipt with the committed version and the installer’s digest in the existing lifecycle. A failed replacement must preserve the prior version, receipt and activation. An unsigned replacement gets `missing`, and older installed versions with no recorded check omit the field. Keep CMS `publisherId` as the manifest identity.

Cloud can remove misleading publisher wording from Tovu’s Agent Plugin tool description and execution-tier errors now. After release, `features/agent-plugins/install-upload.ts` binds the verifier and `modules/agent-plugin-install-route.ts` returns the check through the existing ZIP install and update results. Assistant preview stays on its existing path in `install-tool.ts`. The admin Agent Plugin panel shows the result after upload or update through `AgentPlugins.tsx` and `hooks/agent-plugin-install-dependencies.hooks.ts`. CMS preview and install use `composition/plugin-runtime.ts` and the existing install dependencies. Both families project the version’s receipt into `plugins_list` and the existing admin lists. Jini owns the warning and UI changes in those shared surfaces. Uploaded Agent Plugin execution warnings and CMS capability warnings remain visible independently of publisher status.

**C. Check signed theme folders when the roster is built or rescanned.** Keep the verification callback synchronous for the configured keys and bounded disk inventory. Bind it into `features/theme/theme-discovery.ts` at the real site’s startup in `site-deps/publishing-stores-themes.ts` and any existing path that refills that live roster, including peer apply. `modules/presentation.ts` exposes it in `availableThemes`. `theme-read-tools.ts` and `theme-tool-view.ts` expose the same scan result through `theme_rescan` and `theme_list`. Render it on `apps/admin/src/features/themes/Themes.tsx` through the existing presentation data.

For unsigned folders, look for the proof and stop there. For signed folders, use the existing theme copy bounds of 12 levels, 2,000 entries and 50,000,000 total bytes. Reuse the existing OS metadata exclusions such as `.DS_Store` and omit the theme’s Trash directory. Refuse symlinks, special entries and ambiguous paths **for verification**, reporting `unavailable` without changing discovery or activation. `duplicate-theme.ts` skips the reserved root proof when planning either kind of copy, before its originals snapshot. Show the check time so an owner can tell when a local file edit needs a rescan. A theme received inside a signed site or peer bundle is covered by that transfer’s receipt. It gets its own theme result only from a proof for its folder.

**D. Check the site share before projection.** Verify the **received restore payload** after the bounded inventory read and before `SAVED_KEYS_PATH` is removed, sanitization runs or paths are rewritten. Include the encrypted saved-key entry’s bytes when present. The signature check only needs its hash. Static download-copy files are outside the restore check. Existing failures for corrupt non-code entries still take their ordinary refusal path. An edited code unit that the importer accepts with a warning must yield `mismatch` when its bytes differ from what was signed.

Carry the receipt through the existing import record and view to `SiteImportTab.tsx`, `site_import_backup` and `site_import_list`. Add the separate optional `publisherVerification` field to `ImportLocalResult`, then forward it through Desktop’s `site-archive-import.ts`, `project-ipc.import.ts` and `contracts/project.ts`. Render the receipt as a status line in the existing completion toast through `renderer/use-site-toast.hooks.ts`. Preserve the existing warning list and its count.

**E. Check peer bundles at the receiving stage.** Inbound push and local pull pass the optional proof to the same CMS `stageBundle` check. Only that receiver writes its receipt. Keep the credential’s label as “Peer” and the configured signer as “Publisher.” Push callers display the destination’s result in the existing plan and execute reports. Pull callers display the local result through `publish_content_plan_pull` and `publish_content_execute_pull`. Keep `publish_content_status` focused on connection readiness. The existing `GET .../runs/:runId` carries the run’s receipt through its report. Admin uses `apps/admin/src/App.chrome.tsx` and `features/publish-content/hooks/publish-content-dependencies.hooks.ts` to reach Jini’s `PublishContentDialog`.

After release, add one nullable `publisher_verification_json` column to `publish_content_bundles` in both Tovu database dialects. The staged row supplies the receipt when a plan reopens. The existing run `reportJson` carries it after execution. Use the staged blob manifest and existing workspace blob presence check at report time to qualify a verified bundle with “Some files are still missing.” Clear that qualifier when the files arrive. Keep live availability text out of the stored receipt and the plan-hash input. Once the staging row expires, run history can still show the receipt stamped at staging. Existing blob hash checks govern whether the files can be used. This revision covers receiving and leaves publisher-side signing to the Jini API.

### For jini-5e

- **Registry owns the v1 proof and crypto.** Export the implementation directly at `@jini-ai/registry/publisher-trust`. Provide `signPublisherArtifact({ subject, digest, publisherId, keyId, signer }, options)` and `verifyPublisherArtifact({ expectedSubject, observedDigest, proof }, { resolvePublisherKey })`. `proof` may be absent or untrusted JSON. A v1 proof contains `{ version: 1, subject, digest, publisherId, keyId, signature }`, with a base64url Ed25519 signature. Sign the UTF-8 bytes of `jini-publisher-artifact/v1\n` followed by Core’s existing `canonicalJson` encoding of those fields with `signature` omitted. Validate proof bounds and key scope, verify the signature and expected subject, then compare the observed digest. Registry returns the typed outcome. The Tovu callback stamps the check time and supplies the message. [Existing canonical JSON implementation](/Users/la/Programming/Jini/packages/core/src/records.ts:170)
- **Use the existing Core dependency for the receipt.** Put the plain `PublisherVerification` contract in a Core site-contract leaf. The engine callbacks accept their own validated input and return that receipt. Manifest and envelope parsers carry the optional proof as untrusted input to the callback. Tovu wires Registry to each receiving engine. The four engines acquire no new dependencies on each other, Registry or Protocol.
- **Fix the v1 subject and digest inputs.** SHA-256 digests use lowercase hex. Canonical JSON sorts object keys and preserves array order. Plugins and themes sign the SHA-256 of the canonical array of `{ path, bytes, sha256 }` entries sorted by normalized relative path. The inventory includes the manifest and excludes exactly the root `publisher-signature.json` proof entry, in addition to the receiving format’s normal inventory exclusions.

  | Artifact | Signed subject | Digest input |
  |---|---|---|
  | Agent Plugin | `{ kind: "agent-plugin", id, version }` using the validated `plugin.json` name and version, with `null` for an omitted version | Retained package-root paths after wrapper stripping. ZIP order and compression can vary. |
  | CMS plugin | `{ kind: "cms-plugin", id, version }` from the validated manifest | Retained snapshot before manifest rewriting. Keep the existing full snapshot digest for preview pinning. |
  | Theme | `{ kind: "theme", id, version }` from `theme.json` | Bounded theme inventory from C. |
  | Site share | `{ kind: "site-share", formatVersion: 2, profile: "share", schema: { index, tag } }` | Canonical manifest with `publisherSignature`, static-copy metadata and static-copy inventory omitted. Compute the restore inventory from observed sizes and hashes in manifest order, including the database and any encrypted saved-key entry. |
  | Peer bundle | `{ kind: "peer-bundle", artifactFormatVersion, hashVersion }` | Canonical `{ entities, blobManifest }`, with complete apply-relevant entity fields and blob hashes. Labels, sender-claimed status and receiver-generated IDs stay outside the signed subject and never supply publisher identity. |

- **Carry the result through the current owners.** Agent Plugins and Plugins supply the inspection callback, preserve install digest behavior and commit server-owned metadata with the selected release. The installed-result lookup must never accept a receipt supplied by the package. Remove the unverified-publisher prefix from the Agent Plugin warning and replace the hardcoded CMS preview label in Admin. DevOps supplies the pre-projection check and carries the receipt through Core’s `SiteImportRecord` and `SiteImportView`. CMS carries the optional proof through the transport codecs, retains the receipt in `StagedBundleRecord` and its SQL repo, and projects it through the existing plans, runs and dialog. Presentation forwards the optional theme field through its existing theme-card DTO. Publish signed fixtures and identify the actual package versions containing these exports when released.

### After Jini release

- **A–B.** Bind the real Registry export and configure test keys. Wire the Agent Plugin upload and CMS installer callbacks into the existing install, update and list surfaces. Nothing in §5 relies on these callbacks.
- **C–D.** Wire startup and rescan, theme duplication, and the presentation projection. Wire the shared site import backend and carry its receipt to the admin, assistant and Desktop results.
- **E.** Bind verification from `modules/publish-content-ingest.ts` and `features/publish-content/pull.ts`. Check the receipt projection through `peer-transport-binding.ts`, `push-plan.ts`, `modules/publish-content-import.ts` and `features/publish-content/tool-registrations.ts`. Add the column to `apps/website/src/platform/db/schema.sqlite.ts` and `schema.postgres.ts`, generate both migrations and run the repository dialect suite. Render the result in the current admin and assistant reports.

## 4. Tests to write failing first

Website paths below are relative to `apps/website/src/`.

| Phase and gap | Classification | File and assertion |
|---|---|---|
| Now · B | **failing-first** | `features/agent-plugins/__tests__/unit/install-tool.unit.test.ts`. The catalog says ZIPs and folders are checked before install and does not label their publishers. |
| Now · B | **failing-first** | `features/plugin-runtime/__tests__/unit/host-binding.unit.test.ts`. Both tier refusal paths describe execution requirements without assigning publisher status. |
| Now · B | **regression guard** | Same suites. Pin the existing permission, install-off behavior, refusal codes, tier decisions and executable entrypoint requirement. |
| After release · A | **failing-first** | New `server/runtime/composition/__tests__/publisher-verification.unit.test.ts`. A fixture proof resolves to the configured publisher and scope. Assert missing, unknown key, wrong scope, invalid proof, wrong subject, changed bytes and bad configuration by exact status and reason. Assert redacted output. |
| After release · B | **failing-first** | `features/agent-plugins/__tests__/unit/install-upload-update.unit.test.ts`, `install-tool-update.unit.test.ts` in the same directory, and `server/inbound/admin-http/routes/agent-plugins/__tests__/integration/agent-plugin-install-zip.wire.integration.test.ts`. A signed ZIP verifies with or without a wrapper, preview and install emit the execution warning without the old publisher prefix, and the installed receipt follows the selected version. A failed update preserves the old receipt. |
| After release · B | **failing-first** | `server/inbound/admin-http/routes/plugins/__tests__/integration/install-zip.integration.test.ts`, `features/plugin-runtime/__tests__/unit/install-tool.unit.test.ts`, and `apps/admin/src/features/plugins/__tests__/PluginsAddTab.unit.test.tsx` and `AgentPluginsAddTab.unit.test.tsx`. A signed declarative CMS plugin with `publisher-signature.json` installs as tier-1 and shows `verified`. A signed executable plugin stays tier-3. A proof-only swap trips the existing digest check. Admin displays the configured signer independently of manifest identity and tier. |
| After release · B | **regression guard** | Same install suites. Existing unsigned install, activation rules, disabled replacement behavior and tier-2 refusal still hold. |
| After release · C | **failing-first** | `features/theme/__tests__/theme-rescan-tool.test.ts`, `features/theme/__tests__/duplicate-theme.test.ts`, `server/inbound/admin-http/routes/presentation/__tests__/rescan-themes.test.ts`, and `apps/admin/src/features/themes/__tests__/Themes.unit.test.tsx`. A signed folder appears as verified in both views. `.DS_Store` leaves the result stable. An edited file gives `mismatch`, a symlink or exceeded bound gives `unavailable`, and a duplicate has no proof and gives `missing`. |
| After release · D | **failing-first** | `features/site-backup/__tests__/import-verifier.unit.test.ts` and `import-tools.unit.test.ts`, `cli/__tests__/integration/import-local.integration.test.ts`, `apps/desktop/src/site-archive-import.test.ts` and `apps/desktop/src/renderer/use-site-toast.hooks.render.test.ts`. Verify before projection and saved-key removal, report mismatch for a tolerated code edit, carry the receipt through history and headless import, and show Desktop’s positive result as status with the warning count preserved. |
| After release · D | **regression guard** | `features/site-backup/__tests__/import-verifier-refusals.unit.test.ts`. Existing non-code integrity failures still refuse the archive. |
| After release · E | **failing-first** | `features/publish-content/__tests__/pull.test.ts`, `plan-pull-tool.test.ts` in the same directory, `server/inbound/admin-http/routes/publish-content/__tests__/peer-transport.routes.pins.test.ts`, `platform/db/repos/__tests__/publish-content-repos.dialects.test.ts`, and `apps/admin/src/features/publish-content/__tests__/PublishContentDialog.unit.test.tsx`. Push and pull produce a receiver-generated `verified` receipt, changed entities produce `mismatch`, and a forged sender receipt without proof produces `missing`. Reload preserves the receipt. The missing-files notice appears while blobs are absent or deferred and clears when those blobs arrive. |
| After release · E | **regression guard** | Rerun the bad-blob cases in the peer transport suites and `server/__tests__/routes/publish-trust-revocation-gate.test.ts`. Existing corrupt-blob and revoked-peer outcomes still hold. |

## 5. Tovu-only Cloud build brief

> On `codex/26-build` from `origin/fix/jini-0715-wiring`, make the two Tovu-owned copy corrections in Gap B using the current lockfiles. Read the checkout instructions. Use Node 24, install the locked dependencies and build the local SDK. Record the targeted baseline before editing.
>
> 1. In `apps/website/src/features/agent-plugins/install-tool.ts`, replace the publisher clause in `installDescription` with `ZIPs and folders are checked before installing. Installed OFF.` Keep the existing `createAgentPluginsInstallCatalog` interface. Extend `apps/website/src/features/agent-plugins/__tests__/unit/install-tool.unit.test.ts` to assert the new sentence on `catalog[0].description` and the absence of `unverified-publisher`.
> 2. In `apps/website/src/features/plugin-runtime/host-binding.ts`, keep `PluginTierPolicy.siteErrors` and `checkInstall` as the existing interfaces. Set the tier-2 refusal message to `A site-installed plugin cannot declare tier-2. Tier-2 requires a sandbox. Executable site plugins must declare tier-3.` Set the executable tier refusal message to `Executable site plugins must declare tier-3.` Extend `apps/website/src/features/plugin-runtime/__tests__/unit/host-binding.unit.test.ts` to assert the messages and the existing `TIER_NOT_ALLOWED` and `PLUGIN_MANIFEST_INVALID` codes.
>
> Write the new assertions first and observe them fail against the old copy. This commit has four files. The installed Jini warning text, UI and result contracts are handled by their future owners. Keep all Jini versions and lockfiles as checked out.

```bash
node development/scripts/install-without-desktop.mjs ci
npm run build --workspace=packages/sdk
npm ci --prefix apps/admin
npm ci --prefix apps/site-chat

TSX_TSCONFIG_PATH=apps/site-chat/tsconfig.json \
  node --import tsx --import ./development/test-support/composed-bundle-env.ts \
  --test --experimental-test-module-mocks \
  apps/website/src/features/agent-plugins/__tests__/unit/install-tool.unit.test.ts \
  apps/website/src/features/plugin-runtime/__tests__/unit/host-binding.unit.test.ts

npx oxlint \
  apps/website/src/features/agent-plugins/install-tool.ts \
  apps/website/src/features/agent-plugins/__tests__/unit/install-tool.unit.test.ts \
  apps/website/src/features/plugin-runtime/host-binding.ts \
  apps/website/src/features/plugin-runtime/__tests__/unit/host-binding.unit.test.ts

npm run typecheck
npm run typecheck:admin
```

> Run the targeted test command on baseline, after adding the assertions, and after correcting the copy. Report baseline and final failures separately. Follow the repo’s Cloud commit and push cadence, pull with rebase immediately before pushing, and report the branch and every pushed SHA.

## 6. Open questions and risks

- **Initial keys and rotation.** The receiving operator chooses which publisher keys to configure and their scopes. Removing a key changes the result of future checks, including the next theme rescan. Installed versions, import history and transfer history keep their dated receipts.
- **Proof stripping and replay.** A stripped proof yields `missing`. Older genuinely signed artifacts remain subject to the existing version and import rules. Publisher status adds no downgrade or admission policy.
- **Compatibility and scope.** Verify the signed fixtures against older readers, particularly the reserved plugin entry and optional site and peer fields. A site receipt covers the incoming restore payload, including encrypted saved-key bytes when present. A peer receipt covers the signed bundle and referenced hashes. Current file arrival is reported separately.
- **Verification of this revision.** I checked Tovu source, the installed Jini packages and the Jini source checkout. Three focused CMS host-binding tests passed locally, and a direct catalog import confirmed the stale Agent Plugin wording. The Agent Plugin test file could not start in the read-only sandbox because its fixture creates a temporary directory. No files were edited.

Second opinion: Gemini 4 Neon agreed with report-only verification and app-wired Jini callbacks because they preserve the existing trust boundaries, and requested changes to the artifact contracts, result wiring and test plan.
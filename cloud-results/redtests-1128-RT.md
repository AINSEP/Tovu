DONE run RT | tests fixed 15/15 | code bugs 3 | stale tests 12 | env 0 | left 0

# redtests-1128 — run RT report

Unattended Opus run. The coordinator handled setup, pushing and independent re-runs, plus 3 Opus subagents: Jini; Tovu website; Tovu site-chat + anchors. It took about 43 min of wall clock. Every fix is on branch `fix/bugs-1128` in both repos, pushed.
- **Jini** `fix/bugs-1128`: e61adcb8 → **977efd39** (9 commits).
- **Tovu** `fix/bugs-1128`: 71aed388 → **a72fe1aa** (14 commits).

**Production LOC, whole run:** Tovu +1/-1 (net 0); Jini +6/-6 (net 0). Everything else is test files.

## Setup
- Node 24.22.3 from nodejs.org, checked against SHASUMS256. corepack gave pnpm 10.33.2. `chmod +x` gyp_main.py.
- Jini: `pnpm install --frozen-lockfile` and `pnpm -r build`, both rc=0 at e61adcb8. Jini `pnpm guard` is green after the fixes.
- Tovu: `npm ci --ignore-scripts` in root, admin and site-chat. Then `link:jini` (JINI_PACKAGES_DIR=/home/user/Jini/packages), then contracts and sdk tsc, both clean.
- apps/desktop was not installed or touched, so the desktop gates did not apply.
- gitleaks is not installed. Every diff was reviewed by eye, plus a regex scan for key/token literals; nothing was found.

## Per test (the 15 listed)
test | case | cause | fix commit | production lines
---|---|---|---|---
Jini db `site/__tests__/tool-registrations.database-recovery.test.ts` ×3 | STALE TEST | core `assertToolIsWirable` now accepts a confirmer-must-equal-own-delegatedBy handler only if it was built by `humanConfirmedHandler` (tracked in a WeakSet). The fixture's hand-made fake was refused at registration. The fixture now wraps `humanConfirmedHandler`; the confirmer and executor principal kinds (user / agent) are now asserted explicitly. | J 400c333a | 0
Jini cms `forms/site/__tests__/publish-content.test.ts` ×1 | STALE TEST | The fixture form had `fields: []`. `validateFieldDescriptors` requires MIN_FIELDS=1, so it threw before the recipients assertion. The fixture now has one valid email field; the assertion is unchanged. | J 1f966523 | 0
Jini cms `media/site/__tests__/publish-content.test.ts` ×2 | STALE TEST | Since d252dc62 (`applyRunActor`), an apply-run write needs `deps.mutationActor`. The fixture now gets `{ id: "human", kind: "user" }`, like the entries, navigation, taxonomy and widgets fixtures. | J 921cebd8 | 0
Jini cms `media/site/__tests__/provider-credential-vault.test.ts` ×1 | STALE TEST | d1241edd moved the singleton read's ownership check out of `mediaProviderVault` on purpose (pinned in provider-credential-store.test.ts). The case now drives `SecretsVaultService.findOne` over the adapter. It still requires `VaultError{code:'context'}` for every mismatched kind/ownerKey/principalId/binding row, and its sealer throws if reached. Restoring the check in production was tried and reverted, because it broke the store test's pinned intent. | J 385c98c5, 977efd39 (keyring fixture TS2353, needed for the cms build) | 0
Jini user-management `newsletter/delivery/__tests__/tool-registrations.test.ts` ×2 | **CODE BUG** | `newsletter/delivery/tool-registrations.ts` imported its sibling modules through the package's own published specifier, which resolves to `dist/`. Running from source loaded a second copy of send-pipeline, errors and launch-gate, so the real dist `authorizeSend` ran instead of the module graph that src uses. The fix uses same-domain relative imports, as the siblings do. `pnpm guard` (subpath isolation) is green. | J e0ac2f16 | +5/-5
Jini user-management `src/__tests__/package-entries.test.ts` | **CODE BUG** (manifest) | Per the "runtime follows what the entry loads" rule (efc9539e): `./admin-http/owner/passkey-routes` loads only pure modules, like its siblings mfa-routes and recovery-routes, so its runtime is now `universal`, not `node`. `./identity/tool-registrations` loads `node:util`, so it is correctly `node`, and the test's node set now names it. | J 401d0bd0 | package.json +1/-1
Jini user-management `src/__tests__/user-management-rename.contract.test.ts` | STALE TEST | The exhaustive runtime-entry snapshot was older than 56 later exports. They are added with their current runtimes, still compared with `toEqual`, so any drift still fails. | J fe207bf7 | 0
Tovu `site-deps/__tests__/trash-service.characterization.unit.test.ts` B11 | STALE TEST | The `composeTrashAdapters`/`composeTrashService` calls moved from `deps.ts composeSiteRouteDeps` into `boot-phases.ts composeSiteServicesPhase`. The anchor now points there; the assertions are unchanged. | T 213f1e76 | 0
Tovu `site-deps/__tests__/identity-settings.characterization.unit.test.ts` B05 | STALE TEST | `composeIdentitySettings` now declares `ownerEnv = startupSecretEnvironment(...)` before `identity`, on purpose. The order list includes it and is just as strict. | T 16b68c02 | 0
Tovu `composition/__tests__/commerce-http.unit.test.ts` | STALE TEST | edfb630b retired `reportServerFailure`'s `console.error('[op]')` on purpose; the composed failure reporter is now the only place an incident is recorded. The test now checks, through `recordingComposedReporter`: one host record with the operation as its step, the same ERR id as the reply, a redacted diagnostic that keeps the stack, one tracker report, and no old console line. | T 09fd7947 | 0
Tovu middleware `site-consent.test.ts` | STALE TEST (same cause) | Same as above: it sets `app.locals.failureReporter` and asserts the record (`/ENOTDIR/`) and that its errorId matches the reply. | T 09fd7947 | 0
Tovu `assistant/__tests__/tool-registrations.contracts.test.ts` | **CODE BUG** | f6b67a6c, an untested "Sol extraction sheets" WIP, renamed the post contributor's domain from `"post"` to `"posts"`. Every consumer keys on `"post"`: `CROSS_SITE_READ_DOMAINS` (peer-site-reads.ts), tool-metadata, and `CATALOGS_BY_DOMAIN`. So the registry was wrong, not the catalog map. With `"posts"`, the peer-site filter dropped every post reader, so **cross-site post reads silently vanished**. Re-introducing `"posts"` turns 4 cross-site tests red; the fix turns them green. | T 7d07c314 | +1/-1
Tovu `cli/__tests__/unit/serve-command-wiring.unit.test.ts` | STALE TEST (anchor) | The bind moved into `listenOnce` in serve-listen.ts (`serving.app.listen(port, host)`), and serve.ts passes `listen: { host, port }`. The anchors now check both steps exactly. The file already has a behaviour test that asserts the real `app.listen` args for every --host/TOVU_HOST case, so a new one was not needed. Mutation check: dropping `host` turns both red. | T c0c747f2 | 0
Tovu `assistant/__tests__/agent-daemon-server.session-resume-wiring.unit.test.ts` | STALE TEST → **behaviour test** | `indexOf("customInstructionsCache")` began matching the ports destructure, which comes before `registerLiveRun`. The code was correct. The test now runs the real `onStarted` with an injected `customInstructionsCache.refresh` fake, which records whether the run is already registered when it is called. It also asserts `hasConcurrentLiveRun` for a second run. Mutation check: moving `registerLiveRun` after `refresh()` turns it red. | T bc45c952 | 0
Tovu site-chat `site-assistant-transport.test.ts` | STALE TEST (filed as ENV; it is not a version drift) | site-chat already resolves react and react-dom 19.2.8 both. The 19.2.7 react-dom was the linked Jini checkout's own copy. This file statically imported `SiteAssistantWidget.hooks`/`vanilla-host`, and ESM resolves static imports before the React-pinning resolve hook runs. Pinning the versions only swaps the error for a two-React null dispatcher (checked). The modules are now loaded with dynamic import after the harness, as the sibling widget tests do. No package.json or lockfile change. | T 1396f8b4 | 0

## Extra reds fixed (neighbours found red, same rules, all stale tests, 0 production lines)
- `agent-daemon-server.page-navigate-error-rewrap` ×2 (T 71e4444c): the named-argument call shape; the regex now also pins `describeRefusal`. `tool-restriction-wiring` ×1 (T a6936ec1): the resolver is now injected through run-start ports. `executable-tools-wiring` ×1 (T f5d2ce1f): the late-bound plugin-runs getter, and the named `registerMcpUiToolCallsRoute` args. All `agent-daemon-server.*.test.ts` files: 178/178.
- Middleware neighbours of the console.error cause: `site-cookie-consent.errors.unit`, `theme-page-preview.errors.unit`, `theme-preview-refresh` (T 09fd7947).
- 37 site-deps characterization cases in 27 files share the B11 cause: calls moved from `deps.ts` into boot/assembly phase functions (T f191fc3f, 90e9a976, 2e1100dd, a72fe1aa). A script found exactly one call site per slice. No call was missing, and no key was removed from the routeDeps key lists; they only gained keys production added. `site-deps/__tests__`: 118/118.

## Independent coordinator re-runs (after all commits)
- Tovu: all site-deps characterization files, commerce-http, the whole middleware `__tests__` dir, tool-registrations.contracts, serve-command-wiring, all agent-daemon-server.*, and site-chat site-assistant-transport: **606/606 pass**.
- Jini: db recovery 3/3; cms forms/media/vault 6/6; user-management newsletter/delivery + package-entries + rename contract 8/8. db, cms and user-management build clean; `pnpm guard` ok.

## Left / owner notes
- **NEW, OPEN (not in the list):** Jini user-management `src/__tests__/public-args.test.ts` fails. About 25 exported functions break the package's own named-args/typed-params rule:
  - untyped `_optional = {}`, e.g. `createOwnerPasskeyAdmission`, `resolveOwnerPasskeyRouteDeps`, the oidc-request helpers, `loadBundledLoginProviders`;
  - zero-parameter `contribute*Tools`;
  - the 3-positional `buildMailDeliveryRegistrations`.

  Most came from the "Sol extraction sheets (untested)" WIP commits. The fix is a sweep across callers, above the 40-line cap, so it was not done. It is recorded in open-bugs.
- The Tovu post-domain bug (f6b67a6c) and most of the public-args drift came from untested "Sol extraction sheets" WIP commits; the Jini newsletter self-import came from the ad558c88 extraction. Those extraction commits are worth an audit.
- The linked Jini checkout pins react 19.2.7, while Tovu has site-chat 19.2.8, admin 19.3.0 and root 19.3.1. This is harmless for tests that load app modules after the harness. Aligning it is the owner's call.

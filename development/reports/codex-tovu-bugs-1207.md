# Tovu overnight bug batch · December 7, 2026 (Pacific)

Branch `codex/tovu-bugs-1207`, based on `origin/main` at `b86b3e38975c1487cce2380704f3c0b603ba9e5b`. The fix commits were individually pushed. No Jini files changed. Only targeted test files and narrow verification checks ran. The full suite and tests-tsconfig TypeScript check did not run. The desktop push skipped its optional local hook because that hook runs the full desktop suite.

The CI comparison used [baseline 47883386047](https://github.com/AINSEP/Tovu/actions/runs/47883386047) and [batch 47960203148](https://github.com/AINSEP/Tovu/actions/runs/47960203148). A below covers only the seven requested items, not all failures in those runs.

| Bug | Status and SHA | Verification |
| --- | --- | --- |
| A(a) · Vault write parity | Fixed the named deleted import in `0f37f0b260`. The stale test harness now calls the packaged media credential store with Tovu's production bindings. The legacy golden-capture path stays intact. | The focused import and workspace-argument test reproduced the missing module, then passed. `parity-harness.unit.test.ts` passed 13 tests. `vault-write-parity.test.ts` moved past that import, then stopped on the separate missing `external-mcp-repo.ts` import. |
| A(b) · Admin Vitest plugin | Fixed in `0f37f0b260`. The Website-only root job did not install the admin's declared React plugin. The coverage-flag assertions now run with the real admin Vitest config and admin dependencies. The plugin import stays static. | The batch log reproduced `ERR_MODULE_NOT_FOUND` from Vite's root temporary config. `vitest-coverage-config.unit.test.ts` passed 11 tests, including all nine scoped CLI cases. |
| A(c) · Test listeners | Fixed the 13 scoped calls in `0f37f0b260`. Each admin test listener now binds to `127.0.0.1`. | The changed listener test files and the listener ratchet ran together. 116 tests passed. The ratchet went from 22 to nine findings, all outside the specified 13. |
| A(d) · Composition order | Fixed the stale test in `0f37f0b260`. `main()` opens composition through `openSiteDeps()` after schema and site-key preparation. | `composition-boot-order.unit.test.ts` passed, including the real handler check that a refusing schema guard prevents later steps. |
| A(e) · Upload refusal | Fixed the stale assertion in `0f37f0b260`. The route intentionally reports `MEDIA_UPLOAD_TOO_LARGE`, the rejected byte count and the limit. | `upload-route.unit.test.ts` passed. The overflow case still proves no blob write occurs. |
| A(f) · Preview capture | Fixed the stale log assertion in `0f37f0b260`. The current log names both browser choices and the install action without printing the raw launcher error. | `playwright-site-preview-capture.unit.test.ts` passed. |
| A(g) · Daemon discovery | Fixed the stale request in `0f37f0b260`. Daemon authentication alone must not retrieve an unscoped catalog. No production guard changed. | `component-catalog-routes.integration.test.ts` passed against the spawned daemon with the no-bearer and no-live-run refusals. `agent-daemon-scope.behavior.integration.test.ts` passed and covers authenticated live-run search, describe and an unknown ID. |
| B · Site-key boot readiness | Fixed in `65a9723204`. The spawn suites share a 45-second base budget, scaled for runner load, and retain the child's recent output for failures. | The red-first test simulated a healthy response at 30 seconds and reproduced the old 20-second timeout. All 25 tests passed across `serve-command-site-key.integration.test.ts`, `serve-command.integration.test.ts` and `serve-command-boot-lifecycle.integration.test.ts`, including the three real site-key boots. |
| C · Plain desktop buttons | Fixed in `1faeaf7acb`. The base button provides token-based border, fill and text, plus hover and disabled styles. | `button-style.test.ts` failed before the fix and passed after. Headless Chromium verified computed light and dark colors, hover, a distinct primary fill, and disabled opacity. |
| D · Provider refusal notices | Already fixed in Tovu `5e92394b5a` and Jini `9cac715ed`. The installed route returns `refusals` and the tab renders refusals, switched-off hosts and load failures. | Three targeted notice tests in `SourceControl.unit.test.tsx` passed. The installed route handler was also checked for the response field. |
| E · Trash retention and filename | Header already fixed in `cb348b0166` and `f3420375c4`. Media filename fixed in `e0b0c1493d` by giving the name its own row and letting controls wrap. | The header case in `Trash.unit.test.tsx` passed. `media-grid-fit.unit.test.tsx` passed all 14 tests. A headless Chromium layout fixture at 1012 px reproduced the shared row and then passed at all four card sizes. |
| F · Draft status pill | Fixed in `868a210012`. The scoped Jini host sheet now matches the existing neutral Draft tone with theme tokens. | The new style assertion failed without the scoped rule. `kit.unit.test.tsx` passed all 13 tests after the fix. |
| G · Held plugin log and callback comment | Already fixed in `8386434559` and `9825994693`. The held log warns that features can be unavailable, and the comment requires an open exchange for federated/plugin callbacks. | The publisher-ID case in `bootstrap-reporting.unit.test.ts` passed. The current callback comment and its history confirmed the documentation fix. |
| H · In-app dispatch placeholder | Fixed in `a2c52bd492`. Removed the daemon prompt injection and the now-unused helper. Page context and the user's wording are preserved. | Two assertions first reproduced the rendered marker. `agent-daemon-server.run-start-branches.unit.test.ts` and `agent-daemon-server.page-context-wiring.unit.test.ts` passed all 49 tests after removal. |
| I · Expired resume claim | Skipped, needs Jini. Observed on the branch from `b86b3e3897` with the locked `@jini-ai/chat` 0.7.5. The published relay returns an error, not “Answer sent,” but memoizes the failed answer, so the next click does not submit. The card receives generic “Answer not sent.” | Both expired-resume cases in `assistant-transport.ag-ui.approvals.unit.test.ts` passed and confirmed the remaining behavior. No Tovu or Jini code changed for I. |
| J · Duplicate media backstop entry | Fixed in `c697c085aa`. Removed only the entry with the placeholder SHA and kept the `516253db08` entry intact. | Document assertion went red on the duplicate, then confirmed the placeholder was absent and the canonical line was unchanged. No application tests needed. |

## Jini and owner follow-up

- **Jini chat, I.** The relay owns the private claim, memoized promise and card result. Release the failed claim, surface the plain refusal on the card, and distinguish an expired approval from a retryable send failure. Preserve the one-POST behavior for simultaneous clicks and don't fall back to a different tool-callback route for a recognized AG-UI exchange.
- **Owner, D.** If a real site still lists no GitHub provider while enabled, check the notice on that site for the held pre-rename plugin, trust gate or load failure. The fix reports those causes. It doesn't replace the site's installed plugin.
- **Outside A's scope.** The next vault harness blocker is the deleted `features/external-mcp/external-mcp-repo.ts`. The unmodified listener ratchet still lists nine calls in media-original wire pins, publish trust-gate characterization, product finalize, pre-consent vary (two), response widget partials, and the assistant-chat cleanup, screenshot-storage and storage-route composition tests.
- **Other noticed test drift.** The Source Control route unit test source still expects provider responses without the new `refusals` field. That older expectation was not changed or run for D.

## Files touched

- `apps/admin/__tests__/vitest-coverage-config.unit.test.ts`
- `apps/admin/src/features/media/__tests__/media-grid-fit.unit.test.tsx`
- `apps/admin/src/integrations/jini-admin/__tests__/kit.unit.test.tsx`
- `apps/admin/src/integrations/jini-admin/jini-media.css`
- `apps/admin/src/styles/media.css`
- `apps/admin/vitest.config.ts`
- `apps/desktop/src/renderer/app.css`
- `apps/desktop/src/renderer/button-style.test.ts`
- `apps/website/src/cli/__tests__/helpers/spawned-serve-readiness.ts`
- `apps/website/src/cli/__tests__/integration/serve-command-boot-lifecycle.integration.test.ts`
- `apps/website/src/cli/__tests__/integration/serve-command-site-key.integration.test.ts`
- `apps/website/src/cli/__tests__/integration/serve-command.integration.test.ts`
- `apps/website/src/features/sites/__tests__/playwright-site-preview-capture.unit.test.ts`
- `apps/website/src/platform/db/__tests__/parity/parity-harness.ts`
- `apps/website/src/platform/db/__tests__/parity/parity-harness.unit.test.ts`
- `apps/website/src/server/__tests__/admin-external-mcp-routes.test.ts`
- `apps/website/src/server/__tests__/admin-menus-routes.test.ts`
- `apps/website/src/server/__tests__/unit/composition-boot-order.unit.test.ts`
- `apps/website/src/server/inbound/admin-http/__tests__/admin-json-route-ports.test.ts`
- `apps/website/src/server/inbound/admin-http/__tests__/fixtures/port-harness.ts`
- `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/integration/agent-plugin-set-enabled.integration.test.ts`
- `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/integration/connection-sign-in.security.integration.test.ts`
- `apps/website/src/server/inbound/admin-http/routes/media/__tests__/upload-route.unit.test.ts`
- `apps/website/src/server/inbound/admin-http/routes/posts/__tests__/update.expected-version-unsafe.test.ts`
- `apps/website/src/server/inbound/assistant/__tests__/agent-daemon-scope.behavior.integration.test.ts`
- `apps/website/src/server/inbound/assistant/__tests__/agent-daemon-server.page-context-wiring.unit.test.ts`
- `apps/website/src/server/inbound/assistant/__tests__/agent-daemon-server.run-start-branches.unit.test.ts`
- `apps/website/src/server/inbound/assistant/__tests__/helpers/daemon-source.ts`
- `apps/website/src/server/inbound/assistant/__tests__/integration/component-catalog-routes.integration.test.ts`
- `apps/website/src/server/inbound/assistant/__tests__/subagent-dispatch-marker.unit.test.ts` (deleted)
- `apps/website/src/server/inbound/assistant/agent-daemon-run-start.ts`
- `apps/website/src/server/inbound/assistant/subagent-dispatch-marker.ts` (deleted)
- `development/open-bugs.md`
- `development/scripts/__tests__/admin-coverage-scope.test.ts` (deleted)
- `development/reports/codex-tovu-bugs-1207.md`

## December 8 follow-ups K–M

Continued from `b74bc4bca3` on the same branch. Logged all three bugs first in `f59ef97478`, reproduced each failure before changing its fix, and pushed each fix separately. No Jini files changed. No full suite or tests-tsconfig TypeScript check ran.

| Bug | Status and SHA | Targeted verification |
| --- | --- | --- |
| K · Vault write parity imports | Fixed the import blockers in `3e0b6507d5`. Tovu's `58a79a391a` moved the MCP implementation to Jini behind the host's `SqliteExternalMcpServerRepo` adapter. The next import failure came from `user-purge.ts`, which `83e9c22180` replaced with Jini's `KernelUserPurge`. The harness uses the current adapters and leaves the archived bindings in place. | The import regression was red before the fix and all 14 `parity-harness.unit.test.ts` tests passed afterward. `vault-write-parity.test.ts` finished with no import errors or cancellations, 9 passed, 14 failed and 1 existing skip. |
| L · Nine bare test listeners | Fixed in `ae4816fbe2`. All nine listeners now bind to `127.0.0.1`. | The eight changed test files and `bare-test-listeners.test.ts` passed all 54 tests. The scanner went from nine new calls to zero with the legacy baseline unchanged. |
| M · Provider refusal response | Fixed in `ed3a077803`. The route test asserts the returned refusal details and the empty `refusals` array. No production code changed. | Both stale assertions failed before the update. All 14 tests in `source-control-credentials.unit.test.ts` then passed. |

### K parity failures left open

- On **SQLite, PGlite and memory**, the vendor, source-control, publish-peer and media write transcripts fail their golden comparisons (12 failures). Examples include a different vendor default and a delete-default `TypeError`, source-control and peer steps returning `TypeError`, and a media save returning `MediaProviderCredentialValidationError` instead of success.
- On **SQLite and PGlite**, the external MCP transcript differs too (2 failures). For example, the list after the initial save includes an existing OAuth server that the golden did not include. Memory retains the existing MCP skip.
- These are observed transcript differences. They have not been classified as production regressions or stale expectations. No golden values, expected deltas or skips were changed.

### Follow-up files touched

- `apps/website/src/platform/db/__tests__/parity/parity-harness.ts`
- `apps/website/src/platform/db/__tests__/parity/parity-harness.unit.test.ts`
- `apps/website/src/server/__tests__/media-original-wire-pins.test.ts`
- `apps/website/src/server/__tests__/routes/publish-trust-gate-predicates.characterization.test.ts`
- `apps/website/src/server/inbound/admin-http/routes/system/__tests__/source-control-credentials.unit.test.ts`
- `apps/website/src/server/inbound/public-http/routes/site/__tests__/products.finalize.route.test.ts`
- `apps/website/src/server/inbound/public-http/routes/site/pages/__tests__/pre-consent-vary.route.test.ts`
- `apps/website/src/server/inbound/public-http/routes/site/pages/__tests__/response-widget-partials.route.test.ts`
- `apps/website/src/server/runtime/composition/modules/__tests__/assistant-chats.cleanup.unit.test.ts`
- `apps/website/src/server/runtime/composition/modules/__tests__/screenshot-storage.unit.test.ts`
- `apps/website/src/server/runtime/composition/modules/__tests__/storage-routes.unit.test.ts`
- `development/open-bugs.md`
- `development/reports/codex-tovu-bugs-1207.md`

## December 8 review follow-ups N–O

Compared [branch run 48034010175](https://github.com/AINSEP/Tovu/actions/runs/48034010175) at `546cdbecc9` with main runs [47945483315](https://github.com/AINSEP/Tovu/actions/runs/47945483315) and [47960207334](https://github.com/AINSEP/Tovu/actions/runs/47960207334). No full local suites, tests-tsconfig check, or Jini changes.

| Item | Verdict and SHA | Evidence |
| --- | --- | --- |
| N1 · Site-key test child coverage | Branch regression. Fixed in `70186a76d7` by passing `childProcessCoverageEnv` to the synthetic Node child. | The guard reproduced the missing env before the edit. Afterward all 25 guard checks and the focused site-key readiness regression passed. |
| N2 · Marker-less site adoption | Load-sensitive test timeout. Fixed in `7440007944` by using the shared 45-second, load-scaled readiness wait. | Passed on both main runs. The branch timed out at one-minute load 3.21. A test-only 21-second HTTP probe delay reproduced the old timeout locally. The same real spawned-site test passed with the new wait under the same delay. |
| N3 · Plugin SDK resolver boot | Load-sensitive test timeout. Fixed in `2665880a49` by using the same shared wait. The fixture and SDK assertions are unchanged. | Passed on both main runs. The branch reported a 20-second deadline. The targeted CIC U-002 case failed before and passed after the change under the same 21-second probe delay. |
| N4a · Railway credential card | Pre-existing. No code changed. | Both main shard 6 logs show the same guidance test and `false == true` assertion at line 36. |
| N4b · Fly package manifest | Pre-existing. No code changed. | Both main shard 6 logs show the same module-load failure. The deploy-target registry does not export `DEPLOY_TARGETS_FILENAME`. |
| N5 · Purchase integration | Pre-existing. No code changed. | Both main shard 6 logs show the same session-rejection case failing with “member changed or is in Trash; re-read it before updating” in purchase setup. |
| N6 · Stale owner session cleanup | Pre-existing. No code changed. | Both main shard 6 logs show the same `--apply` test failing at `SqliteDbOpsAdapter.captureRestorePoint`, `db-ops.ts:87`, with `runExclusive` read from undefined. |
| N7 · Editor schema drift | Pre-existing. No code changed. | Both main shard 6 logs show the same editor node/mark guard unable to resolve `@tiptap/core` from `apps/admin/package.json`. |
| O1 · Startup ceremony | Accepted trade-off logged in `70186a76d7`. | No behavior changed. After `a2c52bd492`, an in-app run no longer skips a site-authored startup ceremony by adding the development-only dispatch marker. It can run on each chat turn. |
| O2 · Live component catalog | Coverage restored in `e859c37233`. | The added case first reproduced 404 with the daemon bearer. Both cases in `component-catalog-routes.integration.test.ts` passed with a real site and daemon, stubbing only agent execution. The live run uses the daemon-minted bridge credential. Search finds `native.data-table`, and describe checks required columns and rows plus the columns item schema. The existing 401 and runless 404 checks still pass. |

The same five pre-existing failure signatures are in the [first main shard 6 log](https://github.com/AINSEP/Tovu/actions/runs/47945483315/job/147069752937) and [second main shard 6 log](https://github.com/AINSEP/Tovu/actions/runs/47960207334/job/147120338909). Neither file nor production code for those baseline failures was changed.

### Review files touched

- `apps/website/src/cli/__tests__/integration/adopt-command.integration.test.ts`
- `apps/website/src/cli/__tests__/integration/serve-command-plugin-sdk-resolver.integration.test.ts`
- `apps/website/src/cli/__tests__/integration/serve-command-site-key.integration.test.ts`
- `apps/website/src/server/inbound/assistant/__tests__/integration/component-catalog-routes.integration.test.ts`
- `apps/website/src/server/inbound/assistant/__tests__/integration/fixtures/catalog-bridge-executor.ts`
- `development/open-bugs.md`
- `development/reports/codex-tovu-bugs-1207.md`

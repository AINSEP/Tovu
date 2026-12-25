# Savant review of eleven Tovu pull requests

Eight changes are worth repairing. Rework #28, #38 and #40 before integration. Review #26 and #40 together because both change the same selector pipeline.

I read each GitHub diff and inspected the PR head against its merge base with main. Paths and lines below refer to the listed heads. The report branch starts at `c1d88104d6`. This is a static review. No tests, builds, type checks or lint ran. The report changes zero tests.

## Decisions

The counts are before and after in changed test and flow files only. They count lines starting with `test(` or `it(` (including simple modifiers), once per declaration. Tables, loops and custom runners can produce different runtime totals.

| PR and head | Verdict | Why | Test declarations |
| --- | --- | --- | --- |
| #24 `adb2f8b6` | keep and fix | The card and event use the same exchange-only identity. Verify mixed grants on the rendered card. | 65 → 66 |
| #25 `bed514cd` | keep and fix | The isolated launcher is useful, but two supervisors still replace the same plugin directory. | 0 → 12 |
| #26 `366057d4` | keep and fix | The root alias belongs in page navigation, but the same selector can identify different rows on read and write. | 33 → 51 |
| #28 `64d80a7c` | redo from scratch | The large-tool regression is valuable. The implementation also changes component discovery without testing it. | 11 → 12 |
| #30 `1ca6a24e` | keep and fix | Refreshing after a lost reply is sound. The new error reader diverges from the shared reporter. | 111 → 126 |
| #31 `652f795d` | keep and fix | Local delivery reaches the right store. The new timeout path can outlive the approval. | 38 → 49 |
| #34 `ce6f2e2c` | keep and fix | Both pins match, but the new chunk size changes default review coverage. | 0 → 0 |
| #38 `b70b33ca` | redo from scratch | Keep the wire tests. Replacing the shared JSON handler and passing files through a global map creates two avoidable lifecycles. | 196 → 206 |
| #40 `a9f73d6f` | redo from scratch | A message prefix and ambient context decide whether a failed execution becomes completed. | 19 → 23 |
| #41 `81346dc3` | keep and fix | The subprocess checks catch the original crashes. The restore tests need evidence from the saved data. | 10 → 13 |
| #42 `4871f62f` | keep and fix | The timeline is useful. The proposed state transitions conflict on failed and slow installs. | 0 → 0 |

## Security findings

| Location | Severity | Class |
| --- | --- | --- |
| `development/scripts/seed-stress-ashgrove.mjs:372` | High | Credential disclosure |
| `apps/website/src/server/inbound/assistant/agent-daemon-site-tools.ts:106` | High | Uncontrolled resource consumption |
| `apps/admin/src/features/media/api/media-api.ts:50` | Medium | Sensitive information in query strings |
| `apps/website/src/server/runtime/composition/modules/media.ts:268` | High | Excessive memory allocation |

## Findings by PR

### #24 · Consent cards

- **Medium** `apps/website/src/server/inbound/assistant/assistant-tool-consent.ts:44` — A request containing both personal MCP and shell access gets a title naming only MCP. The resource rows still list both. Use the general title for a mixed request and retain the personal warning. The tests at `apps/website/src/server/inbound/assistant/__tests__/assistant-tool-consent.unit.test.ts:9` and `:26` build separate single-key specs. Assert both rows, the next step and the actual cancel outcome through the rendered exchange.
- The real exchange checks at line 44 of that test file exercise delivery and replay. Keep them. Tovu supplies the copy and metadata while Jini owns confirmation and exchange lifetime.

### #25 · Disposable test stack

- **High** `development/scripts/compose-bundled-agent-plugins.mjs:87` — Launching ordinary dev and the test stack together selects the same output root. Lines 67–68 remove the directory before renaming its replacement. A concurrent reader can lose its plugin tree and a competing rename can fail. Give the test stack its own composition destination under its scratch root and verify parallel startup with distinct outputs.
- **Medium** `development/scripts/dev.mjs:1028` — The launcher prints a seed command even when scratch initialization fell back to memory. The next process expects a persistent scratch directory and live record. Report the degraded mode with a stable code and only print a usable command. At `development/scripts/seed-stress-ashgrove.mjs:381` distinguish missing initialization, stopped stack and origin mismatch instead of collapsing them into one uncoded instruction. Leave Open mode unchanged.
- **Medium** `development/scripts/__tests__/npm-cli-entrypoint.test.ts:32` — Two source offsets still pass if the resolved path is discarded. Observe the actual staging invocation with a disposable package. At `development/scripts/npm-cli-entrypoint.mjs:24` a native package-manager executable is accepted as JavaScript, but `development/scripts/stage-selected-agent-plugin-assets.ts:26` sends it to Node. Use the platform invocation rules and select an npm-compatible entry point or give a coded explanation.

### #26 · Home page selectors

- **High** `apps/website/src/assistant/content-target-inputs.ts:86` — With both a root and a page whose slug is home, reading home as a page returns the root. Reusing home for an update targets the literal page. The test at `apps/website/src/assistant/__tests__/content-target-inputs.test.ts:224` explicitly expects this split. Carry the resolved ID into follow-up edits and require disambiguation for ambiguous page writes. Preserve literal post behavior. Verify which stored row changes.
- **Medium** `apps/website/src/features/pages/admin-page-lookup.ts:21` — The same missing-root message reaches the admin GET route and tells a person using the editor to invoke a tool. Give the shared error plain root-page copy and add tool guidance only in the assistant adapter. Preserve the route's ENTRY_NOT_FOUND code. The existing Jini page route rules already choose an ID for a literal home slug.

### #28 · Catalog discovery

- **Medium** `apps/website/src/server/inbound/assistant/agent-daemon-site-tools.ts:107` — A refused catalog yields only an HTTP status. JSON and schema failures escape as parser errors. Identify the catalog, stage and stable failure code at this boundary, retaining the cause. The test at `apps/website/src/server/inbound/assistant/__tests__/agent-daemon-site-tools.unit.test.ts:204` genuinely checks installation and visibility. Add independent component refresh and failed-refresh cleanup cases.
- **Medium** `apps/website/src/server/inbound/assistant/agent-daemon-site-tools.ts:155` — Existing race in the touched refresh path. Two requests for one live run share the same entry, so a slower earlier response can overwrite a newer snapshot. Track a per-refresh generation and exercise reversed completion order.

### #30 · Theme activation

- **Medium** `apps/website/src/server/runtime/composition/modules/presentation.ts:98` — The styling refusal returns useful text without a code. The browser flow at `development/e2e/savant/savant-ai-flows.flow.ts:159` enforces that incomplete shape. Return a stable styling code and assert the exact enriched body, unchanged selection and message.
- **Medium** `apps/admin/src/lib/admin-http/request.ts:303` — A flat message with only requestId loses its reference. Whitespace in details.errorId also masks a usable fallback before the final trim. Use protocol decodeApiError for details and requestId, normalize each candidate before selection and align with Jini's failure reporter. Keep the lost-reply test that rereads the stored selection.

### #31 · Approval delivery

- **High** `apps/website/src/assistant/admin-ag-ui-approvals.ts:111` and `apps/website/src/server/runtime/composition/modules/assistant-ag-ui.ts:309` — Expiry starts a detached denial. A stalled daemon request has no approval deadline or shutdown signal. Removing the registry entry cannot cancel it. Bound delivery by remaining time, track pending work through shutdown and test a stalled transport. Preserve claim-once behavior even when the reply is lost.
- **Medium** `apps/website/src/server/runtime/composition/modules/assistant-ag-ui.ts:358` — A verified delivery failure says the request expired and invites a retry even when delivery may have succeeded. Give verified failures and timeouts separate codes and recovery text. Direct the owner to check the run before repeating an action. Keep the common refusal for unverified requests.
- **Medium** `apps/website/src/assistant/admin-ag-ui-approvals.ts:117` — The timeout registry accepts four entries per owner. When four expired cards remain unclaimed, a fifth timeout can be recorded but its failed park is ignored. Define bounded eviction or report overflow and test the fifth late reply.

### #34 · Audit workflow pin

- **Medium** `.github/workflows/savant-audit.yml:18` — I compared both pinned Jini workflow files and audit scripts. The default chunk target falls from 200,000 to 60,000 tokens while the caller still requests 40 chunks. The nominal selected budget falls from 8 million to 2.4 million tokens before packing and deadlines. A large tree can lose whole areas. Document the new budget in the dispatch input, use the runner’s existing skipped and not_reached lists to schedule remaining prefixes, and size the dispatch for the intended scope. Retain the matching workflow and script SHAs. No workflow was dispatched.

### #38 · Upload transport

- **High** `apps/admin/src/lib/admin-http/request.ts:70` — The ordinary request client has a 60-second deadline. A supported 500 MiB video at 5 MiB/s needs 100 seconds just to transfer. Provide an upload-specific deadline and cancellation, and verify cleanup on interruption.
- **Medium** `apps/admin/src/features/media/api/media-api.ts:30` — The module map retains the File until takeUploadFile runs. Dropping a prepared input leaves it reachable indefinitely. Reusing a consumed input throws an uncoded error at line 39. Pass File through a typed upload port with request-scoped ownership and exercise cancellation and retry.
- **Medium** `apps/website/src/server/runtime/composition/modules/media.ts:244` — The legacy document check and persistence sequence at line 255 copy Jini CMS upload logic. A future validation or response change will miss this fork. Dispatch JSON to the original handler and share the persistence path through Jini. Lines 232–233 and 292–293 also need distinct codes for invalid kind, missing metadata, empty body and length mismatch. A document missing a filename currently asks for a content type it does not require.
- **Medium** `apps/website/src/server/inbound/admin-http/routes/media/__tests__/upload-raw.test.ts:147` — Timer samples can miss synchronous allocations and unrelated garbage collection changes the baseline. The hash and storage checks are meaningful. Keep the memory ceiling and supplement it with isolated peak measurement and deterministic storage-path assertions.

### #40 · Missing content

- **High** `apps/website/src/assistant/content-post-miss.ts:22` — Desktop execution also establishes a daemon context at `apps/website/src/server/runtime/composition/modules/desktop-site-tools.ts:74`. It can receive the private prefix without the HTTP wrapper. Conversely, a local execution loses the machine code except on the cause. Carry typed failure metadata and format it at each transport boundary. Line 20 also calls a supplied slug an ID and assumes an unspecified kind means post. Preserve selector type and use neutral wording when kind is unknown.
- **High** `apps/website/src/assistant/content-post-miss.ts:41` — A caller branching on execution status receives completed for a failed validation. Only consumers inspecting nested isError can recover the failure. Preserve the failed result through execution and convert to the wire error at serialization. At `apps/website/src/assistant/__tests__/fixtures/execute-registered-tool.ts:49` the fixture installs both the wrapper and the context it depends on. Add a production-mount check plus a desktop case and assert one recorded reference. The synthetic home exception at `apps/website/src/assistant/__tests__/content-target-inputs.test.ts:134` cannot establish that the real resolver emits it. Exercise the combined #26 path.

### #41 · Script regressions

- **Medium** `development/scripts/__tests__/backfill-trashed-items.test.ts:269` — An empty database and two stdout matches cannot establish capture before a write. A late or unusable snapshot passes. Seed an eligible trashed row, check the live index changes and open the referenced restore artifact to verify the prior state. Apply the same artifact check at `development/scripts/__tests__/convert-legacy-doc-pages-to-html.test.ts:124`, preserving the existing row and idempotency assertions.
- The plugin command asserts real output. Node's syntax check fails through the subprocess exit status, which is meaningful for the parsing regression.

### #42 · Mac updater audit

- **High** `development/savant-audit-tovu-35.md:184` — U2 says to clear on start and treats stale as stopped. Lines 125–126 require retaining a live install beyond 15 minutes. A slow installer could face another handoff. Specify one transition table for launch, manual check and quit, including an unknown liveness result. Preserve the distinction between observed service replacement and the unproven signal source.
- **Medium** `development/savant-audit-tovu-35.md:106` — An intent written immediately before a synchronous handoff failure can make the next launch quit for 15 minutes although no install started. Specify rollback on confirmed failure, a coded recovery notice and a regression case. The installed desktop controller catches synchronous throws in startInstall. Avoid the duplicate host controller proposed at line 191.

## Complexity above 10

I parsed changed functions, including test callbacks, with the TypeScript syntax parser only. Cyclomatic counts start at one and include decisions, loops, non-default cases, catches, logical operators, optional hops and parameter or binding defaults. Nested functions are independent. These are head values for touched functions, including inherited branches. No other touched function exceeded 10 by this measure.

| PR | Location and function | Count | Consequence and fix |
| --- | --- | ---: | --- |
| #25 | `development/scripts/dev-test-stack.mjs:96` testStackLease | 11 | Medium · Several failing checks produce one diagnosis. Separate record resolution and origin comparison. |
| #25 | `development/scripts/dev.mjs:957` main | 15 | Medium · The degraded launch can advertise unusable instructions. Extract launch outcome reporting. |
| #25 | `development/scripts/npm-cli-entrypoint.mjs:20` resolveNpmCliEntrypoint | 11 | Medium · Separate manager classification from platform discovery to handle native launchers. |
| #30 | `apps/admin/src/lib/admin-http/request.ts:298` apiErrorIdOf | 12 | Medium · Delegate envelope decoding so flat and nested fallbacks agree. |
| #31 | `apps/website/src/server/__tests__/assistant-ag-ui-resume.integration.test.ts:137` end callback | 13 | Medium · The stand-in decides delivery by global answer count, so a second distinct exchange can look like a replay. Separate routing and track outcomes by exchange ID. |

## Jini ownership

I checked installed package export maps, READMEs and the relevant source behind them, including the admin workspace install. The available packages report 0.7.4 while main locks CMS at 0.7.24. Recheck these seams against each target lock before implementation. The comparisons establish overlap in the installed snapshot only.

- #25 · `@jini-ai/platform` should expose npm-specific entry-point resolution alongside createPackageManagerInvocation, which already distinguishes scripts and native programs.
- #28 · `@jini-ai/daemon` should expose paged catalog discovery with snapshot consistency and a coded incomplete-read outcome.
- #30 · `@jini-ai/admin` should export the failureReference logic currently private to createAdminFailureReporter, using `@jini-ai/protocol` decoding.
- #31 · Reuse `@jini-ai/chat` createAgUiResumeRegistry and `@jini-ai/daemon` surface exchanges. The delivery and shutdown binding belongs to Tovu.
- #38 · `@jini-ai/admin` should accept File and cancellation in Media and Library upload ports.
- #38 · `@jini-ai/cms/admin-http/routes/media/upload` should expose shared persistence and response construction for raw and JSON callers while retaining the JSON decoder.
- #40 · `@jini-ai/daemon/tool-recovery` should serialize structured validation codes and references through its existing disclosure boundary without changing execution status.
- #42 · `@jini-ai/desktop-host` should own cross-process install state, rollback and liveness across automatic and manual updates.

## Sol fix jobs

Each row is one proposed gpt-6.2-sol job. Budgets include additions, deletions and tests. Keep shared-package work separate. Retain existing assertions and strengthen them when a contract changes.

| PR | Tovu deliverable | Maximum changed lines |
| --- | --- | ---: |
| #24 | Clarify mixed grants and verify rendered actions, notice and cancellation. | 140 |
| #25 | Isolate plugin output, handle degraded startup and split launcher decisions. | 290 |
| #25 | Exercise real staging arguments and repair CLI selection and diagnostics. | 220 |
| #25 | Resolve the listed security finding and add regression coverage. | 180 |
| #26 | Separate route aliases from edit targets, check both stored rows and adapt missing-root copy. | 340 |
| #28 | Integrate shared discovery, preserve large-tool visibility checks and verify component refresh ordering. | 380 |
| #30 | Align reference decoding, code the styling refusal and assert exact API and UI behavior. | 230 |
| #31 | Bound delivery, settle shutdown work and verify delayed responses with independent exchanges. | 320 |
| #31 | Distinguish verified failures, handle timeout history capacity and exercise late claims. | 240 |
| #34 | Explain the dispatch budget and document how to finish skipped scope with both pins aligned. | 80 |
| #38 | Bind typed admin uploads across Media, Library and editor. Verify cancellation and retry. | 430 |
| #38 | Bind raw storage to the shared CMS path, retain legacy JSON and address the listed server finding. | 470 |
| #38 | Verify both transports, coded refusals, interruption cleanup and resource behavior. | 350 |
| #40 | Adapt typed misses at each transport and verify production HTTP, desktop and #26 integration. | 380 |
| #41 | Inspect pre-write artifacts and live rows for both apply commands. | 230 |
| #42 | Reconcile the audit state table with the controller and specify failure and slow-install cases. | 150 |

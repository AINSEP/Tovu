# T38: caller review for deletion holds

Reviewed source: Tovu `12dcf4ecc9622d852e1b2f72363a591bde2f0054`, branch `codex/todo-T38`.
This is a completed review slice of four conflicting merge-30 proposals, plus existing desktop failure witnesses. It is not completion of all T38 owner rows.
No tests, builds, installs, typechecks, coverage collectors or mutation runners ran. No production code changed.

## Dispatch rule

The November 28 ledger's serial slices identify the approved candidates, subject to revalidation on the actual branch. A `REFACTOR` label in the merge-30 report alone does not override an owner hold, prove a private contract, or authorize deletion.

Keep all T-O/J-O rows, reachable refusals, alternative host bindings, and the ledger's unresolved residuals outside the cut queue. A settled owner decision resolves only its stated question; it does not establish source reachability or approve unrelated guard removal. `HELD` is a dispatch disposition, not a coverage exemption or a new allowed exception kind.

Before releasing a held proposal, record the current source revision, exact function and conditional, every relevant caller and injected/published contract, and the test that distinguishes the proposed behavior. For a coverage artifact, also retain the original report, compiled callback/branch identity, mapped source span and collection command. A percentage, stale line number, equivalent mutant or absent test hit alone is insufficient.

## Corrected merge-30 rows

| Row | Actual caller and contract | Disposition and remaining proof |
| --- | --- | --- |
| T-O25: desktop locale fallbacks | `apps/desktop/src/desktop-i18n.ts:166` selects a key from `COPY`; `desktopCopy` at 174 separately indexes the other dictionaries at 178–183. `COPY` and `SITE_ERROR_COPY` have open `Record<string, …>` types at 20 and 45. The settings-menu failure callback calls `desktopCopy` at `apps/desktop/src/main/updates/settings-menu.ts:62`. | **HELD.** Equal present-day keys do not enforce completeness when a locale is added. Retain the fallbacks. A future cut needs one finite locale key type applied to every dictionary, including `desktop-app-database-copy.ts`, with consumer typechecking and the existing locale tests. No unsupported missing-row mutation is represented here as a current reachable product input. |
| T-O06: site-import status adapter | `apps/website/src/server/runtime/composition/http-app/mount-admin-system.ts:326` binds `registerSiteImportRoutes`, the concrete `ImportHistoryUnavailable` and `mapSqliteError`. The mounted failure callback at 344 calls `siteImportFailureOptions` at 313. Jini `packages/cms/src/admin-http/routes/system/site-imports.ts:217` forwards a history error's status at 226, or a status-less incident at 231; its callback at 242 and error-constructor port at 255 declare `status: number`. Jini `packages/devops/src/backup/site/import-index/errors.ts:1` narrows its concrete error to 503/507. | **HELD, status adapter only.** Ordinary concrete producers establish 503/507 and no-status paths. No current ordinary caller producing another numeric status was found in this chain; the generic callback still admits one. Do not claim that broad typing proves live arbitrary-status production, or erase the adapter using the concrete class type alone. The independent owner-only tool-gaps deny binding remains held and was not revalidated in this slice. |
| T-G15: member request-scope refusal | `apps/website/src/server/runtime/composition/modules/public-members.ts:95` owns the AsyncLocalStorage. `memberSignInApp` at 111 installs the observer, POST gate and `run(req, handler)` in order at 118–121. The challenge route at 130 uses that view; its service and analytics hooks call `currentMemberSignInRequest` at 138/140. The completion route uses the same scope at 155, 160 and 163. | **HELD.** The normal mount explains why a request exists. It does not make the explicit out-of-scope wiring refusal at 102 a source-map artifact. A request-propagation redesign must preserve gate ordering, detached delivery and analytics attribution; it is not an approved no-behavior deletion. Do not fabricate an impossible Express request merely to cover the refusal. |
| T-G15 / C4a residual: assistant chat bodies and IDs | `apps/website/src/server/runtime/composition/modules/assistant-chats.ts:63` normalizes request bodies for create/save. The patch path now uses `readChatPatch` at 229, `chatPatchFields` at 242 and `mountChatCleanup` at 321. In contrast, DELETE/messages GET/messages PUT are direct Express mounts at 486–488, with parameter guards at 364, 395 and 438. | **HELD; split the proposal.** The old 241/362/393/436 coordinates drifted and combine different request contracts. Matching `:id` can establish an ID for these ordinary Express mounts; it does not prove body completeness or remove the normalization contract. Resolve and measure each actual handler separately before dispatch. |

Jini paths above refer to the read-only sibling source inspected for the contract. Cloud verification must also resolve the installed `@jini-ai/*` package version; sibling source alone does not prove the installed implementation is identical.

## Existing witnesses to retain

These tests already exist on the reviewed branch. They were read, not executed; none was rewritten or duplicated.

| Hold | Existing test | What it establishes when run |
| --- | --- | --- |
| T-O24: missing server stop | `apps/desktop/src/project-ipc.test.ts:917`, “handleStop names the missing method and keeps the entry when the open server seam has no stop” | A supported partial server yields the exact refusal and stays in `openSites`; deleting the guard changes the error. The IPC stop registration reaches `handleStop` at `project-ipc.ts:173–175`. |
| T-O24: partial window | `apps/desktop/src/project-ipc.test.ts:1875`, “handleRename names the missing method when an open window seam lacks isDestroyed or setTitle” | Both missing-method failures are observable. `OpenSiteEntry` permits these partial objects at `project-ipc.site-lifecycle.ts:26–40`; the rename IPC registration is at `project-ipc.ts:231`. Full Electron windows do not exhaust the injected contract. |
| T-O25: locale behavior | `apps/desktop/src/desktop-i18n.boundaries.test.ts:15`, “every leaf string is non-empty in English and translated (different) in every other locale”; at 32, “locale lookup: case-insensitive exact key, underscore spelling, region fallback, and en for anything unknown”; at 41, “pt-PT (a region the copy has no row for) falls back to the pt-BR copy, not English” | Current locale completeness and lookup semantics. These tests do not prove future dictionary totality or individually exercise every dictionary's fallback. |
| T-O06: mounted failure translations | `apps/website/src/server/inbound/admin-http/routes/system/__tests__/site-import-errors.unit.test.ts:42`, “import history 503 preserves safe copy and correlates the incident” and the 507 variant; at 82, “an unclassified import history failure answers the step's generic incident copy, never its cause” | The real registered mount sends 503/507 or the default 500, correlates incidents, and hides private causes. This is not a witness for another numeric status. |

## Source-map limits

No raw coverage or matching compiled source maps were supplied for these four rows. Their conditions are executable source, not comment/type spans. This review grants no source-map exception and does not relabel a zero-hit branch as unreachable.

The ledger's five residual groups remain outside dispatch: Jini A–A3's unidentified claims; Jini V1–V6's percentage-only tails and unlocated branches; Tovu C–C4b's old line lists and missing caller witnesses; Tovu V7's missing per-job ledgers, callback identities and query-suffixed module accounting; and the separately owned bug reports. No commerce code or published credential constructor was changed.

## Round 2: mounted member/chat witnesses

Source reviewed: `61a6389c9cf5ebc817f802829aaf9a5e7ce0f700`, branch `codex/todo-T38-2`.
The test-only continuation supplies five new HTTP witnesses for T-G15 / C4a.
They have **not run**; this is a source-to-test map for cloud execution, not measured coverage.
All four merge-30 proposals above remain **HELD**.

| Current callback or boundary | New mounted witness | What remains unproven |
| --- | --- | --- |
| `modules/public-members.ts:119–121`: refusal observer, `checkMemberPost`, then `memberSignInRequest.run` | `apps/website/src/server/__tests__/routes/members-public-sign-in.test.ts:76`: “member mounts observe refusals before workspace, origin, size and body gates without charging limiters” | Sends conflicting failures through both real mounts: workspace wins over origin and size; origin wins over size; size wins over spec validation. An absent body is refused by the spec. The consent port must see each failed request, while no limiter runs. This does not invoke or retire the out-of-scope refusal at 102. |
| `modules/public-members.ts:138–143`: request-bound preparation, requested analytics, detached delivery | Same file at 115: “overlapping challenge mounts keep their own request after limiter awaits and acknowledge before detached mail settles” | Holds the first email limiter while a second request finishes, then holds the first mail send after public acceptance. Checks actual Express request attribution through the consent port. This establishes neither detached-work cancellation nor coverage of every mail failure. |
| `modules/public-members.ts:160,163` and `routes/members/deps.ts:75–79`: completion service, signed-in analytics and member-created hook | `apps/website/src/server/__tests__/routes/members-public-complete-sign-in.test.ts:115`: “overlapping completion mounts attribute registration and sign-in to the completing request after async work” | Uses real challenge issuance, repositories and completion with an injected limiter barrier. Both registration and sign-in must retain the completing request and member subject. This is separate from OIDC's typed refusal translation at the old T-G15 coordinate. |
| `modules/assistant-chats.ts:63–67,191,229–243,435–445`: create/save body normalization versus patch validation | `apps/website/src/server/__tests__/assistant-chats-routes.test.ts:386`: “mounted chat routes accept an absent create body but refuse absent patch and message bodies without writes” | POST accepts a bodyless request; PATCH/PUT return their exact validation errors and leave stored title/messages unchanged. Parsers may normalize no body to `{}`; this is no proof that an `undefined` source-level arm was hit. Existing array-body witnesses remain separate. |
| `modules/assistant-chats.ts:361–365,392–397,435–439`, mounted at 486–488 | Same file at 409: “Express matches encoded chat and message IDs and leaves incomplete paths outside the handlers” | Real encoded path segments are decoded to IDs, the message path overrides the body's ID, incomplete DELETE/GET/PUT paths return 404, and existing history survives. This does **not** distinguish deleting a missing-parameter guard: those branches remain outside ordinary matched-route requests. No handler was extracted or fed a fabricated `params` object. |

`apps/website/src/server/__tests__/helpers/member-analytics-probe.ts` binds the published tracker and consent ports and records the actual Express requests. The concurrency witnesses use explicit promise barriers and capture-completion signals rather than sleeps. Existing fixture storage, auth and HTTP server teardown are reused; no module is mocked.

Scoped inspection of `development/` found coverage-tool fixtures, but no matching raw C–C4b/V7 reports, compiled output, source maps or the named missing V7 ledgers. Tool fixtures are not evidence for these application callbacks. Jini A–A3/V1–V6 reconciliation belongs to the separate Jini job. Desktop MCP query-instance merging still requires the original per-instance coverage artifacts. No old residual is reclassified from these unrun witnesses.

## Follow-up order

1. In cloud, run the new mounted witnesses and obtain the ledger's missing report/LCOV/source-map artifacts. Resolve each residual to the actual compiled callback and current source, using the member/chat source-to-test map above; keep IDs and body validation separate.
2. Revalidate the other T-O01–T-O26 and J-O01–J-O29 rows individually. This slice provides evidence for T-O24, T-O25, the status part of T-O06 and the named part of T-G15 only. Preserve the standalone scope, switcher, legacy BYOK, late-bound ports, authorization and lifecycle contracts pending their own witnesses.
3. If reducing the site-import adapter, first request a Jini change that carries the history error's status type through `registerSiteImportRoutes`' constructor and failure callback. Preserve generic host support and status-less incidents; migrate consumers before removing Tovu's normalization. This is a conditional prerequisite, not authorization to narrow the shared API.
4. For a locale cut, decide whether incomplete future dictionaries should be rejected at compile time instead of falling back per dictionary, then enforce total keys across all tables before deleting any fallback.

## Cloud verification

Run the existing desktop IPC, locale and site-import error suites listed above against the resolved installed Jini packages. Collect coverage using the project's existing runner and retain source-map/callback evidence. Run the real member sign-in/request/completion and chat create/patch/save journeys, including absent JSON bodies where the mount permits them, and preserve gate/error behavior. No new CI job, threshold, baseline or ratchet is required for this documentation slice.

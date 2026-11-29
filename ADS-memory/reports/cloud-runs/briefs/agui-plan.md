# AG-UI extraction plan for Opus approval

**Put the reusable AG-UI adapter in `@jini-ai/chat`. Keep Jini’s `AgentEvent` and `ChatTransport` neutral, and leave Tovu in charge of who can start, resume, stop, or act on a run.** Jini already has both event translators, the fetch agent, and the client approval relay. The work is to finish the adapter around them, not build another transport or run engine.

Reviewed Tovu `d0af16d6` and Jini `naf70164` at `origin/integ/merge-30-2026-11-28`, the local upstream AG-UI checkout at `cf35a88`, and the desktop extraction plan at Tovu `599ef304`. No files changed. No tests, builds, or network requests ran.

## 1. Inventory and ownership

Paths in the website table are relative to `apps/website/src`. The pinned ref yielded **23** website matches after combining case-insensitive contents and filename searches, plus **6** admin and **1** site-chat match. The website table also covers the directly related legacy `/confirm` route as the 24th file. There is no production `assistant-ag-ui-resume.ts` at this ref. The admin resume handler lives in `assistant-ag-ui.ts`.

| Website file | Disposition |
|---|---|
| `assistant/admin-ag-ui-approvals.ts` | **MOVE** the park, expiry, claim, timer and removal machinery into Jini `core/ag-ui/resume.ts`. **KEEP** the thin daemon-exchange binding, admin limits, deadline choice, Stop-by-owned-daemon-run operation and public refusal copy. |
| `assistant/site/visitor-ag-ui-resume.ts` | **MOVE** the same machinery to the same registry. **KEEP** guest-owner keying, IP quota policy, held-provider attach, deny/abort/report behavior and visitor copy. |
| `assistant/site/visitor-browser-invocation.ts` | **KEEP** the reviewed capability list, `tovu.page_action` name, registry-only projection and logical-run binding. The generic tool-call framing comes from Jini. |
| `assistant/site/visitor-frontend-control.ts` | **KEEP** cookie/tab identity, publication and origin policy, capacity, route mounting and page binding. |
| `cli/commands/serve-listen.ts` | **KEEP** process shutdown ordering. |
| `contracts/core/assistant-run-events.ts` | **KEEP** public notice wording passed to Jini’s existing run-event reducer. |
| `index.ts` | **KEEP** shutdown ordering. |
| `server/inbound/assistant/agent-daemon-scope-tools.ts` | **KEEP** Tovu tool scope and approval policy. |
| `server/inbound/public-http/routes/site-assistant-confirm.ts` | **KEEP** legacy `/confirm`, including the existing Jini route spec and Tovu host binding. |
| `server/runtime/composition/create-app-options.ts` | **KEEP** the shutdown registration seam. |
| `server/runtime/composition/http-app/mount-assistant.ts` | **KEEP** Express mounting, enablement, scheduler/clock/ID composition and shutdown registration. The Tovu approval factory signature stays compatible. |
| `server/runtime/composition/modules/assistant-ag-ui-approval-segment.ts` | **MOVE** card interpretation to Jini `core/ag-ui/resume.ts`. **DELETE** `tapSseCursor` in favor of the existing SSE parser’s record IDs. Delete the Tovu file. |
| `server/runtime/composition/modules/assistant-ag-ui-launch.ts` | **MOVE** the launch wire allowlist and bounds to Jini `core/ag-ui/run-input.ts`. **DELETE** the Tovu file. Inject Tovu’s existing `readRunPageContext` from the route. |
| `server/runtime/composition/modules/assistant-ag-ui.ts` | **MOVE** stream framing, pause-on-card drain and resume validation/claim into Jini. **KEEP** auth, principal stamping, acceptance/refusal, bearer call, daemon subscription, headers, observations and disconnect policy. |
| `server/runtime/composition/modules/assistant-daemon-client.ts` | **KEEP** native daemon HTTP and retry behavior. Add an explicit resume-cursor override so a resumed subscription never reads the browser’s `Last-Event-ID`. |
| `server/runtime/composition/modules/assistant-run-acceptance.ts` | **KEEP** owned acceptance and ledger binding. No change to acceptance, idempotency or the persisted run schema. |
| `server/runtime/composition/modules/assistant.ts` | **KEEP** the owned Stop path and its approval cleanup call. |
| `server/runtime/composition/modules/run-finalizer/entry.ts` | **KEEP** the Tovu finalizer binding and run-ID eligibility policy. |
| `server/runtime/composition/modules/site-assistant-ag-ui-approval.ts` | **KEEP** Express preflight, signed owner lookup, current response switching and visitor-specific Ask/deny policy. Use the registry through the existing Tovu visitor factory. |
| `server/runtime/composition/modules/site-assistant-ag-ui.ts` | **MOVE** `createVisitorAgUiWriter` behavior to Jini `core/ag-ui/server.ts`. **KEEP** opt-in negotiation, legacy and visitor input policy, directive name and host writer contract. |
| `server/runtime/composition/modules/site-assistant-preflight.ts` | **KEEP** origin, authorization, validation, limits, spend and admission ordering. |
| `server/runtime/composition/modules/site-assistant-turn.ts` | **KEEP** legacy writer, provider orchestration, navigation and page control. Bind the Jini writer to the Express sink. |
| `server/runtime/composition/modules/site-assistant.ts` | **KEEP** route setup, `Vary: Accept`, legacy `/confirm` mounting, approval ownership and shutdown. |
| `server/runtime/composition/serving-app.ts` | **KEEP** serving and shutdown composition. |

| Admin and widget file | Disposition |
|---|---|
| `apps/admin/src/components/AssistantDock/AssistantDock.tsx` | **KEEP** UI composition and injected approval poster. |
| `apps/admin/src/components/AssistantDock/hooks/assistant-transport.binding.ts` | **KEEP** canary toggle and host transport binding. |
| `apps/admin/src/components/AssistantDock/hooks/use-dock-renderer-registry.hooks.ts` | **KEEP** renderer registration and fallback redemption. Continue using Jini’s existing `routeApprovalToolCall`. |
| `apps/admin/src/hooks/use-assistant-chats.hooks.ts` | **KEEP** conversation and persistence composition. |
| `apps/admin/src/lib/assistant-transport-ag-ui.ts` | **MOVE** relay composition, wire observation, one-error/no-reply guard and durable launch wire projection to Jini. **KEEP** `HttpAgent` construction, URL, credentials, feature flag, names, copy and owned follow/cancel ports. |
| `apps/admin/src/lib/assistant-transport.ts` | **KEEP** the Tovu transport binding and selected run client. No changes to Local CLI or BYOK selection. |
| `apps/site-chat/src/site-assistant-transport.ts` | **MOVE** resume body construction, confirmation interrupt reading and one-answer latch to Jini. **KEEP** visitor credentials, turn/history limits, run matching, idle policy, error copy, page-action allowlist, logical-run pinning and navigation. Reuse Jini’s decoder for bounded tool arguments instead of maintaining a second accumulator. |

**Jini reuse before new code**

| Pinned Jini implementation | Disposition |
|---|---|
| `packages/chat/src/core/ag-ui/event-projection.ts` | **RESHAPE.** Keep the sole `AgentEvent` → AG-UI projection and existing exports. Extend the existing daemon drain to support a frame-scoped pause hook. Move confirmation/resume/store implementation to `resume.ts` and keep existing named exports from this real implementation module for compatibility. |
| `packages/chat/src/core/ag-ui/event-reduction.ts` | **EXTEND.** Keep `translateAgUiEventToAgentEvent` as the inverse. Add an opt-in per-tool argument limit and start filter for the visitor binding. The default follows the existing admin behavior. |
| `packages/chat/src/core/ag-ui/run-input.ts` | **EXTEND.** Keep the admin input parser. Add the shared durable launch write/read pair. Visitor admission remains a different policy. |
| `packages/chat/src/core/assistant-client/ag-ui-fetch-agent.ts` | **KEEP** the already-injected request, abort and byte-activity implementation. It already uses the shared SSE reader and official event schemas. |
| `packages/chat/src/core/assistant-client/ag-ui-approval-relay.ts` | **EXTEND** the existing relay, not a second one. Own one-answer behavior and release correlation state on settle, Stop and a rejected start. Keep MCP-UI fallback semantics. |
| `packages/chat/src/core/assistant-client/ag-ui-transport.ts` | **EXTEND** with the opt-in relay composition and wire observation before durable filtering. Keep the single run-client implementation and P26 behavior. |
| `packages/chat/src/core/run-events/entry.ts` | **EXTEND** the existing `readSseFrames` with opt-in cursor metadata from core’s `decodeSseFrames`. Continue using `translateRunFrame` and `translateRunAgentPayload`. Do not parse daemon payloads a second way. |
| `packages/agentic/src/core/ag-ui.ts` and `core/gen-ui/` | **KEEP.** Capability-to-tool and frontend tool-result message projection are not chat stream translation. Jini GenUI is a separate custom wire. |
| `packages/protocol/src/events.ts` and `a2ui/` | **KEEP.** Run-journal events, surface request/response events and A2UI are not external AG-UI events. |
| `packages/server` and `packages/agent-runtime/src/agent-protocol` | **KEEP.** The server preset owns host composition and the ACP adapter owns engine I/O. Neither owns the chat wire. |

## 2. Target API

Follow ACP’s dependency direction without copying its folder count. The universal adapter files sit under `packages/chat/src/core/ag-ui/`. Keep the three existing client implementation files in `core/assistant-client/` for this slice. They are already isolated behind opt-in package paths, and `cloud-results/agui-s1.md` records a prior physical move failing path-keyed ratchets. Do not create forwarding files or a new package.

Keep `@jini-ai/chat/core/ag-ui`, `/core/ag-ui/reduction`, `/server/ag-ui/run-input`, `/transports/ag-ui` and `/core/assistant-client/ag-ui-approval-relay`. Add two direct entries, `/server/ag-ui` → `dist/core/ag-ui/server` and `/server/ag-ui/resume` → `dist/core/ag-ui/resume`. No new root export, runtime dependency, or framework import. Keep official `@ag-ui/core` schemas and inject the existing `EventEncoder` and `HttpAgent` at their host composition points.

The signatures below name the required object and the optional object. Implement exports and new port methods with explicit return types and `optional = {}`. Preserve existing call shapes where changing them would break published consumers.

| Boundary | Contract |
|---|---|
| SSE encoder | `createAgUiSseWriter({ encoder, write }, {}) → { contentType, writeEvent }`. The encoder port binds `getContentType` and `encodeSSE`; the sink takes `{ chunk }`. It emits the official JSON SSE format with no named `event:` field. The host still begins, ends or detaches its HTTP response. |
| Server projection | Retain `createAgUiTranslationState`, `translateAgentEventToAgUi` and `closeAgUiRun`. `createAgUiTextSegment({ threadId, runId, ids, customEventNames, writeEvent, copy }, { parentRunId })` returns `start`, `text`, `custom`, `toolCall`, `finish`, `interrupt`, `settle`. `custom` takes `{ name, value }`. `finish` takes the current success reason or public error message/code. One terminal per segment, close open text first, retain leading whitespace only if visible text follows and preserve the open text parent of a browser tool call. |
| Daemon stream | Extend `drainRunFramesToAgUi(required, { interruptionMessage, failureMessage, pauseOn })`. `pauseOn({ event, cursor }, {}) → Interrupt \| undefined` runs before emitting the projected frame. If a park is accepted, emit the card, close open messages, emit one interrupt, then return without draining further or reporting an interrupted error. Preserve the existing drain outcome shape for old callers. |
| Server resume | `createAgUiResumeRegistry<State>({ caps, nowMs, schedule, onAbandon }, { maxWireIdChars: 128 })`. Methods are `park({ ownerKey, scopeKey, threadId, parentRunId, interruptId, expiresAtMs, state }, {}) → boolean`, `claim({ input, ownerKey }, {}) → claimed entry and decision or refused`, `abandon({ interruptId, reason }, {})`, `abandonWhere({ matches, reason }, {})`, and `shutdown({}, {})`. `schedule` returns a cancellation function. Reuse the existing pause table algorithm and store typed state with the timer in the same record. Keep the legacy `createAgUiPauseStore` interface backed by the same table, not a second map implementation. |
| Resume validation and card recognition | Parse official `RunAgentInput` once, then require one bounded interrupt ID and fresh bounded run ID, a matching thread/parent/interrupt and a verified owner key. Invalid input does not consume the right. Return `allow`, `deny` or `cancelled`; keep the old `readConfirmationResume` behavior of mapping cancellation/dismissal to denial. Move `readAgUiApprovalCard({ event, extensionPrefix, fallbackMessage }, {})` with the current MCP-UI exchange and action-plan metadata checks. Preserve recognition of a plan containing both `confirm` and `cancel`, not a new exactly-two-actions rule. |
| Client decode and fetch | Keep `createAgUiFetchAgent({ request }, { abortController, onBytes })`. Keep the decoder’s per-segment state and official-schema validation. Add `{ acceptToolCall, maxToolArgsChars }` to decoder state options. Reject an over-limit call whole and keep malformed arguments inert in the visitor binding. |
| Client approval relay | Add `createAgUiApprovalRunClient({ ports, copy }, {}) → AgUiRunClient & { approvals }` to `/transports/ag-ui`. Compose the existing `createAgUiRunClient` and `createAgUiApprovalRelay`. Observe wire events with their request input before durable filtering. The relay subpath also exposes `readAgUiConfirmationInterrupt`, `createAgUiResumeInput` and `createAgUiAnswerOnce`. The input builder emits the original thread, fresh run ID, parent run, empty messages/tools/context and one resolved or cancelled entry. The answer latch records the first choice synchronously and shares its promise. The host injects submit/cancel I/O and copy. |
| Durable launch | On `/server/ag-ui/run-input`, add `projectAgUiLaunchFields({ contextRef }, {})` and `readAgUiLaunchFields({ durable, readPageContext }, {})`. Use one allowlist for attachment/plugin refs, model, reasoning, page context, folders and agent plugin state. Keep the 32-ref, 512-character ref and 200-character setting bounds and existing absent/malformed behavior. Authority, recovery and prompt fields are never copied through this seam. |

**Lifecycle details the executor must preserve**

- **Admin.** Park before sending the interrupt. On a valid claim, answer the recorded daemon exchange once as the authenticated principal, then follow the **same** daemon run from the card’s server-side checkpoint. Set `parentRunId` on the resumed `RUN_STARTED`. A durable disconnect detaches only. Explicit owned Stop cancels the canonical run and revokes its pauses. Expiry/shutdown forget admin pauses without sending an answer. The daemon still owns its exchange deadline. A cap refusal streams the ordinary card intact. An older request-bound admin start still cancels on disconnect, including a close before the daemon returns its ID.
- **Visitor.** The signed guest/tab tuple authorizes resume. The IP quota key only limits capacity. Attach the new segment before sending an allow or deny to the held provider call. A cancelled resume claims, denies and aborts without opening a segment, then acknowledges with 204. Expiry and shutdown deny and clean up exactly once. A cap refusal denies. Preserve the visitor segment’s current wire fields, including omission of `parentRunId` on its `RUN_STARTED`.
- **Cursor.** Read IDs at complete **record** boundaries, not at network-chunk boundaries. Preserve last-ID-wins in a record, inherited IDs and explicit empty reset. Snapshot on the card’s frame even if a later record is in the same chunk. Stop reading and release/cancel the reader on pause, terminal or detach. On resume, pass an explicit override with the checkpoint, or explicit absence. Do not mutate `req.headers` or fall back to a browser cursor in the resume branch.
- **P26.** An open, non-aborted stream that completes before its first usable start notification rejects with **“The assistant stopped before replying. Send your message again.”** It must not resolve with a synthetic run ID or invoke completion callbacks as if it started. An intentional pre-start abort remains a cancellation. A lost segment after durable acceptance does not fail the follower’s run. The separate admin no-reply fallback for a completed but empty transcript retains its existing wording.
- **Live-only channels.** Interrupts, confirmation directives and visitor page actions do not enter transcripts or provider history. Decode only the allowlisted visitor tool name, keep the `96_000`-character cap, validate the invocation ID and pinned logical run before delivery, and keep the existing frontend `begin` check. Admin ordinary MCP-UI cards still use their original fallback.

## 3. Ordered implementation and tests

Three serial lanes below have disjoint files. Each numbered step is an atomic, buildable checkpoint. Write or correct the named tests **before** production edits, then implement the slice. Codex builds and typechecks without executing tests. Opus verifies the checkpoint SHAs in order, establishes the baseline on the pinned refs, and records any unrelated baseline failures separately. Do not call an unverified checkpoint green.

### Lane 1 — Jini adapter and package surface

`C` below means `packages/chat`. No changes to Jini server, daemon, agent-runtime, agentic or protocol.

**1. Make P26 the explicit test contract.**

- Edit `C/src/core/__tests__/durable-run-subscription.paths.unit.test.ts`. Split the existing P26 case into `P26 rejects an empty AG-UI start with plain retry copy` and `a gone durable run stops its follower`. Assert the exact rejection, no resolved ID or handler completion for the empty start, and retain all durable follower assertions.
- Edit `C/src/core/ag-ui/__tests__/interrupts.test.ts`. The successful resume fixture must emit the resumed `RUN_STARTED` before completion. Assert original thread, fresh segment ID and original parent. Do not make empty completion succeed to satisfy the fixture.
- No production edit. `cloud-results/merge-28.md` records both stale expectations. Existing `C/src/core/assistant-client/__tests__/ag-ui-transport.test.ts` already pins the producer behavior.

**2. Extract the server stream, one-use resume and launch wire.**

- Extend `C/src/core/run-events/__tests__/frames.test.ts` first with `opt-in cursor uses the complete record and preserves the old frame shape`. Cover split IDs/UTF-8/CRLF, adjacent IDs, coalesced records, empty reset, heartbeats and no change to default return objects.
- Extend `C/src/core/ag-ui/__tests__/run-frames.test.ts` with `parks on the card cursor, not the next frame in the same chunk` and `a refused park continues as an ordinary card`. Assert card → message end → interrupt, no read-through or false `RUN_ERROR`, one reader cleanup, and no interrupt on a refused park. Keep the pending-approval marker, cancellation and redaction pins.
- Add `C/src/core/ag-ui/__tests__/integration/server-segment.integration.test.ts` with `writer preserves ordered wire frames and writes one terminal` and `a silent segment emits the configured no-reply error`. Exercise all terminal variants, whitespace-only versus leading whitespace, tool parent linkage, a post-terminal callback and an injected encoder/sink. Tovu’s existing real-encoder goldens remain the byte-level proof.
- Add `C/src/core/ag-ui/__tests__/unit/resume-registry.unit.test.ts` with `invalid addresses leave the owner’s right intact`, `claim, Stop and expiry have one winner`, `cap, expiry and shutdown release the timer and payload`, and `only identified confirmation cards can park`. Use fake clock/scheduler and three distinct ownership scopes. Test hostile/mismatched input, duplicate and fresh IDs, both cap boundaries, exact deadline, callback cleanup, malformed card metadata and finite expiry.
- Extend `C/src/core/ag-ui/__tests__/run-input.test.ts` with `launch write and read share an allowlist without accepting authority`. Test bounds at limit and limit+1, unknown fields, malformed values and the injected page parser.
- Production files are `C/src/core/run-events/entry.ts`, `C/src/core/ag-ui/event-projection.ts`, `C/src/core/ag-ui/run-input.ts`, and new `C/src/core/ag-ui/server.ts` and `C/src/core/ag-ui/resume.ts`. Keep neutral event and transport contracts unchanged. Split the drain by parsing, frame handling and terminal emission so the touched logic does not carry forward the old complexity breach.

**3. Finish client composition and expose the package.**

- Extend `C/src/core/ag-ui/__tests__/reverse-translation.test.ts` with `filtered or oversized tool calls never produce a chat event`. Assert independent interleaved IDs, incremental args, exact cap and cap+1, and unchanged uncapped default.
- Extend `C/src/core/assistant-client/__tests__/assistant-transport.ag-ui.approvals.unit.test.ts` with `one answer wins across double click and Stop`, `failed or superseded turns cannot retain an answer right`, and `durable observation still relays an interrupt before its frames are dropped`. Assert exact resume input, same promise for duplicate clicks, suppression of late outcomes, preserved fallback, one transcript and last usage only.
- Extend `C/src/core/assistant-client/__tests__/ag-ui-transport.test.ts` with `Stop for one segment does not suppress another segment’s error` and `pre-start failure cleans up the relay without turning P26 into success`. Move the no-reply guard’s four existing admin cases into the shared suite, retaining their assertions. Cover synchronous notification before `start` resolves, repeated errors, detach, pending Stop and durable acceptance. Use a per-turn stop signal/state, not the Tovu wrapper’s cross-turn `stopPending` latch.
- Production files are `C/src/core/ag-ui/event-reduction.ts`, `C/src/core/assistant-client/ag-ui-approval-relay.ts`, and `C/src/core/assistant-client/ag-ui-transport.ts`. Keep fetch agent source unchanged. `AgUiClientPorts` receives optional request-aware observation and invokes it in the existing subscription before filtering. Do not reimplement subscription in the relay.
- Release files are `C/package.json`, `C/src/__tests__/fixtures/chat-subpaths.json`, `C/src/__tests__/dbpkg-chat-manifest.test.ts`, `C/docs/spec/api.spec.md`, new `C/src/core/ag-ui/README.md`, `knip.json`, `api-baseline/jini-ai__chat.json` and new `.changeset/chat-ag-ui-adapter.md`. Write the manifest test first. Assert direct dist targets, `types`/`import`/`default`, `typesVersions`, universal runtime metadata, and unchanged optional peer boundaries. Add the new entries to chat’s Knip list. Generate only the chat API baseline from built output. Record the adapter decision and compatibility contract in the README.

**Handoff.** Package and verify the new exports using the normal Jini prerelease workflow. Pass the exact approved registry version and artifact integrity to the Tovu lanes. Do not guess a `next` suffix, change Jini’s dependency lockfile, or use a `file:` link.

### Lane 2 — Tovu website server

This checkpoint must work with both the old and new Tovu clients. `W` means `apps/website/src` and `M` means `W/server/runtime/composition/modules`.

**4. Adopt Jini’s server adapter in both routes.**

Tests first, using the existing suites and goldens.

| Test file | Named case and key assertion |
|---|---|
| `W/server/__tests__/assistant-ag-ui-resume.integration.test.ts` | `admin resumes from the approval record in a coalesced daemon read`. Upstream receives the card ID, not a later record or the browser-supplied ID. Exactly one guarded answer, no second start and no replayed card. Retain foreign owner, Stop, shutdown and the real-wire golden cases. |
| `W/server/__tests__/assistant-ag-ui-resume.integration.bug-1128.test.ts` | Retarget the adjacent-ID regression to Jini’s drain and assert the pause hook receives the last ID on that record. Remove the direct dependency on the obsolete tap, not the regression. |
| `M/__tests__/assistant-ag-ui-approval-segment.unit.test.ts` | Repoint card fixtures to Jini’s `readAgUiApprovalCard`, supplying the existing fallback copy. Replace the tap-only tests with the equivalent cursor and cleanup assertions in lane 1. No surviving test imports the deleted file. |
| `M/__tests__/assistant-ag-ui-launch.unit.test.ts` | Repoint to Jini with the real Tovu page parser. Add `AG-UI launch admits Tovu page context but no client authority`, pinning valid and invalid page context in addition to existing field bounds. |
| `M/__tests__/site-assistant-ag-ui.unit.test.ts` | Repoint writer tests to the Jini writer using the same visitor settings. Add `only explicit positive-quality AG-UI negotiation selects the new writer`. Absent, bare SSE, wildcard and `q=0` stay legacy. |
| `W/server/__tests__/site-assistant-ag-ui-resume.integration.test.ts` | `visitor Stop and a late answer cannot both settle the held call`. Use the real route, assert one denial and abort, 204 for the winning cancelled resume, and the plain refusal for the loser. No second provider start or resumed writer for cancellation. |

Exact production edits:

- Edit `W/assistant/admin-ag-ui-approvals.ts` and `W/assistant/site/visitor-ag-ui-resume.ts` to bind Jini’s registry. Keep existing factory signatures, local outcome strings and shutdown hooks. Admin caps remain 50 global and 4 per owner, with a 15-minute maximum wait. Visitor caps remain 20 global and 2 per quota key, with the caller-supplied confirmation deadline. On visitor abandonment, deny the recorded challenge and guarantee held-call cleanup even if the answer port refuses or rejects.
- Edit `M/assistant-ag-ui.ts` to use the shared writer, launch reader, registry claim and drain pause hook. Preserve admin session checks, public errors, trace outcome, headers, caps fallback, tombstone handling and stable IDs. Delete `M/assistant-ag-ui-approval-segment.ts` and `M/assistant-ag-ui-launch.ts`. Keep `AG_UI_TRANSLATION` for existing host translation tests.
- Edit `M/assistant-daemon-client.ts` to support a tri-state cursor override for the event-stream GET. Omitted reads the request header as before, a set value forwards the checkpoint, and explicit `null` forwards no cursor. Leave non-AG-UI callers on the omitted path.
- Edit `M/site-assistant-ag-ui.ts` and `M/site-assistant-turn.ts`. Remove the local AG-UI writer implementation and its private state. In `createVisitorAgUiSegmentWriter` bind the Jini writer to the existing official encoder, IDs, copy and response. Map the host’s `directive` method to `custom` with `client_directive`. Leave the Express resume preflight, writer switching, legacy writer and original close/cleanup hooks in place.
- No other website source edits. Keep both site-chat wire goldens, the admin approval golden consumed by the browser, and their HTTP header expectations byte-for-byte. No fixture regeneration to absorb drift.

### Lane 3 — Tovu web clients

`A` means `apps/admin/src/lib` and `S` means `apps/site-chat/src`.

**5. Adopt the shared run client and resume primitives.**

| Test file | Named case and key assertion |
|---|---|
| `A/__tests__/assistant-transport.ag-ui.unit.test.ts` | Move the direct guard tests to Jini in lane 1. Add `an empty admin POST stream rejects with the P26 retry sentence` through the real host client, with no false success or second banner. Keep the real `HttpAgent` refusal and abort cases. |
| `A/__tests__/assistant-transport.ag-ui.approvals.unit.test.ts` | `the parked exchange and an ordinary card still use different answer routes`. Replay the existing golden. Only the named interrupt posts a resume and ordinary cards still redeem through fallback. |
| `S/__tests__/site-assistant-transport.ag-ui-approval.test.ts` | `visitor cancel uses a fresh request and wins once against a late click`. Assert same thread/parent, fresh segment ID, `cancelled` status, empty history, a fresh credential read without the dead signal, one request, and no challenge in the transcript. |
| `S/__tests__/site-assistant-transport.ag-ui.test.ts` | `visitor tool arguments are bounded across deltas and never enter chat history`. Assert an allowed complete action is delivered once to the pinned run, an over-limit or malformed call is ignored, a foreign run cannot deliver an action, and later text still works. |

Exact production edits:

- Edit `A/assistant-transport-ag-ui.ts`. Replace `tapAgentEvents`, local relay assembly and terminal guard with `createAgUiApprovalRunClient`. Use Jini’s launch projection in the existing `adminAgUiDurableBinding`. Keep the existing tested host exports, other than `guardTerminalOutcome` whose direct tests move to Jini. Continue constructing official `HttpAgent` with same-origin credentials, following the canonical checkpoint and using the existing pending/accepted cancellation URLs. No edits to renderer hooks, call sites or local-storage toggle.
- Edit `S/site-assistant-transport.ts`. Adopt the shared confirmation reader, resume builder, one-answer latch, and bounded reduction for `tovu.page_action`. Keep complete matching `RUN_STARTED`/`RUN_FINISHED` gates and the explicit live-only policy. Keep the same fetch agent and byte activity, `keepalive` best-effort cancelled POST, no auto-retry on approvals, and a single settle that removes the timer, listener and approval entry. Dismiss/abort cleanup must not leave an older segment’s listener holding a live answer right.
- Update only `apps/admin/package.json`, `apps/admin/package-lock.json`, `apps/site-chat/package.json` and `apps/site-chat/package-lock.json` for the exact release from lane 1. No unrelated dependency upgrades. Keep official SDK versions unchanged.

## 4. Release, handoff and verification

- **Legacy window stays.** `cloud-results/b-g3.md` marks P6-T2.R gated until one release after P6-T1’s dual format ships. The source and both site-chat goldens also document that open widget tabs cannot be upgraded in place. No evidence here authorizes removal. Keep legacy request/history shape, named SSE, `/confirm`, and explicit `Accept: text/event-stream; agui=1` opt-in. Keep the admin canary default **off**. Legacy visitor wire retirement and admin default-on are separate decisions.
- **Desktop lane boundary.** Do not edit `apps/desktop/**`, `packages/daemon/src/host/**`, the daemon run-service files, Jini server/kernel assembly or the registry files named in the desktop plan. Its step 8 owns Tovu root `package.json` and `package-lock.json`. Both currently resolve chat to `0.7.3-next.2`, so the **desktop/release coordinator must incorporate the approved chat version in their single root dependency refresh before lane 2 lands**. The AG-UI lanes do not edit those files. No desktop API or runtime change is needed. The shared touch points are the published dependency set and the desktop site-child smoke that exercises the website host.
- **Opus verification order.** Compare the pinned baseline and the lane 1 commits with `pnpm --filter @jini-ai/chat run build`, `pnpm --filter @jini-ai/chat exec vitest run src/core/ag-ui src/core/run-events src/core/assistant-client src/core/__tests__/durable-run-subscription.paths.unit.test.ts src/__tests__/dbpkg-chat-manifest.test.ts`, plus the API, isolation, size and complexity checks. Verify the packed exports without React, Express or an installed AG-UI SDK on neutral chat imports. On Tovu, run the website suites using the root test bootstrap from `package.json`, including `assistant-ag-ui-{routes,durable,resume,wire.golden,wire.conformance}`, both `site-chat-stream` goldens and the visitor resume suites. Run admin `npm --prefix apps/admin test -- src/lib/__tests__/assistant-transport.ag-ui` and site-chat `npm --prefix apps/site-chat test`, then typecheck website/tests and both clients. Compare HTTP/1.1 and HTTP/2 headers, test real SDK abort/refusal handling, and smoke an old open visitor tab plus a fresh tab and the admin canary. Do not claim Chrome/Electron or provider parity from unit tests alone.
- **Rollback.** Revert lane 3 alone to restore the old clients. Revert lane 2 to restore website behavior. The additive Jini release can stay installed because old subpaths and wire contracts are preserved. Do not revert the desktop lane’s root dependency changes wholesale.

## 5. Owner decisions and expected size

| Decision | Executor default unless Opus or the owner changes it before dispatch |
|---|---|
| New package or existing chat package | Existing `@jini-ai/chat`, with two direct server subpaths and no physical move of the existing client files. |
| Replace official admin `HttpAgent` with the fetch agent | No. Keep the official admin client under ADR-059 and reuse the existing fetch agent for visitors. Preserve refusal and abort semantics across the two implementations. |
| Make approvals persistent or unify admin and visitor execution | No. Share the one-use park/claim/timer mechanism. Keep canonical daemon replay and held visitor-provider attachment separate. |
| Remove legacy wire, flip the admin canary, or treat empty streams as success | No to all three. Preserve the release gates and P26 rejection. |
| Root dependency update ownership | Desktop/release coordinator owns the shared root refresh. No source links or private import aliases as a workaround. |

**Estimated net production LOC**, excluding tests, docs, generated baselines and lockfiles, is **Jini +420 to +530** and **Tovu −475 to −600**. Those are planning estimates from the pinned source, not measured savings. The largest reductions should come from replacing the two website approval coordinators’ duplicated state, removing the cursor tap and launch parser, and deleting the admin relay wrapper. Report actual added/deleted production lines against the pinned refs at handoff.

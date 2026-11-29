# HA-AT1
Implemented Lane 1 on `codex/host-agui-1128`, with tests written before each production slice. No files were deleted and no Tovu files changed. I did not run tests, builds, typecheck, lint, installs, network operations, or Git mutations.

### Step 1 — P26 contract

- Changed `durable-run-subscription.paths.unit.test.ts`. Split out `P26 rejects an empty AG-UI start with plain retry copy` and `a gone durable run stops its follower`.
- Changed `interrupts.test.ts`. The existing resume test now sends `RUN_STARTED` and `RUN_FINISHED` for the fresh segment, asserts its original thread and parent, and checks that no error was reported.
- Production LOC **+0 / −0**.

### Step 2 — Server adapter

- Added `core/ag-ui/server.ts` and `core/ag-ui/resume.ts`. Changed `core/run-events/entry.ts`, `core/ag-ui/event-projection.ts`, and `core/ag-ui/run-input.ts`.
- `frames.test.ts` — `opt-in cursor uses the complete record and preserves the old frame shape`.
- `run-frames.test.ts` — `parks on the card cursor, not the next frame in the same chunk` and `a refused park continues as an ordinary card`.
- Added `server-segment.integration.test.ts` — `writer preserves ordered wire frames and writes one terminal`, `a silent segment emits the configured no-reply error`, and `closes text before a public failure, interrupt or interrupted settle`.
- Added `resume-registry.unit.test.ts` — `invalid addresses leave the owner’s right intact`, `claim, Stop and expiry have one winner`, `cap, expiry and shutdown release the timer and payload`, and `only identified confirmation cards can park`.
- `run-input.test.ts` — `launch write and read share an allowlist without accepting authority`.
- Production LOC **+494 / −172**.

### Step 3 — Client and package surface

- Changed `event-reduction.ts`, `ag-ui-approval-relay.ts`, and `ag-ui-transport.ts`. The fetch agent is unchanged.
- Updated chat’s `package.json`, `chat-subpaths.json`, `api.spec.md`, and root `knip.json`. Added `core/ag-ui/README.md` and `.changeset/chat-ag-ui-adapter.md`.
- `reverse-translation.test.ts` — `filtered or oversized tool calls never produce a chat event`.
- `assistant-transport.ag-ui.approvals.unit.test.ts` — `one answer wins across double click and Stop`, `failed or superseded turns cannot retain an answer right`, `durable observation still relays an interrupt before its frames are dropped`, and `a parked turn loses its answer right on %s` for detach and cancel.
- `ag-ui-transport.test.ts` — `Stop for one segment does not suppress another segment’s error`, `pre-start failure cleans up the relay without turning P26 into success`, and the four existing admin terminal-guard cases covering empty reply, intentional Stop, canonical final reply, and duplicate error.
- `dbpkg-chat-manifest.test.ts` — `publishes direct universal AG-UI server and resume entries`.
- Production LOC **+550 / −259**.

**Production LOC against `bc97bcc93`** — Jini **+1,044 / −431** (net +613), including package and Knip configuration. Tovu **+0 / −0**.

**Opus verification** — Establish the pinned baseline first, then run `pnpm --filter @jini-ai/chat run build` on each Lane 1 checkpoint before the focused Vitest suites from plan §4. After the Step 3 build, generate only `api-baseline/jini-ai__chat.json` from `dist`. I left it untouched because the dispatch forbids building and the plan requires built declarations. Then run the API, isolation, size, complexity, and packed-export checks. No publish or dependency version change is needed.

# HA-AT2
Implemented Lane 2, step 4 on `codex/host-agui-1128`. Both website routes now use Jini’s AG-UI server adapter. Admin resume follows the same daemon run from the approval record’s cursor, never the browser’s cursor. Visitor Stop claims the approval once and aborts the held call without opening a new stream.

**Production files**

- Changed `assistant/admin-ag-ui-approvals.ts`, `assistant/site/visitor-ag-ui-resume.ts`, and composition modules `assistant-ag-ui.ts`, `assistant-daemon-client.ts`, `site-assistant-ag-ui.ts`, and `site-assistant-turn.ts`.
- Deleted composition modules `assistant-ag-ui-approval-segment.ts` and `assistant-ag-ui-launch.ts`. No files added.
- Production LOC against the lane start — Tovu **+221 / −561** (net −340), Jini **+0 / −0**.

**Tests written first**

| Test file | New or retargeted coverage |
|---|---|
| `assistant-ag-ui-resume.integration.test.ts` | `admin resumes from the approval record in a coalesced daemon read` and `an empty approval record ID clears the cursor rather than forwarding the browser cursor` |
| `assistant-ag-ui-resume.integration.bug-1128.test.ts` | `BUG T-B03: the last of two adjacent SSE id fields is the resume cursor` now exercises Jini’s drain and reader cleanup. |
| `assistant-ag-ui-approval-segment.unit.test.ts` | Retargeted the card cases to Jini and added `a confirmation plan can include actions besides confirm and cancel`. Cursor coverage moved to the shared tests and T-B03. |
| `assistant-ag-ui-launch.unit.test.ts` | `AG-UI launch admits Tovu page context but no client authority` |
| `site-assistant-ag-ui.unit.test.ts` | `only explicit positive-quality AG-UI negotiation selects the new writer` and existing writer cases retargeted to Jini |
| `site-assistant-ag-ui-resume.integration.test.ts` | `visitor Stop and a late answer cannot both settle the held call` |
| `admin-ag-ui-approvals.unit.test.ts` | `redemption returns the parked server checkpoint, not the resume segment address` |
| `visitor-ag-ui-resume.unit.test.ts` | `a refused cancellation denial still cleans up once` and updated the expiry test to pin one denial and cleanup. |

**Opus verification** — First establish the pinned baseline and verify Lane 1’s chat build and focused suites. Then link the verified Jini packages and run Tovu’s admin AG-UI routes, durable, resume, and wire suites, both site-chat goldens, and the visitor resume suites using the root test bootstrap.

No implementation items were left open. Verification was deferred as directed. No tests, builds, typechecks, lint, installs, or network calls ran. Goldens and manifests were untouched, and nothing was committed or pushed.

# HA-AT3
Implemented Lane 3, step 5, on `codex/host-agui-1128`. Admin now uses Jini’s shared approval run client with the official `HttpAgent`. Site chat uses Jini’s resume builder, one-answer latch, and bounded tool decoder. The legacy visitor wire and admin canary default are unchanged.

**Files changed** — two production files, `apps/admin/src/lib/assistant-transport-ag-ui.ts` and `apps/site-chat/src/site-assistant-transport.ts`, plus the four test files below. No files added or deleted.

**Tests written or updated**

- `assistant-transport.ag-ui.unit.test.ts` — “an empty admin POST stream rejects with the P26 retry sentence” and “a completed admin stream with an empty transcript keeps the dock's no-reply copy.” Updated the real `HttpAgent` abort and terminal-error cases. Removed the four direct guard cases now covered in Jini.
- `assistant-transport.ag-ui.approvals.unit.test.ts` — “the parked exchange and an ordinary card still use different answer routes.” Replays the unchanged durable golden and keeps separate delivery-only transcript coverage.
- `site-assistant-transport.ag-ui-approval.test.ts` — “visitor cancel uses a fresh request and wins once against a late click.”
- `site-assistant-transport.ag-ui.test.ts` — “visitor tool arguments are bounded across deltas and never enter chat history.”

**Production LOC** against `1fed5e48c9` — Tovu **+143 / −279** (net −136), Jini **+0 / −0**.

No tests, builds, typechecks, lint, installs, or network operations ran. No commits or pushes were made. Package manifests and lockfiles were left unchanged per the approval.

**Opus should start** with the pinned Jini baseline, then build and verify the Lane 1 checkpoints in order, beginning with `pnpm --filter @jini-ai/chat run build`. Link that verified checkout into Tovu with `npm run link:jini` and `JINI_PACKAGES_DIR` pointing at its `packages` directory. After the website suites, run `npm --prefix apps/admin test -- src/lib/__tests__/assistant-transport.ag-ui` and `npm --prefix apps/site-chat test`, then typecheck both clients.

# HA-D1
Implemented steps 0–2 in Jini on `codex/host-agui-1128`. Tovu was unchanged. No files were deleted. Tests were written before production edits, but no tests, builds, typechecks, lint, installs, network calls, or Git mutations were run.

### Step 0 — Baseline and approval

- Added `packages/daemon/docs/embedded-assistant-host.md` and `docs/decisions/embedded-assistant-host.md`. Recorded both base SHAs, the verification commands, and rollback. No tests added.
- Tovu’s sites-home still registers runner stubs. Its live site assistant is a separate, unchanged child supervisor.
- Production LOC — Jini +0/-0, Tovu +0/-0.

### Step 1 — Shared run services

- Added `packages/daemon/src/run-services.ts` and `packages/daemon/src/__tests__/run-services.test.ts`. Changed `packages/daemon/src/index.ts`, `packages/server/src/kernel-base.ts`, and `packages/server/src/__tests__/kernel-base.test.ts`.
- `run-services.test.ts` — “executes a tool registered after construction and audits it with the injected clock” and “binds the real agent executor to the supplied lifecycle”.
- `kernel-base.test.ts` — “executes a tool registered after the standalone kernel was constructed” and “closes the acquired runtime and all three SQLite handles without masking executor construction failure”.
- Fixed the section-E kernel startup leak. Failed executor construction triggers runtime and storage cleanup while preserving the original error.
- Production LOC — Jini +99/-50, Tovu +0/-0.

### Step 2 — Run-only bearer enforcement

- Changed `packages/daemon/src/run-credentials.ts`, `packages/daemon/src/http/delegated-tools.ts`, and `packages/daemon/src/__tests__/run-credentials.test.ts`. Added `packages/daemon/src/http/__tests__/delegated-tools-run-bearer.test.ts`.
- `run-credentials.test.ts` — “run-only authorization refuses missing, malformed, and proxy credentials”, “run-only authorization returns verified identity and binds a delegated body to that exact run”, and “run-only authorization rechecks liveness and rejects revoked credentials”.
- `delegated-tools-run-bearer.test.ts` — “binds a live bearer to its own run for dispatcher match %s”, “refuses unauthenticated requests before any lookup (%s)”, “rechecks a previously admitted bearer on the matched route after revocation”, “refuses a missing body run even with a live bearer”, and “reports an unexpected credential lookup fault once without disclosing it”.
- Fixed the section-E route-spelling bug in the opt-in Jini route. Equivalent dispatcher matches now enforce the same run binding before downstream lookup or execution. The bridge’s refusal status and JSON shape are preserved, and standalone proxy mode is unchanged. The old Tovu route is not yet cut over.
- Production LOC — Jini +84/-4, Tovu +0/-0.

**Cloud verifier first** — On the unmodified SHAs with Node 24, run the Step 0 baselines. Build Jini with `pnpm --filter @jini-ai/server... run build`, then run the three server suites. Build Tovu’s contracts, then run the nine desktop suites. The exact commands are in `packages/daemon/docs/embedded-assistant-host.md`. After the baseline, run the Step 1 and Step 2 suites and gates in order. Red and green results are both pending.

# HA-D2
Implemented steps 3–5 on Jini’s `codex/host-agui-1128` branch. Wrote the tests before the production changes. No Tovu files changed, and no files were deleted.

**Step 3 — Per-run overlays · Jini +4/−2**

Changed `packages/daemon/src/agent-executor/{contracts,launch}.ts`. Explicit overlays use the existing delivery path. An omitted overlay uses the augmenter, and `''` suppresses it without changing resume or filesystem-notice behavior. No Section E bug in this step.

- `launch-defaults-and-staging.test.ts` — “delivers separate per-run overlays when the second start overtakes the first”, “uses the augmenter if the per-run overlay is omitted”, and “suppresses the augmenter for an explicitly empty per-run overlay”.
- `agent-executor.test.ts` — “ACP: the per-run overlay replaces the fallback on a new session but is not replayed on resume”.

**Step 4 — In-memory catalog · Jini +33/−0**

Added `packages/registry/src/tool-catalog-builder/memory.ts` and updated that directory’s `index.ts`. The backend uses the existing builder and preserves substring scoring and registration-order ties. No Section E bug in this step.

- `memory.test.ts` — “ranks case-insensitive substring matches, keeping registration order for ties”, “uses the injected source and authored text, with the full schema on describe only”, and “the backing store keeps builds independent and does not return schemas on its own search surface”.

**Step 5 — JSON conversation store · Jini +160/−0**

Added `packages/daemon/src/host/{conversation-store.ts,store/json.ts}` and updated `packages/daemon/package.json` to export `./host/store/json`. The store reads the existing JSON format without migration. Fixed the Section E data-loss bug by refusing mutations on an unreadable file while still allowing creation when the file is missing. The host boot and shutdown bugs remain in step 6.

- `json-conversation-store.test.ts` — “refuses $name on an unreadable file without replacing its bytes” for create, rename, remove, save, and audit append.
- The same file covers “titles from the first user line, capped at 60 characters, and ignores blank or assistant messages”, “creates, renames, lists newest first, and removes under the file lock”, “upserts messages in place, preserves the first title, and refuses writes to a missing conversation”, and “a missing, unreadable, null or wrongly-shaped file lists no conversations or gaps”.
- It also covers “drops undecodable gaps, replaces revisions newest-first, and bounds the list to 1–200 with default 100”, “an audit append retains only the latest 1,000 rows on disk”, “reopens existing JSON on disk and preserves legacy keys, message fields and a manual title”, and “audit revisions survive transcript writes and deleting the conversation”.

**Production LOC** — Jini +197/−2, including the export manifest. Tovu +0/−0.

**Cloud verification** — On Node 24, start with `pnpm install --frozen-lockfile` and `pnpm -r run build` so sibling package exports resolve. Then run the two daemon overlay suites, the registry memory suite and full registry tests, and the daemon JSON store suite. Follow with daemon typecheck/build and the repository guard, complexity, and size checks. No tests, builds, typechecks, lint, installs, network operations, or Git mutations were run here, so red and green results remain unverified.

# HA-D3
Implemented step 6 on `codex/host-agui-1128`. Jini now exposes `@jini-ai/daemon/host`, using the shared run services and existing bridge routes. Tovu and its JSON chat history were untouched.

**Files**  
Added `packages/daemon/src/host/{index,ports,bridge,turn,tool-gaps,shutdown}.ts`, `host/__tests__/{host,bridge,shutdown}.test.ts`, `host/__tests__/fixture.ts`, and `agent-executor/__tests__/acp-subprocess-fixture.ts`. Changed `packages/daemon/package.json`, `src/run-services.ts`, and `src/agent-executor/__tests__/agent-executor-acp.integration.test.ts` to reuse the ACP fixture. No files deleted.

**Tests written**

- `host.test.ts`
  - Boots on fake ports and reuses one executor for two providers with fresh policy and approved options
  - Lets only the injected owner read the audit, through the actual tool executor
  - Persists redacted audit metadata with scope, provider and chat identity before closing
  - Reports an audit write failure without failing the turn
  - Terminalizes a created run when audit subscription fails, without dispatch or a mintable bearer
  - Revokes a failed start even while its fallback terminal write is blocked and after it fails
  - Publishes a safe start failure and finishes even if publishing the error fails
  - Preserves the one successful terminal outcome committed before rejection or during recovery
  - Fails an unknown provider through the real executor and revokes its scope
  - Delivers the run-bound MCP launch to the existing real ACP subprocess fixture
- `bridge.test.ts`
  - Authenticates before JSON parsing, preserves same-origin checks, and exposes only the bridge routes
  - Binds the matched delegated route to its bearer, keeps concurrent run scopes separate, and revokes on terminal
- `shutdown.test.ts`
  - Leaves failed bind cleanup with the app and never builds an executor
  - Releases the bound listener after executor construction throws, preserving the original error
  - Releases a listener that returns an invalid MCP origin
  - Cancels and revokes a live run, drains its audit, and closes one listener across double-close
  - Does not admit a turn after late signals, policy, or connector preflight
  - Terminalizes a run whose durable start completes after close seals admission
  - Releases the listener and reports once on a terminal drain deadline, even when close also rejects
  - Reports a listener close failure even when there are no live runs
  - Does not lose an admitted run when the durable append reenters close
  - Does not dispatch after close cancels a run whose audit replay is pending

**Section E**  
Handled the step 6 failures: audit subscription leaving a run live, executor construction leaking a bound listener, shutdown failing to cancel or report, and failed terminal persistence leaving credentials valid. A pending app-owned replay cannot be forcibly interrupted through the existing lifecycle API. Close stops audit observation and releases the subscription handle when it arrives.

**Production LOC** — Jini `+635 / -3` (net `+632`). Tovu `+0 / -0`.

**Cloud verifier** — With dependencies built under Node 24, run the focused suites first:

```sh
pnpm --filter @jini-ai/daemon exec vitest run src/host/__tests__/host.test.ts src/host/__tests__/bridge.test.ts src/host/__tests__/shutdown.test.ts src/agent-executor/__tests__/agent-executor-acp.integration.test.ts
```

Then run the daemon build, `pnpm guard`, `pnpm check:complexity`, and `pnpm check:size`. No tests, builds, typecheck, lint, installs, network calls, or git writes were run in this dispatch.

# HA-D4
Implemented steps 7 and 8. Tovu’s desktop chat now composes the Jini host and shares one store at the existing `desktop-chat-conversations.json` path. Shipping boot still uses the stubs. The renderer and site assistant are untouched.

### Step 7 · Jini package surface

- Added `.changeset/embedded-assistant-host.md` and `packages/daemon/src/__tests__/package-surface.test.ts`. Updated only the daemon and registry API baselines. The standalone server API was unchanged.
- Tests written in `package-surface.test.ts` — “built host, JSON store, and catalog exports load without framework or product dependencies” and “built daemon run services authorize and execute a tool without a consumer core registry.”
- No Section E production fixes in this step. Production LOC **+0 / −0**.

### Step 8 · Tovu cutover

- Added `desktop-agent-express.ts`, `desktop-agent-runtime.ts`, `desktop-agent-turn-policy.ts`, and the Express and turn-policy test files.
- Updated `desktop-chat-main.ts`, `workspace-chat-ipc.ts`, `contracts/workspace-conversations.ts`, the website’s shared `daemon-origin-policy.ts`, and the desktop manifest and lockfile. The root already declares the required package ranges. Reused the existing origin configuration without editing env debt or guards.
- Deleted `desktop-agent.ts`, `workspace-conversation-store.ts`, and `workspace-conversation-gaps.test.ts`. Jini already holds the audit-revision test.
- Tests written or revised:
  - `desktop-agent-turn-policy.test.ts` — “the same owner settings project per-provider connector consent and login env,” plus the ported settings, hosted-mode, login, prompt, and Claude argument cases.
  - `desktop-chat-main.test.ts` — “a rejected host boot is reported once, redacted, and stays offline,” plus the revised shared-store, tool-wiring, and tracked-site cases.
  - `workspace-chat-ipc.test.ts` — “daemon readiness stays false during startup, then becomes true after bind” and “start forwards allowed turn fields, does not forward renderer paths, and attaches before returning.”
  - `desktop-agent.test.ts` — “the bound desktop host executes a scoped tool through real Express, then retires its bearer.”
  - `desktop-agent-express.test.ts` — authentication before JSON parsing and the 4 MiB cap, bound same-origin policy, and listener release after an expired deadline.
  - `desktop-agent-runtime.test.ts` — one bound runtime, shared inventory, Antigravity connector consent before dispatch, and the real installer’s credential-free write under `HOME`.
  - `workspace-conversation-store.test.ts` — legacy transcript and audit reopen at the same path, and no overwrite on an unreadable file.
- Section E — fixed missing provider IDs in permission projection and raw boot logging with false-online readiness. Adopted Jini’s matched-route binding, unreadable-file protection, and lifecycle cleanup. Renderer paths no longer become grants. Sender admission, subscription ownership, and opt-in activation remain Step 9.
- Production LOC **+436 / −758** in Tovu, net **−322**. No Jini production edits in this step.

### Cloud verifier first

Use Node 24. Build Jini’s daemon and registry dependency closure first, then run `packages/daemon/src/__tests__/package-surface.test.ts` and check the affected API baselines against built output. In Tovu, install from the root and desktop lockfiles, run `JINI_PACKAGES_DIR=<jini-checkout>/packages npm run link:jini`, and build `packages/contracts` before the focused desktop suites, typecheck, and gates. Run the no-linked release-input check separately on an unlinked tree.

No tests, builds, typecheck, lint, installs, network, publish, release workflow, commits, pushes, or checkouts were run.

# HA-D5
**Step 9 implemented.** `TOVU_DESKTOP_EMBEDDED_CHAT=1` enables one app-wide host in sites-home mode. It’s off by default and never activates in attach or own-server mode. Attachment save remains stubbed. The renderer, site assistant, and existing JSON chat history are unchanged.

**Files.** Changed `apps/desktop/package.json` and, under `apps/desktop/src`, `workspace-chat-ipc.ts`, `desktop-chat-main.ts`, `runner-ipc-stubs.ts`, `main/index.ts`, and `main/boot/boot-sequence.ts`. The desktop opt-in is declared in the website boot env schema. Added `apps/desktop/scripts/smoke-packaged-embedded-chat.ts` and `scripts/fixtures/embedded-chat-claude.mjs`. No files deleted.

**Tests added or strengthened** under `apps/desktop/src` unless noted:

- `workspace-chat-ipc.test.ts` — “every workspace invoke refuses a foreign top frame and an absent or nested shell frame”; “only the owning sender can detach; neither sender can replace an active subscription”; “detach during stream setup releases the late handle and cannot drop a replacement”; “invalid subscription IDs are refused before starting a turn or opening a stream”; “a shell that loses admission during boot cannot launch its queued turn”; “a live stream stops pushing after its sender loses admission”; “start forwards allowed turn fields, does not forward renderer paths, and attaches before returning.”
- `desktop-chat-main.test.ts` — “a rejected host boot is reported once, redacted, and stays offline” now also requires safe offline errors from all run invokes.
- `main-agent-runtime-wiring.test.ts` — “main binds chat to the exact live sites-home window and its loaded shell page”; “quit waits for owned runtime disposal even without sites and disposes once across repeated quits”; “a rejected host boot or failed close does not skip disposing the native runtime.”
- `main/boot/boot-sequence.test.ts` — “sites home registers everything in order, installs the menu, then opens its one window”; “sites home only claims real chat on explicit opt-in and does so once before the window”; “attach and own-server never enter the sites-home chat selection.”
- `runner-ipc-stubs.test.ts` — “embedded chat leaves only the unimplemented attachment save stub.” Updated the existing `desktop-agent.test.ts`, `desktop-agent-runtime.test.ts`, `main-shutdown-wiring.test.ts`, and website `env-schema.test.ts` fixtures or expectations.

**Section E.** Closed the sender-admission and subscription-ownership gaps, including late stream cleanup. Strengthened the existing no-path-forwarding and redacted boot-failure coverage. Failed boots stay offline without exposing the raw exception to the renderer.

**Production LOC, Step 9 only.** Tovu **+243 / −142** (net +101), excluding tests and smoke fixtures. Jini **+0 / −0**.

**Cloud verifier first.** Build and link the approved Jini packages without publishing, then build `packages/contracts`. On Node 24, run the focused desktop tests above with the plan’s `--experimental-test-module-mocks --import ./scripts/resolve-ts-ext.ts --test` invocation, followed by desktop `npm run typecheck && npm run gates` and the website env-schema test. On a packaged macOS build, run the existing ASAR and staged-closure checks, then `npm run smoke:packaged-embedded-chat -- --platform-dir release` and the separate `smoke:packaged-chat` site gate. The new smoke checks that two live runs share one host, all three bridge routes work, and quit drains the host.

No tests, builds, typechecks, lint, installs, network operations, commits, pushes, or checkouts were run.


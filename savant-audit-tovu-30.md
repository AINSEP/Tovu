# Audit 30 — Parked daemon's expected 503s are recorded as incidents

- **Kind:** audit / report only. No source file was edited.
- **Item base:** notes say main @ `95f5e14dd3`. This checkout is `3fe0e918c5`
  (`chore(release): Tovu Desktop 0.1.43`), and `95f5e14dd3` is an ancestor of it. Every line number
  below is from **this** checkout, which is the final source state the audit scope asks for.
- **Audit scope:** `apps/**` only, per root `AGENTS.md`. `development/open-bugs.md` and
  `packages/contracts/**` were read only as reported evidence / exit-code constants, not audited.
- **Bootstrap note:** `AI-Dev-Shop/` does not exist in this checkout. `CLAUDE.md` says a dispatched
  task skips it; this is a dispatched task, so I followed the root `AGENTS.md` and `CLAUDE.md` only.
- **Related in-flight branches (read, not modified):** `origin/fix/s3-stream-503-noise`
  (`a1314d559b`, 2026-12-13, based on `571fb5bc47`, **not merged at HEAD**) and
  `origin/fix/u-update` / `origin/fix/u-bundle` (`43006a1b78`, a one-line subset of the same idea).
- **Owner rule for this session:** no test suites, builds, type checks or linters were run. Every
  claim below is from reading code and git objects.

---

## 1. Verdict

The "16 incident ids in one session" are real incidents, but they are **not** failures: each one is
the website proxy's request tracker turning an ordinary `503` answer from a parked (or just-woken)
agent daemon into a status-only incident, because the response was relayed without the terminal
marker that tells the tracker "this 503 is owned and expected".

The parked daemon itself mints **none** of them. `fix/s3-stream-503-noise` already covers exactly
the two passive `GET /api/frontend-sessions/stream` paths (cold branch and relayed upstream 503). It
does **not** cover the run routes, the run-events stream, the frontend-session request/response
routes, activation, the AG-UI start/subscribe paths, or the known-IPC-refusal branch. A single
central check in `relayResponse` plus the already-written cold-branch one-liner would remove most
of the remaining noise without touching any real-failure path.

---

## 2. Reported evidence

- `development/open-bugs.md:243-244` — `## 2026-12-10 — Parked daemon's expected 503s logged as
  incidents`; discovery: stress run 2, R2-BUG-7 (16 incident ids in one session); status OPEN.
  (It also mentions an all-zero `ERR-0000-0000-0000-0000` id for the charts-recharts re-attach —
  that is the *opposite* symptom, an incident that was never recorded, and is a different bug.)
- `development/open-bugs.md:1565` — 2026-12-12: three 503s on `GET /api/frontend-sessions/stream`
  before activation recovered; the draft-tab answer was verified `AGENT_DAEMON_PARKED`; incident
  ids `ERR-3240-2A78-0657-4D6A`, `ERR-87DC-0637-8543-A1FB`, `ERR-024B-343B-FD88-D010`; "The
  Website-owned cold branch sends the expected 503 without the terminal marker, so the request
  tracker generates a status-only incident. A daemon-side branch can emit the same code."
- `development/open-bugs.md:1600` — 2026-12-13: `GET /api/frontend-sessions/stream` logs 503
  incidents on all three desktop sites (6 more ids); "should be a quiet reconnect, not an error".

The 3-ids-for-3-503s example at `:1565` is the strongest evidence for the mechanism: **one
unmarked 503 response = one incident**.

---

## 3. Where the parked 503s come from

### 3.1 The daemon's own park boundary

| Evidence | What it does |
|---|---|
| `apps/website/src/server/inbound/assistant/agent-daemon-idle-park.ts:43-53` | `park()`: sets `stopped`, writes `event: parked\ndata: {"type":"parked"}` to every open passive stream and ends it, then exits with `AGENT_DAEMON_EXIT_CODE.IDLE_PARK`. |
| `agent-daemon-idle-park.ts:55-62` | After park, **every** new request gets `503 { error: "the agent daemon is parked", code: "AGENT_DAEMON_PARKED" }` with `Connection: close`, `x-tovu-daemon-parked: 1`, `x-tovu-daemon-pid`. |
| `agent-daemon-idle-park.ts:23-25` | Passive streams = `GET /api/frontend-sessions/stream` and `GET /api/runs/:id/events`. They are ended by `park()`, never kept alive. |
| `apps/website/src/server/inbound/assistant/agent-daemon-scope-http.ts:126` | `app.use(idlePark.middleware)` is mounted in `mountIntake`, **before every scope route** (`:120-142`, `:199-219`). |
| `packages/contracts/src/daemon-exit-codes.ts:16` | `IDLE_PARK: 88`. |
| `apps/website/src/server/runtime/lifecycle/daemon-supervisor.ts:193-198` | `parkedExitCodes: [AGENT_DAEMON_EXIT_CODE.IDLE_PARK]` — a park is deliberate, so the supervisor's failure reporter is not invoked. |
| `daemon-supervisor.ts:774-776` | The park is logged as `agent daemon ... parked after idle`, not as an unexpected exit. |

**Verified non-finding:** the daemon process does not record an incident for its own parked 503.
`agent-daemon-server.ts` installs no request tracking, and the scope app's route errors use
`NO_OPERATION_TRACKING` (`agent-daemon-scope-http.ts:105-108`). The parked 503 is a plain Express
response. Every incident in the bug reports is minted in the **website proxy process**.

### 3.2 Where the website turns a 5xx into an incident

| Evidence | Role |
|---|---|
| `apps/website/src/server/runtime/composition/http-app/public-middleware.ts:55` (from `app.ts:459`) | `applyRequestTracking` is installed app-wide, including every assistant proxy route. |
| `apps/website/src/server/inbound/shared/observability-middleware.ts:83-103` | Opens the `http.request` span and registers `res.once("finish")`. |
| `observability-middleware.ts:41-56` | `reportServerError`: **if `res.statusCode >= 500` and there is no `res.locals.terminalResponse`**, it builds an `HTTP <status> from <method> <route>` marker and records it at `:52` (tracker fallback) or `:55` (`reportServerFailure`, which mints the `ERR-…` id through the site reporter). |
| `observability-middleware.ts:66` | The call from the finish observer. |
| `apps/website/src/server/inbound/shared/request-admissions.ts:49-55` | `markTerminalResponse` is the **only** suppression: it sets `res.locals.terminalResponse`. Its own doc: "Only a boundary that owns the actual response may suppress the status-only incident." |
| `apps/website/src/server/runtime/composition/app.ts:427-438` | The site reporter that mints the `ERR-…` ids. |

So the classification rule is entirely local to the boundary that writes/relays the response: a 503
is "expected" only if that boundary marks it terminal (or records its own incident first).

---

## 4. Trace: every 503 a parked daemon produces → the line that records it

Legend: **record line** = the line that creates the incident. "s3?" = does
`origin/fix/s3-stream-503-noise` (`a1314d559b`) already address this row?

### 4.1 Stream routes

**T1. `GET /api/frontend-sessions/stream`, daemon not ready (cold / parked).**
`assistant.ts:652-655` → `parkColdFrontendStream` (`assistant-daemon-client.ts:478-485`) writes 503
at `:483` with no `markTerminalResponse`. Record: `observability-middleware.ts:42` → `:55`.
**s3? YES** (adds `respondPassiveStreamUnavailable`: terminal marker, `Retry-After: 2`, plain
body, one quiet line). `fix/u-update`'s `43006a1b78` covers only the marker half.

**T2. `GET /api/frontend-sessions/stream`, daemon was ready and parks mid-request.**
`assistant.ts:654` `proxyPassthrough(..., { passive: true })` → `fetchAgentDaemon`
(`assistant-daemon-client.ts:280-290`) → park recovery (`daemon-demand-fetch.ts:12-16`) with
`passive: true` returns the park 503 unchanged (pinned by
`runtime/lifecycle/__tests__/daemon-demand-fetch.unit.test.ts:33-57`) → `relayResponse`
(`assistant.ts:110-132`) copies only status and content-type. Record: `observability-middleware.ts:42`
→ `:55`. **s3? YES** (passive 503 is replaced by the quiet terminal response).

**T3. `GET /api/runs/:runId/events` through the proxy.**
`assistant.ts:585` → `proxyPassthrough` (not passive) → wake + park recovery; a second park 503 is
relayed by `relayResponse`. Record: `observability-middleware.ts:42` → `:55`. **s3? NO.**

**T4. AG-UI run-events subscribe.**
`assistant-ag-ui.ts:439-448` → `fetchAgentDaemonEventStream` (`assistant-daemon-client.ts:429-453`,
raw `node:http`, no park recovery). A 503 status is converted at `assistant-ag-ui.ts:442-445` into
an unmarked **502 `BAD_GATEWAY`**, masking the parked answer as a gateway fault. Record:
`observability-middleware.ts:42` → `:55`. **s3? NO.**

**T5. Parked SSE frame path (no incident).** When a stream is open at park time,
`agent-daemon-idle-park.ts:45-50` writes the `parked` event and ends it with a 200. No incident.
The incidents come from the **reconnects** that follow (T1/T2), which matches the reported
3-ids-for-3-503s pattern.

### 4.2 Frontend-session routes

**T6. `POST /api/frontend-sessions/activate`.**
`assistant.ts:646-648` → `activateFrontendDaemon` (`:190-204`): `fetchAgentDaemon` on
`GET /api/active`; if the final answer is non-ok (a parked 503 after the one replay), `:198-199`
writes `503 FRONTEND_ACTIVATION_FAILED` with no terminal marker. Record:
`observability-middleware.ts:42` → `:55`. **s3? NO.**

**T7. `POST /api/frontend-sessions/request` and `POST /api/frontend-sessions/:sessionId/responses`.**
`assistant.ts:649-658` → `proxyPassthrough` → wake + park recovery; final parked 503 relayed by
`relayResponse`. Record: `observability-middleware.ts:42` → `:55`. **s3? NO.**

### 4.3 Run routes (and the AG-UI run route)

**T8. `POST /api/runs`, `GET /api/runs`, `GET /api/runs/:runId`, `POST /api/runs/:runId/messages`,
`POST /api/runs/:runId/cancel` (non-durable fallback).**
`assistant.ts:569-591` → `proxyRunStart` (`:138-163`, relay at `:162`) or `proxyPassthrough`
(`:181-185`); final parked 503 relayed. Record: `observability-middleware.ts:42` → `:55`.
**s3? NO.**

**T9. AG-UI run start (`POST /api/admin/v1/assistant/ag-ui-run`).**
`assistant-ag-ui.ts:646-648` → `startDaemonRun` (`:362-383`) → a 503 goes to `refuseDaemonStart`
(`:414-429`). `AGENT_DAEMON_PARKED` is not in `EXPECTED_START_REFUSALS` (`:385-388`), so it mints an
incident at `:424-426` and marks it terminal at `:427` (the client sees an error id). **s3? NO.**

### 4.4 Other proxy routes

**T10. `POST /api/attachments` (upload).** `assistant.ts:527-552`: `awaitDaemonForResponse`, then a
direct `daemonFetch` (bypassing `fetchAgentDaemon`) and `relayResponse` at `:551`. A parked 503 is
relayed. Record: `observability-middleware.ts:42` → `:55`. **s3? NO.**

**T11. `/api/tools/*`, MCP-UI tool calls, A2UI actions.** `proxyPassthrough` → relayed parked 503.
Record: `observability-middleware.ts:42` → `:55`. **s3? NO.**

**T12. `/api/agents`, `/api/agents/rescan`.** Normally answered from the local inventory (200) and
does not reach the daemon; `respondWithEnrichedAgentList` (`assistant.ts:321-334`) only 503s when
the inventory is unconfigured (`:327`, a real config fault) or through the known-failed latch
(`:325`). **s3? NO, and no change is needed.**

**T13. Run finalizer daemon client (internal, no browser response).**
`run-daemon-http-client.ts:75-89` (`launch`) uses park recovery and then throws
`continuation rejected (<status>)` on a final 503; `:145-148` (`openEvents`) returns the raw
response, 503 included, to Jini's finalizer. No HTTP incident is minted at this boundary; the
finalizer's own handling of a 503 is in the Jini chat package and was not inspected.
**s3? NO (out of its scope).**

### 4.5 The paths that must keep recording (the "real wake failure")

**T14. `ensureReady` rejects with an unknown error.** `assistant-daemon-client.ts:456-471`:
`respondDaemonNotReady` records at `:467` and marks terminal at `:468` (pinned by
`assistant-daemon-client.unit.test.ts:572-600`). **Preserve.**

**T15. Known-failed latch.** `assistant-daemon-client.ts:169-195`: one latched incident per
lifecycle entry per reporter (`:182-184`, marker `:185`). **Preserve.**

**T16. Supervisor give-up / crash loop.** `daemon-supervisor.ts:188-191` `failureReporter.record`.
**Preserve.**

### 4.6 One contradictory row

**T17. Known IPC refusal from `ensureReady`.** `assistant-daemon-client.ts:463-471`: when the
error carries one of the `KNOWN_IPC_REFUSALS` messages (`:139-147`, e.g. "The site is still
starting…", "The assistant service is shutting down…"), the code deliberately skips
`recordReadinessFailure` (`:467`) and therefore does not call `markTerminalResponse` (`:468`) — but
it still writes a 503 at `:469`. The request tracker then records the status-only incident anyway
(`observability-middleware.ts:42` → `:55`). The function's own intent (no incident, no error id
shown to the user) is defeated by the missing marker. **s3? NO.**

---

## 5. Findings

| # | Severity | Finding |
|---|---|---|
| F1 | **MEDIUM** (root) | A parked daemon's 503 relayed by `relayResponse` (`assistant.ts:110-132`) is always recorded as a status-only incident (`observability-middleware.ts:42-55`). This one gap covers T3, T7, T8, T10, T11 and contributes to the 16 ids. The proxy knows the response is a park refusal (`x-tovu-daemon-parked` header) but drops that knowledge before the tracker sees it. |
| F2 | **MEDIUM** | Cold frontend stream 503 (`assistant-daemon-client.ts:483`) is unmarked (T1). Already diagnosed at `open-bugs.md:1565`; covered by s3 and partially by `43006a1b78`. |
| F3 | **MEDIUM** | Passive frontend stream relayed park 503 (T2). Covered by s3 only. |
| F4 | **MEDIUM** | AG-UI events subscribe converts a parked 503 into an unmarked 502 (`assistant-ag-ui.ts:442-445`, T4) — the incident then blames a gateway fault instead of a park. |
| F5 | **LOW-MEDIUM** | Known IPC refusals write an unmarked 503, so the incident the code tried to avoid is created by the tracker fallback anyway (T17). Either mark it, or mint a proper incident with an id the user can see. |
| F6 | **LOW** | Activation writes an unmarked `FRONTEND_ACTIVATION_FAILED` 503 from the upstream status (`assistant.ts:198-199`, T6). If the daemon is still parked after the one replay, the browser retry is expected and this is noise; if activation genuinely failed, it should be a recorded incident. Today it is an unmarked one either way. |
| F7 | **LOW** | AG-UI run start treats a parked 503 as an unrecognized refusal and mints an incident (`assistant-ag-ui.ts:424-427`, T9). Defensible for a real start failure; noisy for a park race. |
| F8 | **LOW, unverified** | The finalizer's `launch` throws on a post-replay 503 (`run-daemon-http-client.ts:87`) and `openEvents` hands a 503 to Jini's finalizer (`:145-148`). Whether that becomes another incident is inside `@jini-ai/chat`, which is not in this checkout. |

**Non-findings (verified):** the daemon mints no incident for its parked 503 (§3.1); the parked SSE
frame path is incident-free (§4.1 T5); real wake failures are recorded (§4.5).

---

## 6. Does `fix/s3-stream-503-noise` already cover it?

**No, not beyond the frontend stream.** `a1314d559b` changes only
`assistant-daemon-client.ts` (+ its two tests): it covers **T1 and T2** and nothing else.
T3, T4, T6-T11, T13 and T17 are untouched. It also does not carry the parked header through the
`node:http` events path, so T4 cannot be classified by it.
One nuance: s3's passive branch classifies **every** passive 503, not only an identified park
refusal. For a reconnect-driven SSE stream that is probably acceptable (the span stays, the browser
retries), but a plain daemon 503 on that stream would also stop producing an incident.

Two practical notes for whoever lands it:

- The branch is based on `571fb5bc47` and is not merged at HEAD. The only drift in that file at HEAD
  is `closeAssistantChat` (`assistant-daemon-client.ts:55-64`, 10 added lines), while s3's hunks
  touch the regions now at `:135` (`daemonUnreachableSince`), `:280-290` (`fetchAgentDaemon`) and
  `:478-485` (`parkColdFrontendStream`), so it should rebase cleanly, but its tests were not run
  here (owner rule).
- `fix/u-update`'s `43006a1b78` already contains the one-line `markTerminalResponse` for T1; s3
  supersedes it with the quiet body and `Retry-After`.

---

## 7. Fix plan — smallest change, independent units

The principle: an identified **park refusal** (`503` + `x-tovu-daemon-parked: 1`) is an expected
"parked, waking" answer and must own its response. Anything else (502, 500, a plain 503, a
readiness rejection, the known-failed latch) keeps recording. Do **not** suppress by status alone:
503 is also used for real faults (`COMPONENT_CATALOG_UNAVAILABLE` at `assistant-tool-exec.ts:233`,
site restart at `site-idle-park.ts:30`, scope closed at `agent-daemon-scope-http.ts:122`).

**U1 (core, smallest single win).** In `assistant.ts` `relayResponse` (`:110-132`), before writing
the status: if the upstream response is 503 with `x-tovu-daemon-parked: 1`, call
`markTerminalResponse({ res })`. Put the predicate in `assistant-daemon-client.ts` next to
`parkColdFrontendStream` so U2/U6 reuse it. Covers T3, T7, T8, T10, T11 (and T2's incident half)
with one change, keeps the 503 status, body and HTTP span. Test: an Express app with
`applyRequestTracking` + real reporter (style of
`apps/website/src/server/inbound/shared/__tests__/observability-error-report.test.ts:362`):
parked 503 relayed → 0 reports and a 503 span; plain 503 relayed → 1 report.

**U2 (one line).** `assistant.ts:198-199`: if the upstream answer is a park refusal, mark the
response terminal before writing `FRONTEND_ACTIVATION_FAILED` (T6). If activation failures should
stay loud, record one instead of leaving it unmarked; that is a product call.

**U3 (cold stream, one line).** `parkColdFrontendStream` (`assistant-daemon-client.ts:478-485`):
`markTerminalResponse({ res })` before the 503 (T1). Prefer s3's version (quiet body +
`Retry-After`) if it lands; otherwise this one line is enough to stop the incident.

**U4 (passive relay, s3).** Keep s3's `respondPassiveStreamUnavailable` for passive upstream 503s
(T2). With U1 this is mostly UX (quiet body, `Retry-After`, one log line), not incident control.

**U5 (events subscribe).** `requestDaemonEventStream` (`assistant-daemon-client.ts:356-383`)
currently returns only `{ statusCode, body }`. Return the response headers too, and in
`subscribeToDaemonEvents` (`assistant-ag-ui.ts:439-448`) treat an identified park refusal as an
expected terminal 503 (marker + `Retry-After`) instead of the unmarked 502 (T4). Everything else
keeps the 502.

**U6 (known refusal).** `assistant-daemon-client.ts:467-469`: when `refusal` is defined, call
`markTerminalResponse({ res })` (T17), matching the existing deliberate no-incident decision. If
the owner wants configuration refusals (wrong site key, wrong directory) to stay loud, move those
messages out of `KNOWN_IPC_REFUSALS` and give them real incident ids rather than status-only ones.

**U7 (AG-UI start, optional).** `assistant-ag-ui.ts:414-429`: classify an identified park refusal
(or `AGENT_DAEMON_PARKED`) as waitable and answer 503 with `Retry-After` + terminal marker, instead
of minting an incident (T9). Keep unrecognized refusals exactly as they are.

**U8 (optional, unverified).** `run-daemon-http-client.ts:75-89` / `:145-148`: decide whether a
post-replay park refusal on `launch`/`openEvents` is retryable. Only after confirming Jini's
finalizer behaviour (T13/F8).

Ordering: U1 and U3 are the minimal pair that removes the bulk of the noise; U2, U5-U7 are
independent follow-ups. Each unit needs its own failing-first test in the repo's existing style
(fake `res`/`Response` doubles in `assistant-daemon-client.unit.test.ts`, real-tracker tests in
`observability-error-report.test.ts`).

---

## 8. What I could not verify

- **Jini's `daemon-park-recovery` source** is not in this checkout (`node_modules` is absent). Its
  contract was read from Tovu's own tests (`daemon-demand-fetch.unit.test.ts:9-57`,
  `assistant-daemon-client.unit.test.ts:135-160`) and the Tovu binding
  (`daemon-demand-fetch.ts:12-16`). What happens when `ensureReady` **rejects** inside it (does the
  rejection surface as a 503 or as the proxy's 502?) is unverified.
- **Jini's run finalizer handling of a 503 from `openEvents`** (`@jini-ai/chat`) is unverified
  (T13/F8).
- **Which routes produced the exact 16 ids** in stress run 2 cannot be reconstructed from the
  notes. The one-incident-per-unmarked-503 mechanism is certain from the 3-id example at
  `open-bugs.md:1565`.
- **s3's tests were not run** (owner rule: no test suites tonight), so "s3 fixes T1/T2" is a
  code-read conclusion, not a green run.
- Whether known IPC refusals (`KNOWN_IPC_REFUSALS`) should be incident-free or loud is a product
  decision for the owner (U6).

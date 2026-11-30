# T02: repeated desktop memory evidence

Acceptance contract: extend the existing attach-only desktop sampler with bounded, sequential
readings during one operator-prepared workload. Keep the single-reading command compatible.
Record natural memory without GC or any target lifecycle operation. Summarize baseline, sampled
peak, final reading and net growth for the unique process union and each family. A missing reading,
changed primary metric or sampler failure invalidates the summary; retain individual readings.
Any observed budget breach must survive later recovery. These are sampled peaks, not allocation
peaks or proof of a leak. No performance fix or new budget is selected from synthetic evidence.

Pattern: Tovu's existing `measureDesktop` owns process attribution and delegates OS reads to Jini.
A runner-only orchestrator receives that sampler plus clock/sleep ports. It has no Electron,
inspector, filesystem or process-control dependencies. No new production runtime module is needed.

## Cloud procedure

1. Run on a quiet machine with a packaged Tovu build and disposable sites. Record the app version,
   build SHA, Electron version, OS/architecture, physical RAM, site count and workload start/end
   times alongside the JSON. The sampler attaches to supplied PIDs; it cannot certify packaging.
2. Prepare at least three sites with the real default workspace IDs. Open long chats in each and
   identify the app, detached site servers, shared daemon, CLI children and MCP helpers. Use the
   manifest schema documented in `measure-site-memory.mjs`: `groups` names each site's root PIDs
   and the app root; `processes` assigns every PID a `family` and a measured `budgetMiB`. Never
   put credentials or command lines in the manifest. Planning targets are advisory, not budgets.
3. Run the existing one-shot command first to discover unclassified descendants. Resolve every
   missing PID/family/budget before attempting comparable series. Include `shell-renderer` and
   `site-guest` families so renderer growth is distinct from server growth. Budgets belong to
   the supplied workload; do not infer them from the illustrative numbers in the script header.
4. Collect a quiet baseline, a chatting series, then an idle-after-use series with the same
   site count, loaded transcripts and process metadata. For example:

   ```sh
   node development/scripts/measure-site-memory.mjs --mode desktop --attach desktop.json --workload chatting --samples 120 --interval-seconds 10 > desktop-chatting.json
   node development/scripts/measure-site-memory.mjs --mode desktop --attach desktop.json --workload idle-after-use --samples 120 --interval-seconds 10 > desktop-idle-after-use.json
   ```

5. Preserve the exit status and JSON, including failed series. Missing metadata, unreadable memory,
   process churn within a read, a changed metric/family set or a native sampler exception gives
   `complete: false` and `summary: null`. Any budget breach observed in the series keeps
   `withinBudgets: false`, even after memory recovers. Both conditions exit 1. If helpers restart,
   refresh the manifest and restart the series; do not splice incomparable runs together.
6. Run `apps/desktop/scripts/measure-partition-cache/packaged-entry.ts` through its existing
   packaged probe procedure separately. Correlate its occupancy/survival evidence with the
   workload; memory readings alone cannot establish cache pressure or a safe cache cap.

Without `--samples`, the command retains its existing one-shot output. Series accept 2–360
samples, 1–60 seconds between completed reads, and at most one hour of requested waits. Native
sampling time is additional. `startedAtMs` / `finishedAtMs` are relative to a monotonic runner
clock. Reads never overlap; no forced GC, launch, install, compile, cache clear or shutdown occurs.

The JSON retains full per-PID readings (including labelled RSS diagnostics) in `samples`.
`summary.total` and `summary.families` each contain `baselineBytes`, `peakBytes`, `finalBytes`
and `growthBytes` (final minus baseline). The total counts each PID once even across overlapping
app/site groups. Family peaks may occur at different times, so summing them is not a total peak.

## Synthetic checkpoint and transcript evidence

Acceptance contract: keep the existing real-finalizer/SQLite long-turn workload and add UTF-8
sizes of persisted content and serialized events, actual checkpoint/settlement update counts,
logical write amplification, and memory observations after writes. Exclude warmup, refused
updates and rolled-back updates. Keep payload contents out of the artifact. An accepted no-op
checkpoint contributes no bytes. No production cadence or performance budget changes.

Pattern: a TEMP trigger on the disposable workload database records only scalar column lengths.
The real ledger receives its original arguments/options, including checkpoint receipts. After
each checkpoint/settlement call, the existing natural memory sampler supplies RSS/heap readings
and the probe drains new scalar rows. This works with today's published Jini without a new hook.
It also measures a SQL-spliced event column's resulting size without parsing it in JavaScript.
No trigger or migration is installed on a real site's database.

On the same quiet macOS host, run this separately from the packaged series (never concurrently):

```sh
node development/scripts/measure-site-memory.mjs --site ./sites/disposable-profile --mode compiled --workload chatting > server-long-turn.json
```

The existing harness copies the supplied site, transpiles a temporary server, runs ~20 minutes
of deterministic traffic, then shuts down and removes its temporary files. Preserve build SHA,
runtime, OS, timestamps, exit status and JSON alongside the packaged series. This synthetic
server run is comparative evidence; it does not certify packaged renderer or multi-site behavior.

`chatTurn.writeEvidence` contains:

| Field | Meaning |
| --- | --- |
| `unit`, `basis` | `utf8-bytes`, `logical-persisted-projection` |
| `checkpoint`, `settlement`, `total` | Actual row update counts, cumulative `contentBytes`, `eventsBytes`, and their sum `projectionBytes` |
| `final` | Final transcript's content, serialized events JSON, and combined sizes; missing row gives `null` |
| `amplification.checkpointProjection`, `allProjection` | Cumulative checkpoint/all projection bytes divided by final projection bytes |
| `amplification.checkpointEvents`, `allEvents` | Cumulative checkpoint/all serialized events bytes divided by final serialized events bytes |
| `observations` | Ordered write sequence, phase, column sizes, `elapsedMs` since warmup reset, and post-call `memory: { rss, heapUsed }` in bytes |

Zero/missing denominators yield `null`. `elapsedMs` is commit-observation time, not write duration;
multiple writes drained after one call share a memory reading. The legacy `checkpoints` field
still counts accepted calls, including no-ops; use `writeEvidence.checkpoint.writes` for rewrites.
Workload completeness now also requires more than one actual checkpoint update, exactly one
terminal update, a final row and memory observations for all writes. Unobserved committed writes
retain their sizes with null time/memory and invalidate completeness. Byte totals and observation
arrays survive a missing final row. Existing memory gates still determine `withinBudgets`.

These are logical saved-row volumes. They do not measure SQLite pages/WAL writes, bytes sent as
SQL parameters, or allocations from JavaScript `JSON.stringify`. A delta update can lower JS
serialization cost while leaving logical projection amplification high. SQL BLOB lengths count
Unicode and embedded NUL correctly, but their native reads/casts, TEMP writes and retained scalar
observations add observer cost. Preserve this probe revision for comparisons and measure that
cost in cloud before using the numbers to choose a production change. Evidence includes no
content, event bodies, tool input/output, SQL parameters or error text.

## Limits and remaining evidence

- The operator supplies the workload, packaged-build identity and PID classification. This
  runner does not create representative long chats or verify how many sites are active.
- These readings can miss transient peaks between samples. macOS footprint sampling itself has
  cost; prefer a 10-second interval and record read durations before increasing the frequency.
- JSON is emitted at completion; termination of the runner loses the series. This slice does
  not implement incremental artifacts or turn synchronization.
- Synthetic chatting now includes logical checkpoint/terminal projection bytes, write amplification,
  transcript sizes and post-write server memory. Correlating those with packaged renderer/server
  readings, measuring physical I/O or JS serialization cost, and selecting chat changes remain open.
- This slice collects evidence only. It adds no production polling, performance fixes, budget
  changes, CI workflows or cache policy changes.

## Packaged long-transcript renderer journey (round 3)

Acceptance contract: reproduce a saved long chat without private transcripts or a model key, restore
it through the shipping Tovu admin/Jini pane, reach the oldest message, open a saved tool result and
collapse it again. Capture natural renderer heap, DOM counters and collapsed-detail occupancy at
each boundary. No forced GC, heap snapshots, new memory budget or runtime optimization.

Pattern: `development/e2e/desktop/fixtures/long-transcript.ts` generates two fixed, versioned profiles
using the existing `ChatMessage` contract. `long-chat` has 38 messages, 722 paired successful tool
calls and over 3.4 MB of event JSON, approximating the owner's historical chat dimensions without
copying its contents. `smoke` has six messages and six tools; it checks the harness, not performance.
Every call/result has a stable ID and synthetic Unicode output. Terminal messages have no `runId`,
so restore cannot start/reattach a live run. The artifact identifies input bytes and SHA-256.

The opt-in config only accepts a packaged app and reuses the existing isolated desktop launch,
bundled CLI site initialization and authenticated guest session. It refuses source mode before
the inherited setup can build anything. It creates one disposable site; it does not touch real
sites or change the default workspace ID. Seeding uses the real `/api/assistant/chats` endpoints,
writes sequentially and verifies the complete saved message/event tree. Uploads and verification
run in Electron main via `session.fetch`, keeping the large seed body out of the guest heap.

On a quiet macOS cloud machine with the normal checkout dependencies already installed:

```sh
node --import tsx --test development/scripts/__tests__/desktop-transcript-profile.unit.test.ts
TSX_TSCONFIG_PATH=apps/site-chat/tsconfig.json node --import tsx --import ./development/test-support/composed-bundle-env.ts --test development/scripts/__tests__/desktop-transcript-profile.integration.test.ts

TOVU_DESKTOP_E2E_APP="$PACKAGED_TOVU_APP" TOVU_PROFILE_BUILD_SHA="$PACKAGED_BUILD_SHA" TOVU_TRANSCRIPT_PROFILE=smoke npx playwright test --config=development/playwright.desktop-transcript-profile.config.ts
TOVU_DESKTOP_E2E_APP="$PACKAGED_TOVU_APP" TOVU_PROFILE_BUILD_SHA="$PACKAGED_BUILD_SHA" TOVU_TRANSCRIPT_PROFILE=long-chat npx playwright test --config=development/playwright.desktop-transcript-profile.config.ts
```

Set `PACKAGED_TOVU_APP` to the released `.app` or its executable and `PACKAGED_BUILD_SHA` to its
7–40 hex commit SHA. The SHA is operator-supplied, not independently verified against the binary.
The app must support the current `/admin/ai-assistant?conversation=` consumer seam and must have
its admin assistant enabled. Run the smoke profile first. Preserve/copy each run's artifact and exit
status before the next run: Playwright cleans its output directory at startup. No CI job was added.

`transcript-profile.json` is attached under `development/test-results/desktop-transcript-profile/`
and included in the dedicated HTML report. Its scalar metadata includes packaged version,
Electron/Chromium/V8/Node, platform/architecture, runner OS/RAM, wall-clock start/end, profile hash
and input byte counts. It intentionally includes no message text, tool input/output, cookies or
response/error bodies. Playwright tracing/screenshots/video are disabled for this config because
DOM snapshots and retained payloads can distort the memory being measured.

`journey.observations` has five phases:

| Phase | Completion witness |
| --- | --- |
| `baseline` | Pre-restore guest; a nonempty transcript invalidates this baseline |
| `restore` | The selected conversation contains its final saved message, followed by two animation frames |
| `older-message` | After scrolling to top, the oldest saved message intersects the transcript viewport |
| `tool-expanded` | The oldest assistant's first tool is open and its panel contains the saved synthetic output marker |
| `tool-collapsed` | The same tool reports collapsed again |

Each observation records its guest OS PID, CDP `Runtime.getHeapUsage` (`usedSize`/`totalSize` in
bytes), `Memory.getDOMCounters` (documents/nodes/listeners for the target), and transcript-scoped
mounted message/element/tool-card/`pre` counts. `preTextBytes` counts mounted UTF-8 text;
`collapsedPreTextBytes`/`collapsedPreElements` count `pre` descendants of closed accordion panels.
These fields measure both older mounted-hidden implementations and newer lazy panels without
requiring either policy. They exclude collapsed reader summaries outside those panels. Guest
viewport width/height (CSS pixels) and device pixel ratio are recorded for comparable layouts.

`actionMs` is runner-observed action/witness latency; `startedAtMs` and `finishedAtMs` are monotonic
relative offsets including sampling. They include bridge and polling delay, and are not frame
times, fully quiescent animation timings or allocation peaks. Heap is read before the DOM text encoding probe allocates temporary
buffers. CDP, DOM traversal/encoding, the desktop error guards and animation-frame waits still add
observer cost; compare identical harness revisions on quiet machines. Measurements are sequential,
not an atomic snapshot. PID changes within/across readings, invalid counters or action/sampling
failure give `complete: false`; already collected readings and a bounded failure phase/kind survive.
Debugger-detach failure also invalidates completion while retaining the readings. Preflight/seed
failures attach the last setup stage when possible. The Playwright process's exit status remains
authoritative for teardown/desktop-health failures even when the measurement itself completed.

This is one site's renderer restore/access evidence. It does not certify three-site active chat,
server/write/cache pressure, main-process memory (seeding allocates there), packaged restart
restore, all historical schemas or Jini performance improvements. Navigation and toggles are
controlled guest DOM actions, not end-to-end pointer latency. Pair its guest PIDs/timestamps with
the earlier attach-only OS sampler for RSS/footprint. Do not run a synthetic server workload at the
same time. Cloud must execute both profiles, inspect detail visibility and calibrate observer cost
before selecting any runtime fix. Hard termination can still lose the in-memory artifact; no
incremental writer or physical SQLite/JS-serialization cost probe was added.

Cloud unit/integration witnesses (not executed by the implementer):

```sh
node --test development/scripts/__tests__/profile-desktop-memory.test.mjs development/scripts/__tests__/measure-site-memory.test.mjs
node --test development/scripts/__tests__/chat-write-evidence.test.mjs
node --import tsx --import ./development/test-support/composed-bundle-env.ts --test development/scripts/__tests__/chat-write-evidence.integration.test.mjs
```

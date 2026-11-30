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

## Limits and remaining evidence

- The operator supplies the workload, packaged-build identity and PID classification. This
  runner does not create representative long chats or verify how many sites are active.
- These readings can miss transient peaks between samples. macOS footprint sampling itself has
  cost; prefer a 10-second interval and record read durations before increasing the frequency.
- JSON is emitted at completion; termination of the runner loses the series. This slice does
  not implement incremental artifacts or turn synchronization.
- The existing synthetic chatting mode exercises the real finalizer/ledger and counts successful
  checkpoints, but still needs serialized bytes/write amplification and transcript-size metrics
  correlated with packaged renderer/server readings before selecting further chat changes.
- This slice collects evidence only. It adds no production polling, performance fixes, budget
  changes, CI workflows or cache policy changes.

Cloud unit/integration witnesses (not executed by the implementer):

```sh
node --test development/scripts/__tests__/profile-desktop-memory.test.mjs development/scripts/__tests__/measure-site-memory.test.mjs
```

# T03 round 3: serve shutdown witness

Problem: observing a process exit does not prove that Stop preserved an admitted
save or waited for the desktop-owned assistant scope to withdraw.

Acceptance contract, before implementation:

- Boot a real default-ID SQLite site through `runServeCommand`, using its existing
  `createServingApp` seam to mount a fixture-only HTTP save before the normal app.
- Admit the save and hold it until the real shutdown assembly stops its workers.
  Commit through the site's composed content kernel, then finish the HTTP reply.
- Drive Windows' actual opt-in stdin EOF channel on every host. On POSIX also
  drive SIGTERM and SIGINT. Do not substitute a process exit for a graceful Stop.
- Use the published Jini IPC channel and the real Tovu delegated supervisor. An
  injected in-memory desktop parent registers the scope and withholds withdrawal
  acknowledgement while the listener drains. No model or daemon subprocess runs.
- Probe the original kernel while acknowledgement is withheld. Observe the
  composition's existing before-close hook and require retirement acknowledgement
  before that hook starts. Record only bounded phase/boolean evidence.
- Require the save response, normal exit, no shutdown timeout/failure diagnostic,
  removed SQLite WAL/SHM files, and the saved title in a copy of the main DB file.
- Reap a failed child before removing its fixture. Every phase wait is bounded and
  reports early child exit, keeping bounded diagnostics for the cloud reviewer.

Pattern: evidence tooling only, built on existing Tovu serve/composition hooks and
published Jini IPC. No new shutdown/fallback policy, migration, dependency, CI gate
or generic production helper. Unit/integration contracts are authored before the
fixture/helper implementation; local execution is prohibited by this dispatch.

Limits: this source-process witness is not packaged Electron evidence. The parent
scope registry is an injected fake; actual daemon scope disposal, Windows taskkill,
packaged EOF delivery and forced escalation still require cloud/platform proof.

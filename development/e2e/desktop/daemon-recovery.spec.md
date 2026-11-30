# T03 round 2: shared-daemon crash recovery evidence

Problem: Stop → Start evidence cannot show that an unexpected shared-daemon exit
recovers both real default-ID sites without restarting their site servers.

Acceptance contract:

- Start two real sites and obtain directory-bound, live no-key CLI runs.
- Capture the desktop, both site server PIDs, daemon and CLI ancestry before failure.
- Kill only that desktop-owned daemon; observe a different desktop-owned daemon
  before sending any new assistant demand. Do not replay the interrupted runs.
- Require the old daemon and both old CLI children to exit.
- Activate and accept fresh runs through each site's retained authenticated session.
- Require fresh run IDs and CLI PIDs, unchanged site origins and site server PIDs,
  and both replacement CLIs under the same replacement daemon.
- Attach only run samples and relevant PID/parent relationships; never commands,
  local directories, capabilities or credentials. Retain normal traces on failure.

Pattern: extend the existing Tovu release harness; use Jini's published process-tree
helper and the existing scripted CLI. Keep evidence validation pure and unit-test
its false-positive cases first. No retry policy, fallback policy, IPC contract,
production launch behavior or release workflow changes belong to this slice.

Runtime execution, platform portability, readiness deadlines, crash-loop limits,
fallback transitions and graceful drain remain separate cloud/release evidence.

Cross-instance acceptance: extend `multi-instance.desktop.ts` with a real no-key
assistant in each independent userData instance, retaining both default workspace
IDs. Before closing the second instance, require disjoint desktop/server/daemon/CLI
ownership. After closing it, require all its captured descendants to exit and the
first instance's original server, daemon, run and CLI to remain alive. Validate
against one process-table sample per phase; attach only PID relationships and run
samples. Keep `@unrun` until cloud execution supplies runtime evidence.

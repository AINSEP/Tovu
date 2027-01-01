## Reply recovery at @jini-ai/chat 0.7.69

Both coordinators already use the same durable recovery and checkpoint engines. They agree on boot admission, generation fences, continuation budgets, cancellation, live proof, bounded status probes, quiet streams, reconnects, failed ends, retained replay prefixes, checkpoint backoff and persisted projection cursors. Both support late installation of the previous daemon, admission, reporting, attempt cleanup and idle callbacks on a per-ledger instance.

### Tovu policies absent from the factory defaults

- Construct the HTTP client with observability, use the supervisor scheduler and a no-op tracker by default, verify child identity and consult the agent memory preset. Jini requires a daemon, uses ordinary timers, can omit tracing and defaults both predicates to false.
- Supply daemon ID eligibility, the frame translator with split-line carry and the existing saved-work notice. Preserve console messages, reduced cleanup and retry diagnostics and the late checkpoint reporter.
- Resume after the last applied SSE ID, clear rejected positions, try terminal and handoff writes three times, keep the launching daemon for a successor, and omit timing events. Jini exposes all four as options.
- The old handoff spreads the watch into the checkpoint. Only the five projection fields are ledger inputs. The old client receives an explicit undefined cursor on full replay.

### Additional Jini behavior

- Configurable write count (default one), full replay by default, optional successor ownership retention, injected ID minting, separate checkpoint timers and structured log port including write retries.
- Optional queue timestamps and timing collection (on by default), with special retention of timing extensions during replay. It initializes frame carry at watch creation and omits absent cursor keys.
- Its shared helper requires an already constructed daemon. Tovu can defer client creation until a ledger first needs a coordinator.

### Remaining adapter

Jini should apply `writeAttempts`, the reconnect delay, injected scheduler and `write-retry` diagnostics to the durable recovery binding's ledger settlement as well as the follower's settlement and handoff checkpoint. Retry only the fenced write, never the cancellation, probe, launch or whole recovery decision. Propagate the last rejection. Leave progress checkpoint backoff alone.

Until then Tovu applies one three-attempt budget at the ledger port and sets factory attempts to one to avoid multiplying retries. Checkpoints carrying a persistence callback go directly to the ledger. The shared Tovu registry keeps the original ledger as the identity and installs late ports without constructing an extra HTTP client.

## Recovery contracts before delegation

Use these original design notes when comparing the shared engine with the host it replaced. Names refer to the former host implementation. The retry policy above applies at the ledger boundary.

### Bounded follow

@file Follows one watched run to a terminal outcome or to a bounded resolution. A dropped or
silent stream proves nothing about the run, so every wait here has a bound: the resolution
deadline around a connection, the timeout of a status probe, the reconnect count. It owns the
`resolutionDeadline` of the `Watch` it is given and the reconnect counter. What to do with a
verdict (settle, hand off to recovery, keep a live run) is passed in by the assembly.

Bound of every status probe.

Deadlines and reconnect delays. These keep the process alive, unlike the checkpoint timer.

Whether a failed end is handed to recovery (which may continue the run) instead of settled.

Tells recovery this attempt was just seen live. False: recovery took the run from this watch.

One status probe of the daemon client that holds the run, cut off at `statusTimeoutMs`; its
request is aborted either way. `null` means no answer: uncertainty, never proof of death.
@complexity O(1) beyond the request; one timer.

An unavailable or aborted status probe deliberately falls back to recovery.

Both live-proof paths retain recovery ownership before extending the same deadline.

A quiet stream (or a request stuck before headers) still needs bounded resolution. Keep the
same stream when the owning daemon answers live, so long tool/card waits are not interrupted.

An end frame arriving during the final probe outranks an inconclusive HTTP response.

The deadline policy resolves uncertainty too; transport/auth errors cannot leave the
transcript spinning forever. The final fresh probe always gives a live daemon priority.

Renews a freshly verified live watch; uncertainty keeps the current reconnect budget.
A live run may outlast that budget, so restart counting rather than abandon its saved row.
Returns the next counter, or undefined after recovery relinquishes this watch and its stream.
@complexity O(1) bookkeeping plus one existing durable-recovery call for a live run.

Keep monitoring a live run even after exhausting reconnects: its later death must
not strand the row until another browser attachment or serving boot.

Follows the run to a terminal outcome or bounded resolution; the caller reports the outcome.

A dropped stream alone proves nothing: a daemon may be mid-respawn or waiting on a card.
Recheck its owning endpoint before either retrying or applying the bounded fallback. Even
an events 404 must not override a fresh live answer from the daemon that holds the slot.

@complexity O(1) to build; one open connection, one deadline timer and at most one probe per run.

### Checkpointer

@file Binds the engine's run checkpointer (cadence, growth test, single pending write, trailing
timer, backed-off retry) to this host's watch record, event projection and ledger. The `Watch` it
is given supplies the engine's structural `CheckpointWatch` fields; `checkpointState`, the
ledger's persisted-projection cursor, stays here with the ledger binding.

Called as `ledger.checkpoint(...)` at every write, on the host's own object.

Records why a write failed; the log line carries only fixed text. Read at each failure.

@complexity O(1) to build; each frame costs what the engine checkpointer documents.

### Entry

The trailing checkpoint timer. A global timer the process may exit past: a quiet run must not
hold an idle site open. `setTimeout` and `clearTimeout` are read at every call, so a test that
replaces the globals still sees this timer; an injected `scheduler` never does.

What a terminal write needs. `ledger` is the host's own object, called as `ledger.settle(...)`.

A rejected write is tried again after `reconnectDelayMs`, waited through `timers`.

What the hand-off of a watch to recovery needs on top of a terminal write.

The watches in progress and what the start and the end of one need.

Asks the host's handler at every watch end, never cached: a host may install it after construction.

Stop progress scheduling and await the ledger's atomic terminal write; persistence errors propagate.

A launch can still be committing after durable acceptance. Space repeated missing-run
probes so its short grace window cannot turn into a hot loop of adopted watches.

follow/readWithinBound are recovery's live arm. Reuse their fresh proof for this attempt
so reconnects and quiet approval waits neither probe twice nor spend the recovery budget.

Boot repair of one unfinished row. Awaited by the ledger, which handles one row at a time.

The end of one watch, whatever ended it: stop it, forget the attempt, release the daemon
pin, tell the host, and only then drop it from the registry.
@complexity O(1) beyond the host's handler.

A live successor still needs the memory that this engine launched the attempt, so that its
probe and cancel reach the daemon that holds it, not the previous one.

Preserve a successor's pin on the same client, but release an old client's
credentials when a replacement watch uses a different daemon client.

Forget the watch only if it is still the run's current one; the last one gone makes the registry idle.

Inside the run's scope, so the ledger writes the loop makes are recorded under the run.

A watch that threw proved nothing about the run itself; the error says why it stopped.

@complexity O(frame bytes + serialized checkpoint bytes) per run; O(collected events) space,
  with one open daemon connection and at most one pending checkpoint per in-flight run.

### Recovery binding

@file Binds durable recovery to the run finalizer: an HTTP status becomes live, dead or
uncertain; `attach` becomes a watch; a launch is remembered as this engine's own attempt; and
every probe, attach and cancel picks the daemon client that holds the run. It owns
`newAttempts`, the run ids this engine launched. Recovery exists only when the ledger has a
durable store.

Called as `ledger.checkpoint(...)` / `ledger.settle(...)` at every write, on the host's own object.

The durable store as the assembly read it, once. Without one there is no recovery.

The current daemon: every launch goes here, and so does every later call for a run it launched.

The client that holds an adopted run (one this engine did not launch). Asked at every probe,
attach and cancel of such a run and never cached: a host may install it after construction.

One bounded status probe of `client`.

Starts a watch of the attempt. Called only from inside `recover()`, never while this binding is built.

Call at the end of every watch of `runId`: the run is no longer remembered as a new attempt.

@complexity O(1) to build; O(a) space for a attempts launched and not yet ended.

### Stream

@file Reads one events connection of a watched run. It owns the `events`, `retainedEvents`,
`replayCursor`, `frameCarry` and `failed` fields of the `Watch` it is given, sets `terminal` on an end frame,
releases the body of a response it will not read, and hands every other frame to the
checkpointer.

What one connection came to, or (`unresolved`) what the bounded wait around it concluded.

Rejects when the daemon request or the body fails; the caller treats that as a dropped stream.

A connection with no resume position replays from event 0, so what an earlier one collected is
 discarded rather than doubled.

A response with no events to read. A refused resume position (400 invalid, 409 no longer held)
 is forgotten, so the next connection replays from the start instead of failing the same way.

Reads one connection to the end. A reconnect asks only for the frames after the last one applied,
 keeping what is already collected.

The stream was already aborted; body cancellation is best-effort cleanup.

Cancel the reader as well as HTTP when a bounded resolution settles the row. Fakes may
ignore the request signal; late frames must not change a settled watch's checkpoint.

A frame without a position clears it: the next connection then replays instead of doubling.

@complexity O(1) to build; a read costs O(frame bytes) plus what the checkpointer documents.

### Watch state

@file The record the run finalizer keeps for one watched run, how one is made, and the rules
about it that need no engine state: which message may be watched, which of its event lists is
the complete one, and how a watch is stopped.

One run being watched: the events received on the current connection, and whether it failed.

Last exact persisted projection. Owned by this watch; no ledger cache/release lifecycle.

Keep the last complete checkpoint while a reconnect is still replaying an earlier prefix.

The daemon's position of the last applied frame; a reconnect asks for what follows it.

Split-echo-line memory for the current connection; reset with `events` on every replay.
A cursor-based resume continues that replay and keeps the existing carry.

Close progress scheduling before aborting I/O or awaiting storage. A late checkpoint completion
must not resurrect a watch that settled, was canceled, or failed to persist.
@complexity O(1) time and space; idempotent timer cancellation and stream abort.

Storage coalesces text deltas. Equal event counts can still mean a shorter replay prefix,
so both text length and event count must catch up before replacing the retained checkpoint.

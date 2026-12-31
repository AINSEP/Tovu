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

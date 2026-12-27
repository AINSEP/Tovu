# Kernel design inputs

The server already has an explicit lifecycle and a composition root. The remaining design work spans the shared engine and its app bindings.

| Responsibility | Current behavior | Design question |
| --- | --- | --- |
| Lifecycle | The boot orchestrator accepts an ordered list of modules with prepare, start and stop hooks. A critical failure rolls back completed modules in reverse order. The failing module cleans up its own partial work. Readiness exposes typed module results. | Can the shared lifecycle contract cover current boot callers with their existing ordering and failure behavior? |
| Module loading and dependency injection | The composition root builds explicit dependency objects and invokes feature registrars. The boot list supplies ordering. | Inventory services that need discovery at runtime before choosing between explicit bindings and a shared, scoped service registry. Establish whether any caller needs dependency graph resolution. |
| Event names and versions | Event contracts cross app feature boundaries. Existing event names are compatibility surfaces. The app adds retry policy and trace handling around shared event infrastructure. | Inventory publishers, subscribers and persisted payloads before choosing the naming and schema version policy. |
| Replay | The site-serving process owns background outbox delivery. Lease expiry permits redelivery, so consumers need idempotency. | Define the operator use cases separately for redelivering one event and rebuilding derived state. Agree on retention, ordering, checkpoints and side-effect policy before specifying a replay interface. |

Use the existing composition-hardening decision as the starting point for the engine review. Confirm failure handling with a critical startup failure, shutdown in reverse order, a crash after enqueue, and redelivery after lease expiry. Exercise at least two site instances in the same process before adopting any shared service lookup.

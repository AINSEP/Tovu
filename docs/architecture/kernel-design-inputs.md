# Kernel design inputs

The server already has an explicit lifecycle and a composition root. The remaining design work spans the shared engine and its app bindings.

| Responsibility | Current behavior | Design question |
| --- | --- | --- |
| Lifecycle | The boot orchestrator accepts an ordered list of modules with prepare, start and stop hooks. A critical failure rolls back completed modules in reverse order. The failing module cleans up its own partial work. Readiness exposes typed module results. | Can the shared lifecycle contract cover current boot callers with their existing ordering and failure behavior? |
| Module loading and dependency injection | The composition root builds explicit dependency objects and invokes feature registrars. The boot list supplies ordering. | Inventory services that need discovery at runtime before choosing between explicit bindings and a shared, scoped service registry. Establish whether any caller needs dependency graph resolution. |
| Event names and versions | Event contracts cross app feature boundaries. Existing event names are compatibility surfaces. The app adds retry policy and trace handling around shared event infrastructure. | Inventory publishers, subscribers and persisted payloads before choosing the naming and schema version policy. |
| Replay | The site-serving process owns background outbox delivery. Lease expiry permits redelivery, so consumers need idempotency. | Define the operator use cases separately for redelivering one event and rebuilding derived state. Agree on retention, ordering, checkpoints and side-effect policy before specifying a replay interface. |

Use the existing composition-hardening decision as the starting point for the engine review. Confirm failure handling with a critical startup failure, shutdown in reverse order, a crash after enqueue, and redelivery after lease expiry. Exercise at least two site instances in the same process before adopting any shared service lookup.

## Draft for shared-engine review

Keep the composition root as the host entry point. It supplies configuration, adapter instances and the set of enabled feature modules for one site. The shared kernel validates their declared dependencies, runs lifecycle stages and exposes a readiness result. Features own commands, routes, data and subscriptions. The database kernel retains storage ownership.

**Module loading.** Start with a statically declared module list, including the contributions of enabled agent plugins. Each module declares a stable id, startup criticality, service tokens it consumes and tokens it provides. Validate duplicate ids or providers, missing required dependencies and cycles before prepare. Preserve declaration order among unrelated modules. Prepare acquires reversible resources. Start runs only after required providers are ready. An optional failure disables its dependent modules, and a required failure prevents readiness and unwinds completed work in reverse order.

**Dependency injection.** Build a fresh service registry per site boot. Use typed service tokens during composition and pass resolved ports explicitly to feature factories. Freeze the registry after composition so runtime handlers have a stable dependency graph. Record module state and remediation hints separately from service instances.

**Event names.** Keep existing published names and event identities. Use a stable domain-and-action name for new events, such as `workspace.created`, and assign each name one owning module. Record payload schema versions separately from names. Check field additions for compatibility and require an explicit migration or adapter before changing the meaning of a field on an existing event. Preserve the original workspace, event id, actor and timestamp on delivery.

**Replay.** Keep outbox redelivery on the existing durable delivery path, using the original event id and idempotent consumers. Define projection rebuilds as a separate operation over retained events, scoped to one workspace and one named projection. Require an ordered cursor, a durable checkpoint and a bounded replay range. Use an isolated rebuild target and exclude mail, webhooks and other external effects from rebuild consumers. If the retained event range is incomplete, rebuild from an authoritative snapshot or refuse the replay. The operational outbox can expire delivered rows, so using it as a historical replay source would require an explicit retention contract.

| Check | Expected result |
| --- | --- |
| Validate a graph with duplicate service providers, a missing dependency or a cycle | Boot returns a typed failure before acquiring resources. |
| Fail an optional provider with both optional and required dependents | Dependents remain unavailable, and readiness reflects their criticality. Independent modules can start if the host is still ready. |
| Stop a site with active subscriptions and workers | Stop in reverse dependency order and release resources even if one module reports a shutdown error. |
| Boot two sites with the same module ids | Each site receives its own services, state and event scope. |
| Redeliver an event after a lease expires | The same event id reaches the consumer, which applies the effect idempotently. |
| Interrupt a projection rebuild and resume | The projection resumes from its checkpoint and emits zero external effects. |

The module manifest shape, service lifetime and replay storage need review in the shared engine. The app can use the current explicit wiring until those interfaces are approved.

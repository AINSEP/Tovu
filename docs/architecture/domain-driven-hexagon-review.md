# Domain-Driven Hexagon reference review

The [reference architecture](https://github.com/Sairyss/domain-driven-hexagon#architecture) organizes domain code by module and application code by use case. Its user module binds a repository implementation to a port token in the composition layer. HTTP, CLI, messaging and GraphQL adapters can reach the same command handler, which owns the use case.

| Pattern | Application here |
| --- | --- |
| Use-case slices inside module boundaries | Keep an operation's rules and error cases close to its handler. Share the handler across inbound surfaces when they promise the same behavior. |
| Ports for side effects | Let the consuming module define the storage, network or provider behavior it needs. Bind implementations in composition and reuse a contract suite when multiple adapters implement that port. |
| Commands and queries | Keep intent and invariants explicit in writes. A read side can use a direct projection where it needs data without aggregate behavior. |
| Domain and integration events | Keep domain events scoped to their module. For effects consumed by plugins, use explicit integration events and the existing outbox where the write and delivery intent must be recorded atomically. |
| Plugin composition | The reference demonstrates adapter injection. Its module example has no plugin discovery or lifecycle. Use the existing plugin registry for installation, enablement and capability contributions. |

The useful comparison is the dependency direction: several entry points can share a use case while the application owns the ports that its infrastructure implements. The sample uses a framework and command bus for wiring. Existing composition functions and injected dependencies already fill that role. Copying those layers into routine CRUD would add indirection without changing the boundary.

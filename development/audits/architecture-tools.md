# Architecture tooling review

| Area | What exists | Assessment |
| --- | --- | --- |
| Runtime schemas | Individual runtime parsers and some Zod schemas already guard inbound data. | Zod fits request and response boundaries where a shared schema can infer the wire types. Test persisted JSON with fixtures from both supported databases before sharing a schema between the API and storage. Start with one existing route and compare its validation errors and generated contract. |
| Architecture tests | `check:architecture` checks the import graph and has a baseline. Boundary checks cover source rules, scenarios, and mutations. | Extend the existing checks when a specific dependency rule can be expressed there. A second graph engine would duplicate rules and baselines unless it covers a demonstrated gap. |
| Contract tests | The OpenAPI contract check, wire fixtures, and repository contract tests already cover different boundaries. | Exercise the same operation through both database adapters and compare the public response contract. Keep versioned fixtures for compatibility and use the existing OpenAPI check to detect route drift. |
| Monorepo tooling | npm workspaces cover shared packages and the desktop app. The admin has its own dependency lifecycle, and an existing test checks incremental contract builds. | A task-graph tool could cache cross-package work, but adoption should depend on measured redundant builds and correctly declared inputs. Preserve the current package entry points in any comparison. |
| C4 diagrams | The architecture guide already separates server, desktop, rendering, plugin, and database concerns. | A context diagram and a container diagram would orient new readers. Add component diagrams only where ownership crosses a process boundary and keep their source beside the subsystem guide. |

This source review did not change build tooling, schemas, or baseline policy.

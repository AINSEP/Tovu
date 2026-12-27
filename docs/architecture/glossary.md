# Architecture glossary

| Term | Meaning |
| --- | --- |
| Site | A deployable website with its own content, configuration and assets. The desktop can manage multiple site processes. |
| Workspace | The scope passed through authenticated commands, settings and repository operations to isolate site data. |
| Principal | The authenticated actor on whose behalf a request or tool executes. A run identifier identifies work and does not grant authority. |
| Port | The interface a caller uses for an external capability such as storage, process control or a provider API. An adapter implements it, and composition supplies the implementation. |
| Command surface | The registries, discovery and execution policy that expose site operations to the assistant. |
| Capability | A discoverable operation, with typed inputs and a policy for who can invoke it on which resources. See the [capability catalog](agent-capabilities.md). |
| Site plugin | An extension of the site runtime that can contribute declared capabilities such as HTTP routes, hooks or widgets. |
| Agent plugin | An installed package of skills or other contributions used by agent runs. Installation and enablement are distinct. |
| Theme | Templates and assets that render the site. The active theme controls public presentation. |
| Outbox | Durable records of committed events that a worker delivers to subscribers and can retry after failure. |
| Restore point | A recorded recovery checkpoint used to plan a return to an earlier site or database state. |

See the [architecture map](README.md) for the modules that own these concepts.

# Engineering milestones

This working roadmap groups existing work by dependency. Milestone IDs describe delivery order for this document. Release dates and commitments belong in the product roadmap.

| Milestone | Scope | Evidence or exit criteria |
| --- | --- | --- |
| M0 — Runtime baseline | Site serving, admin authorization and desktop site lifecycle. | The implementation entry points are recorded in the [architecture map](README.md). |
| M1 — Data portability | Common migration history and supported SQLite, Postgres and embedded Postgres workflows. | Record migration and affected suite results for each supported engine. See [database and migrations](database-and-migrations.md) for current wiring. |
| M2 — Governed authoring | Discoverable commands, review before sensitive changes, and recovery after a failed edit or migration. | Demonstrate preview, approval and recovery across a representative authoring and migration workflow. Use the [capability catalog](agent-capabilities.md) for scope. |
| M3 — Operational verification | Browser and desktop journeys, performance attribution, and operational budgets. | Record the supported journey matrix, measurement workloads and approved alert thresholds. Use the [testing baseline](testing-and-ci.md#test-baseline-for-a-module) for suite ownership. |

Update the evidence column when a milestone gains a verified result. Update the relevant module spec in the same change when behavior or a public contract changes. Link the implementation and its owning test so reviewers can distinguish a current guarantee from planned behavior.

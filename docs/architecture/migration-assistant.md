# Database migration assistant checkpoints

Start with the supported snapshot copy to Postgres. Show **Copy data to Postgres** and tell the operator that the site keeps serving from its current database. Show the destination, snapshot time, and copy result together so an old verified copy cannot be mistaken for current production data.

| Checkpoint | Success shown to the operator | Failure and next action |
| --- | --- | --- |
| Connect destination | Show the verified destination host, database, and private schema. Collect the database address in the private form. | Keep the last saved destination visible. Show whether the address is invalid, the server is unreachable or unsupported, or permission is missing. Open the private form to correct it. |
| Review copy | Show the snapshot time, total tables and rows, and categories excluded from the copy. Call out logins, secrets, and file bytes. Show the previous snapshot time if this copy will replace it. | For an unsupported source or incompatible schema, stop before requesting confirmation. When a plan expires or the destination changes, build a new plan and show its new snapshot time. |
| Run copy | Show a running indicator after submission. For a replacement, confirm the affected schema and the previous snapshot before the write. A first copy runs after the operator chooses Copy. | A declined or expired confirmation returns to review. If execution fails, show the reason and whether the prior copy remains available. Replan before another attempt. |
| Verify copy | After the transaction commits, show the snapshot time and verified table and row counts. If any links could not be validated, show that separately in the result. | On count mismatch, report **Copy failed**, including the affected table if available. On a lost connection, read status and the destination marker before proposing a retry. |
| Reopen status | Show the last attempt and the verified snapshot currently on the destination. Allow a copy with a newer snapshot to be planned. | Mark the destination **Unreachable** or **Verification unavailable** when its marker cannot be read. Keep the last result and its timestamp visible. |

The assistant should drive the existing destination, plan, run, and status tools in that order. Use their structured results to render each checkpoint, and keep credentials out of chat messages, status cards, and error details. A fresh plan is required for every new attempt because plans are single-use and expire after ten minutes.

A live move needs an additional checkpoint before cutover. The application has to prove it can fence new writes and finish or abort in-flight writes across the instance. It then needs a fresh verified transfer, a destination smoke check, an explicit cutover, and an identified rollback point. Keep the live-move action unavailable until those gates exist. The snapshot time, operation lock, and row counts alone cannot prove the source stopped accepting writes.

## Acceptance cases

- First copy finishes and status shows the same snapshot and row counts as the copy result.
- A change after the snapshot appears only in a newly planned copy. Status still identifies the earlier snapshot by time.
- Replacement confirmation is cancelled or expires. The previous copy and its marker are intact.
- An expired plan, target ownership mismatch, count mismatch, or unreachable destination never produces a verified-copy status.
- After a lost response, reopening status distinguishes a verified commit from an unknown outcome without immediately retrying.

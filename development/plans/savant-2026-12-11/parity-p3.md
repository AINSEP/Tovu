# Task: AI-parity gap batch parity-p3

Push branch codex/parity-p3.

## Audit rows to close

| Control (file and line) | User outcome | Matching tool or command | Context needed | Where the AI struggles |
| --- | --- | --- | --- | --- |
| A130 `panels.tsx:802` | Disconnect OAuth or revoke an external tool’s Always allow decision | MISSING | Present — `content_read.external_mcp`. Missing per-tool standing approvals. | external_mcp_probe_connection and external_mcp_oauth_connect cannot revoke. Deleting the server removes unrelated configuration. |
| A14 `features/ai-assistant/AiAssistant.tsx:611` | Restart the supervised daemon | MISSING | Missing restart readiness and new process status. | Crash recovery cannot request a restart on demand. |
| A137 `panels.tsx:1117` | Inspect module health, telemetry status and server logs | MISSING | Partial — `tool_gaps_list`. Missing a verified combined status and log read. | observability_send_test_error generates an event. It cannot diagnose the current export configuration. |

## Rules (same for every parity batch)
- Repo AINSEP/Tovu. Base on origin/fix/jini-0715-wiring (fetch first; your checkout may be stale). Push only your branch. No PR.
- Read first: `development/audits/2026-12-11-ai-parity.md` (the "How to read the evidence" section and your rows), `apps/website/src/assistant/admin-command-surface.ts`, `apps/website/src/assistant/frontend-control-capabilities.ts`, `apps/admin/src/lib/admin-live-content.ts` (and its contract `apps/website/src/contracts/core/tool-metadata/admin-live-content.ts`), and `development/parity/route-tool-parity.json`.
- Owner rule: the AI can do anything the user can. Each user control needs (a) a command the assistant can call, (b) a context read so the assistant knows the current target and state, and (c) the existing approval gate where the action is destructive or outward-facing. Only permanent deletes need a confirm. Don't add new gates.
- Reuse existing commands and services first. Grep for an existing mechanism before adding one. Add a parameter or variant to an existing command rather than creating a near-duplicate. No re-export shells. No vendor-specific code in core.
- Context reads must never return secrets (keys, tokens, passwords); return redacted status only. Errors must be plain words plus a redacted detail, never a bare code.
- "This one" resolution must be verified: return the active ID together with a revision or version, and have the write refuse a stale revision with a plain message.
- Parity file: for each control you close, move its IDs from `knownGaps` (your audit rows) to `uiControls` with `tool:<command>`. The per-row count ratchet must only go down. `npm run check:route-tool-parity -- --strict` must pass.
- Tests: write tests that fail without your change, then make them pass. No skips, no ignore comments, no weakened assertions, no mocking the unit under test. Run only your new or changed test files, plus `npx oxlint <changed files>`, `npm run typecheck`, `npm run typecheck:admin`, `npm run typecheck:tests` and the strict parity check.
- If a row truly needs a shared Jini change, don't fake it in Tovu. Leave that row's gap in place and explain why in the final message.
- Commit with a clear message. Final message: rows closed, commands added or extended, files changed, test counts, rows left open and why, and any bugs you found but did not fix.

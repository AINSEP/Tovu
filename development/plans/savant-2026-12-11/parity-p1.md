# Task: AI-parity gap batch parity-p1

Push branch codex/parity-p1.

## Audit rows to close

| Control (file and line) | User outcome | Matching tool or command | Context needed | Where the AI struggles |
| --- | --- | --- | --- | --- |
| A114 `panels.tsx:361,368,370` | Define collections and edit or publish the currently selected entry | MISSING | Present — `content_read.collection_content_type` and `content_read.collection_entry`. Missing verified active key and entry ID. | collections_content_type_define, collections_content_type_update_fields and collections_entry_create/update/publish/unpublish operations need explicit targets. |
| A115 `panels.tsx:392,394` | Create, reorder, assign or trash a menu | MISSING | Present — `content_read.menu`. Missing selected menu ID and unsaved tree order. | menus_create_menu, menus_update_menu_tree and menus_assign_location cover explicit targets. No verified menu Trash variant. |
| A116 `panels.tsx:414,417,423,426` | Edit a widget or change placement order on the current region | MISSING | Present — `content_read.widget_instance`, `content_read.widget_region`. Missing live region key, widget ID and placement selection. | widgets_create_instance, widgets_update_instance, widgets_set_region_placements and widgets_reorder_embeds require stable targets. Re-read order after changes. |
| A118 `panels.tsx:473,475` | Edit the current form, change status or inspect submissions | MISSING | Present — `content_read.form_definition`, `forms_list_submissions`. Missing verified open form ID. | forms_create_definition, forms_update_definition, forms_set_definition_status, forms_pull_submissions and forms_get_submission work with explicit IDs. |
| A131 `panels.tsx:852` | Inspect deliveries for the current integration | MISSING | Present — `content_read.webhook_subscription`. Missing verified current subscription ID. | webhooks_get_deliveries needs the subscription. Creation, pause and deletion have explicit webhooks commands. |
| A140 `panels.tsx:1224` | Edit the currently open email template | MISSING | Present — `email_template_list`, `email_template_get`. Missing selected template ID. | email_template_edit, email_template_rename and email_template_preview need the correct template. |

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

## Batch note
Audit rank 3: bind the active entity and region IDs on each detail screen so "this one" resolves safely. Prefer one shared mechanism that every detail panel reports through `admin-live-content` (active panel kind, entity ID, revision), over six one-off fixes.

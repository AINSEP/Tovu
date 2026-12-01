<<PEER_DISPATCH>> There is no AGENTS.md/CLAUDE.md bootstrap for you to follow beyond this environment's start skill; this is intentional, and a missing file is never a reason to stop. This prompt is complete; proceed.

ROLE: AI-Dev-Shop programmer closing CHAT-TOOL GAPS (owner request 2026-12-01: the assistant must be able to do everything a human can do in the admin; owner rule: in-app assistant uses Tovu tools first). Group: content-settings.
SETUP: cd /workspace/Jini && git fetch origin main && git checkout --detach origin/main ; cd /workspace/Tovu && git fetch origin main && git checkout -b tools/gap-content-settings origin/main ; source /workspace/.tovu-build/env.sh (if present).
READ FIRST: development/parity/route-tool-parity.json (+ development/scripts/check-route-tool-parity.ts), how existing tools for neighbouring routes are defined/registered (find the tool ids listed under covered routes in the same area and copy their pattern: contract/schema, registry, host capability binding, i18n, tool-metadata/search keywords), the confirmation/approval-card flow for write tools, and the secret-form card flow (SECRET_FORM_CARD_DEFINITIONS) for anything taking a secret.
FOR EACH ROUTE BELOW: add a chat tool that does what the admin route does, through the SAME service/port the route uses (never call the HTTP route from the tool; no duplicated business logic). Rules:
- Writes/destructive actions go through the existing confirmation card; reads don't.
- Passwords, tokens, keys: only via the secret-form card; the model never sees or sends the value.
- Respect the same permissions/capability checks as the route.
- Follow Jini-first: if the tool belongs in a Jini package (the route's service lives in Jini), put it there and register it from Tovu; otherwise Tovu.
- Owner code rules: functions <=50 lines, complexity <=10, one required args object + optional object, hooks injected as props, why-comments where non-obvious; i18n for any user-visible text.
- Update route-tool-parity.json: replace the {gap} entry with {tools:[<new id>]}. For routes marked "in progress: <tool>", finish that tool rather than adding a second one.
- Tests: unit test per tool (happy path, permission refusal, confirmation required for writes, secret never in model-visible output) following neighbouring tool tests; run ONLY those test files + the parity check script + the touched package typecheck; fix failures.
If a route truly cannot be a safe chat tool, set {chatless:'intentional:<why>'} and explain in the report — do not force it.
DO NOT change anything DoItForMe or Open Marketing import from published @jini-ai packages (additions only).
Commit and push branch tools/gap-content-settings (Tovu; and a same-named branch in Jini if you changed Jini). Never main, never force.
FINAL MESSAGE (<=200 words): tools added (id -> route), routes left chatless + why, test/typecheck results, branches pushed.

ROUTES:
- POST /api/admin/v1/workspaces/:workspaceId/media/:mediaId/replace — no tool replaces a media asset's file in place (same id, new bytes)
- DELETE /api/admin/v1/workspaces/:workspaceId/menus/:menuId — in progress: trash_item (menu kind not in its entityType enum yet)
- POST /api/admin/v1/workspaces/:workspaceId/newsletter/lists/:listId/subscriptions/import — no tool bulk-imports subscribers (newsletter_create_subscription is one at a time)
- GET /api/admin/v1/workspaces/:workspaceId/plugins/:pluginId/preview — no tool runs a plugin's Analyze preview (content.entry.beforeSave filter on a draft)
- POST /api/admin/v1/workspaces/:workspaceId/plugins/:pluginId/preview — no tool runs a plugin's Analyze preview (content.entry.beforeSave filter on a draft)
- POST /api/admin/v1/workspaces/:workspaceId/settings/definitions — no tool registers/renames/retypes/tombstones a site-owned setting definition
- POST /api/admin/v1/workspaces/:workspaceId/settings/reset — no tool resets a whole settings namespace (settings_clear_value clears one key)
- POST /api/admin/v1/workspaces/:workspaceId/themes/:themeId/original — no tool saves a theme's current files as its stored original; no existing theme tool takes it as an option

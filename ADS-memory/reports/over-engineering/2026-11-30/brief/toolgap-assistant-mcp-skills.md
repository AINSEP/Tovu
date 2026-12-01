<<PEER_DISPATCH>> There is no AGENTS.md/CLAUDE.md bootstrap for you to follow beyond this environment's start skill; this is intentional, and a missing file is never a reason to stop. This prompt is complete; proceed.

ROLE: AI-Dev-Shop programmer closing CHAT-TOOL GAPS (owner request 2026-12-01: the assistant must be able to do everything a human can do in the admin; owner rule: in-app assistant uses Tovu tools first). Group: assistant-mcp-skills.
SETUP: cd /workspace/Jini && git fetch origin main && git checkout --detach origin/main ; cd /workspace/Tovu && git fetch origin main && git checkout -b tools/gap-assistant-mcp-skills origin/main ; source /workspace/.tovu-build/env.sh (if present).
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
Commit and push branch tools/gap-assistant-mcp-skills (Tovu; and a same-named branch in Jini if you changed Jini). Never main, never force.
FINAL MESSAGE (<=200 words): tools added (id -> route), routes left chatless + why, test/typecheck results, branches pushed.

ROUTES:
- GET /api/admin/v1/workspaces/:workspaceId/assistant/settings — no tool reads the public site assistant settings (site.assistant.*; not a registered settings definition, so settings_get_effective cannot)
- PUT /api/admin/v1/workspaces/:workspaceId/assistant/settings — no tool turns the public site assistant on/off (site.assistant.*; not a registered settings definition, so settings_set_value cannot)
- DELETE /api/admin/v1/workspaces/:workspaceId/mcp-servers/:serverId/oauth — no tool disconnects an external MCP server's OAuth grant
- DELETE /api/admin/v1/workspaces/:workspaceId/mcp-servers/:serverId/tool-approvals/:toolName — no tool revokes an external MCP tool's 'Always allow' approval
- GET /api/admin/v1/workspaces/:workspaceId/mcp-servers/tool-approvals — no tool lists external MCP 'Always allow' approvals
- GET /api/admin/v1/workspaces/:workspaceId/skills — no tool lists installed skills with their enabled state
- DELETE /api/admin/v1/workspaces/:workspaceId/skills/:toolId — no tool uninstalls a skill
- PATCH /api/admin/v1/workspaces/:workspaceId/skills/:toolId — no tool enables/disables an installed skill

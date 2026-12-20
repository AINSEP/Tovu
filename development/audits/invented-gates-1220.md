# Tovu plugin and tool gate audit

Baseline `c1d88104d63ea1aaeb6d2dc5ac59fa3133eb4dab`. Locations refer to this baseline. Verdicts group related paths by behavior.

| File:line | What it gates | Verdict |
| --- | --- | --- |
| apps/website/src/features/agent-plugins/lifecycle.ts:156, apps/website/src/features/agent-plugins/set-enabled.ts:15, apps/website/src/server/runtime/composition/agent-plugin-service-ports.ts:80 | Maturity blocks manual enable, provider-face sync and connect defaults | REMOVE |
| apps/website/src/server/runtime/boot/bootstrap.ts:61 | Maturity forcibly disables enabled installations at boot | REMOVE |
| apps/website/src/server/runtime/composition/site-portability.ts:19 | Maturity forces restored plugin activation off | REMOVE |
| apps/website/src/features/agent-plugins/tool-registrations.ts:64 | Search description tells agents to refuse to enable, connect or use Soon plugins | REMOVE |
| apps/website/src/features/agent-plugins/bundled-catalog.ts:24 | First-boot activation is limited to a named subset of bundled plugins | REMOVE |
| development/plans/2026-12-11-ai-stress-briefs.md:204,209 | Stress brief implies a separate admission step before installed extension and federated fixture tools can dispatch | REMOVE |
| apps/website/src/features/theme/validation/validate-theme-package.ts:9 | Jini's theme v2 manifest validator rejects unknown keys | UNSURE — shared validator, Jini follow-up |
| apps/website/src/features/agent-plugins/executable-tools/README.md:6, apps/website/src/server/inbound/assistant/agent-daemon-site-tools.ts:54 | Jini owns contribution projection and executable admission. The Tovu merge only deduplicates IDs | UNSURE — Jini follow-up for metadata-based refusals, retain integrity and containment |
| apps/website/src/assistant/external-mcp-connection-source.ts:132, apps/website/src/assistant/external-mcp-federation-runtime.ts:70 | Connection visibility and Jini's federated tool registration | UNSURE — determine which caller filters protect a private connection versus which require an extra tool grant |
| apps/website/src/assistant/playbook.ts:12,33 | 8 KiB auto-injection cap falls back to a callable tool pointer | REMOVE — Tovu byte cap removed from the playbook reader. The existing bundled argv budget test still covers the shipped playbook. |
| apps/website/src/server/inbound/assistant/agent-daemon-run-tool-access.ts:36, packages/contracts/src/assistant-native-fallbacks.ts:80 | Native subprocess capabilities and host setup before launching a selected agent | UNSURE — separate broad native shell grants from approved side effects and credential isolation |
| apps/website/src/features/agent-plugins/lifecycle.ts:168 | Supersession suppresses retired duplicate contributions ahead of duplicate-ID resolution | REMOVE — contribution loading no longer suppresses descriptors or packages based on supersession metadata. |
| apps/website/src/features/agent-plugins/admin-surfaces/README.md:20 | Admin contribution identity, contained reads, and executable integrity | KEEP real security — path traversal and executable integrity |
| apps/website/src/features/plugin-runtime/host-binding.ts:48 | Script-like package entries | KEEP real security — executable content isolation |
| apps/website/src/server/runtime/plugin-tier2/run-in-worker.ts:41 | Environment forwarded to plugin worker | KEEP real security — credentials out of agent children |
| apps/website/src/assistant/external-mcp-call-confirmation.ts:6 | Approval for federated calls with side effects | KEEP real security — approval cards |
| apps/website/src/features/theme/validation/validate-theme-package.ts:11,114 | Consent-aware scripts and source directory containment | KEEP real security — consent-first tracking and path traversal |
| apps/website/src/server/inbound/assistant/assistant-tool-access.ts:25 | Authority to persist changes in another owner's settings | KEEP real security — owner authorization |
| apps/website/src/assistant/external-mcp-connection-source.ts:128 | Sensitive connection diagnostics | KEEP real security — redaction |
| apps/website/src/features/agent-plugins/lifecycle.ts:249 | Outbound plugin lifecycle network binding | KEEP real security — SSRF |
| apps/website/src/server/inbound/assistant/agent-daemon-scope-attachments.ts:125, apps/website/src/features/plugin-runtime/install-tool-binding.ts:25 | Upload and package ingress bounds | UNSURE — resource bounds, separate from tool result row/byte caps |

| apps/website/src/assistant/mcp-federation/registrations.ts:239, apps/website/src/assistant/mcp-federation/presets.ts:43 | Published Jini federation requires operator tool lists and rejects selected advertised tools | UNSURE — Jini owns registration and call-time revocation; report the extra grants separately from connection ownership |
| apps/website/src/server/inbound/assistant/agent-daemon-scope-tools.ts:97, apps/website/src/assistant/site/visitor-frontend-control.ts:150 | Frontend-control output budgets of 64 KiB and 24 KB | REMOVE — both Tovu frontend-control output overrides removed. |
| apps/website/src/assistant/execution-mode-settings.ts:206 | Permanent-delete policy defaults off | REMOVE — live assistant and desktop calls no longer read the separate site grant. Per-action cards and authorization still apply. Legacy settings APIs still expose the stored value. |
| apps/website/src/assistant/public-assistant-settings.ts:19 | Visitors require the site to expose a public assistant | REMOVE — visitor availability defaults on. Explicit site disables and provider readiness still apply. |

Exact matches for the caller-refusal phrase did not appear in Tovu source. Strict Zod matches in the daemon are RPC envelopes, not package manifests. The catalog bootstrap ordering test covers ordering without injecting missing definitions. Local-owner Open mode, private routes, approvals and tracking remain outside the change set.

| Follow-up location | What it gates | Verdict |
| --- | --- | --- |
| apps/website/src/assistant/admin-command-surface.ts | Caller-based discovery filtering and global catalog omission for local access settings | REMOVE — both discovery filters removed. The authenticated owner can read, lock and unlock through the tools. |
| apps/website/src/assistant/approval-response-test-tool.ts | Agent answers to pending approval cards | KEEP — owner-approved test switch only. Set `TOVU_TEST_AGENT_APPROVAL_RESPONSE=1` in the server and daemon process environments to register the responder for each store. |
| apps/website/src/assistant/admin-command-surface.ts | Readiness and caller-based filtering for routine tools | REMOVE — tools remain discoverable. Routine operations retain their domain authorization and still require a routine service. |
| apps/website/src/assistant/tool-catalog-principal-scope.ts | Native daemon discovery hides write descriptors for read-only callers | REMOVE — serve the live run’s full catalog after bearer validation. The explicitly read-only execution path still enforces its contract. |

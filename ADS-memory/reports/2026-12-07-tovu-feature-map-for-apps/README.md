# Tovu feature map (12-07, for Jenzi and other apps copying Tovu)
Seed for the future Tovu docs/architecture/SKILL.md. Sent to jenzi-66 on 12-07.
W = apps/website/src, A = apps/admin/src.

- Skills: A/features/skills/*, W/features/skills/site-host.ts, W/server/runtime/composition/modules/skills.ts.
  - Skills are folders on disk (TOVU_SKILLS_DIR). Chat shows them through a composer capability source and promptWithSelectedSkills.
  - Jini: admin/screens/skills, agentic/skills, agent-plugins/react/installed-skills-composer-source.
- External MCP: A/features/providers/Providers.tsx, A/features/settings/ExternalMcpSettingsPanel.tsx, W/features/external-mcp/*, W/assistant/external-mcp-federation-runtime.ts, W/assistant/mcp-federation/*.
  - Jini: mcp/federation*, mcp/external/*, oauth, integrations/api-connections/hosted-mcp.
- Observability: W/server/runtime/composition/{provider-plugins,error-reporter,observability-export}.ts, A/lib/{browser-telemetry,admin-failure-channel}.ts.
  - Jini: provider-plugins/observability-{sentry,opentelemetry}, diagnostics/observability, core/errors/reporter.
- Source control and export: A/features/source-control, W/features/{source-control,site-backup,site-export}.
  - Jini: devops/source-control*, devops/backup, devops/static-export.
- Deploy: A/features/deployment/*, W/features/deployments/*.
  - Jini: devops/deploy*. Targets come in as agent-plugin contributions.
- Auth: W/features/{identity,member-login}, W/server/inbound/admin-http/owner-*-routes.ts. Jini: user-management.
- Database: W/server/runtime/composition/open-site-store.ts, W/platform/db/*. Jini: db/kernel. Per site: SQLite by default, pglite, or postgres.
- Storage: W/features/{object-storage,storage}. Jini: cms/media, platform/object-store.
- AI providers: A/features/settings/SettingsUi.tsx, A/lib/execution-settings.ts, W/assistant/{agents,byok-credential,execution-mode-settings}.ts.
  - Jini: agent-runtime (providers/credentials, model-discovery).
- Voice: A/features/voice-input/*, apps/desktop/src/speech/preload-speech.cts. window.tovuVoice is the gate.
- Plugin registry:
  - Regular plugin on/off state is the plugin_activations SQL table (W/features/plugin-runtime/repo.sqlite.ts). Plugin files are under <site>/plugins.
  - Agent plugins use activations.json (W/features/agent-plugins/layout.ts).
  - Reusable without Postgres: @jini-ai/plugins/host, /host/node, and /host/sql pluginActivationRepoFor.

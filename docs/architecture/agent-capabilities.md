# Governed agent capabilities

The agentic web thesis treats a site as a workspace agents can operate through structured capabilities. That fits the CMS where agents can discover the same operations that administrators use and invoke them under the same policy. For example, an agent can draft a page, preview the rendered result, and ask for approval at the point where an action affects the live site. A disposable copy is a useful extension for testing changes that combine content, themes, plugins or schema.

The existing [command surface](ai-assistant.md#from-a-feature-to-a-callable-tool) already aggregates domain registrations and applies policy at execution. Use that registry as the source for this catalog. The admin can use a descriptor to link to the corresponding screen or show why a capability is unavailable. Assistant discovery and protocol adapters can project the same descriptor into their own presentation or schema.

## Capability catalog

| Area | Inspect | Change or plan |
| --- | --- | --- |
| Content | `content_post_list`, `content_post_get` | `content_post_create`, `content_post_preview`, `content_post_update` |
| Media | `media_list_assets`, `media_where_used` | `media_upload_asset`, `media_update_metadata` |
| Themes | `theme_list`, `theme_read_file` | `theme_duplicate`, `theme_edit_file`, `theme_set_active` |
| Extensions | `plugins_list` | `plugins_install`, `plugins_set_enabled`, `plugins_uninstall` |
| Settings | `settings_list_definitions`, `settings_get_effective` | `settings_set_value`, `settings_clear_value` |
| Jobs | `routine_list`, `deployment_get_static_publish_status` | `routine_create`, `routine_set_enabled` where the desktop scheduler is available |
| Migrations | `database_get_schema_state`, `database_list_pending_migrations` | `database_plan_migrate_forward`, `database_execute_migrate_forward` |
| Diagnostics and site state | `database_get_health`, `recovery_get_status`, `sites_list` where local site management is available | `sites_start_site`, `sites_stop_site` where local site management is available |
| Recovery | `backup_get_capabilities`, `backup_list_restore_points` | `backup_create_restore_point`, `backup_plan_restore`, `backup_execute_restore` |

These IDs are examples from the registered inventory. Themes, provider availability, workspace policy, and the active runtime can change what a caller can use.

A reusable descriptor should give each operation a stable ID, a summary, typed inputs and outputs, a resource scope, and its effect on site state. Discovery should expose required permissions, supported surfaces, approval requirements and any paired preview, planning or recovery operation. Execution should resolve the authenticated principal, apply scope and current policy, and return a bounded result with an audit reference where available. Credentials should remain in the owning service and be represented by references through the capability boundary.

Start with content preview and an approval-bound operation to verify that discovery and invocation agree across admin and assistant surfaces. Extend to a disposable site copy before opening multi-step theme, extension or migration changes to coding agents. Treat access to visitor chat as a separately configured policy and require the same workspace isolation and authorization when a new protocol is added.

---
name: database-health
description: Diagnose a database warning, schema drift, or pending migrations in the admin. Read-only.
---

# Check database health

For each `toolId` below, call `execute_delegated_tool` with that ID and put the arguments in `input`. Use `describe_tool` to check the arguments first.

1. Run `database_get_health` and `database_get_schema_state` for the current site. Report whether the database answers, whether its migration table can be read, and the two schema versions and tags when available. If a check fails or permission is missing, say which result is unavailable. Use `assistant_admin_screen_link` with `path: "database"` to point the operator to the existing Database screen.
2. If the migration table is readable, run `toolId:"content_read.database_pending_migration"` and report the number of outstanding migrations. If the tool fails, report that the count is unavailable. A successful connection alone does not establish that the schema is current.
3. Use the returned drift status to explain the next step.

| Status | What to tell the operator |
| --- | --- |
| In sync | The recorded identities agree. Report pending migrations separately if any were returned. |
| Behind | Review the **Migrate forward** tab for the plan and restore point requirements. |
| Ahead | Have the site administrator check which application version is running. |
| Diverged | Ask the site administrator to check the schema lineage and recovery options before making further changes. |
| Unknown | Show which version or check was unavailable. Recheck after the database is reachable. |

Keep the health check read-only. If the operator later requests a migration or restore, hand off to the existing approval flow.

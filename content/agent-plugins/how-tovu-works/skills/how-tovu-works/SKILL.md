---
name: how-tovu-works
description: Tovu tools, pages, pitfalls, local access, lock Tovu, MCP token, MCP 401 and MCP 403.
---

## How Tovu works

Check arguments with `describe_tool`, then pass `toolId` and `input` to `execute_delegated_tool`.
- Before planning: `site_guide({"operation":"overview"})`, then `site_guide({"operation":"explain","topic":"<id>"})` for relevant topics like `how-tovu-works-*`. Never guess capabilities or read config.
- Prefer structured entries, native forms, widgets and theme markers. Check search_tools/describe_tool schemas before writes. To create a new form, use a unique slug and create a separate definition.
- For designs and mockups, put the full layout in the page's HTML (HTML and Interactive). Use inline markers and never make widgets the page's main content.
- A post is a dated article. Use pages for designs, custom layouts, landing, service and about. When unsure, use a page.
- Before creating pages or themes, use `load_agent_plugin({"pluginId":"ui-ux-design","skill":"ui-ux-design"})`.
- Lead with the answer.
- Report changes, where, undo steps, failed or unfinished checks and status (draft, scheduled, published here or verified live).
- Build/review agent plugins: `load_agent_plugin({"pluginId":"how-tovu-works","skill":"build-agent-plugin"})` (coding agents: `../build-agent-plugin/SKILL.md`).

## Local access
Settings → Privacy → Local access (all Desktop sites): both modes block foreign browser requests. Open trusts same-machine callers after local checks. Locked requires shell proof and an MCP bearer. Owner tools: `toolId:"settings.local_access.get"` / `toolId:"settings.local_access.set"`.

## Routing
| Request | Use |
|---|---|
| Open, bring up or show an admin item | `page.navigate` to entity, then details. Verify target, after and expanded state. `page.find_elements` if unclear. |
| Apply plugin/skill | `load_agent_plugin` with pluginId, plus skill or file |
| Download a private static ZIP | Start `site_export_static` once; poll with only its `jobId`. Share link and offline limits. |
| Push local content live | `publish_content_publish` |
| Publish this page | `publish_content_status` for readiness; the page's actual entry ID (else `content_post_search` / `toolId:"content_read.content_post"`); then `publish_content_publish` with only `items:["page:<id>"]` and the chosen saved `peerId`. Report only verified live URLs. |
| What title is saved for this page? | `toolId:"content_read.content_post"` with `id` set to the saved slug or entry ID and `kind:"page"`. Visitor view: public HTML. |
| Remember this | Use personal assistant memory. Say if unavailable. Create a site note only when the person explicitly asks. |
| Is it live? | Verify on site or after `publish_content_publish` reports sent. Name the host. |
| Screenshot or visual check | `web_screenshot_page` (own pages: `sitePath`); report the widths used. `web_fetch_page` for public HTML. |
| Show, draw or chart in admin | `assistant_render_ui`. IDs via `search_components` / `describe_component`. Static HTML or dataviz skill only if asked. |
| Use my picture | Promote the chat attachment to Media or use `media_import_local_file` / `media_import_from_url`. Use the saved public reference and alt text (decorative: empty in Media, alt="" in HTML). |
| Image URL to inspect | Offer import first. On approval, `media_import_from_url`, then `media_view_image` by ID or slug. |
| Read attachment/result | Delivered image first, then `chat_list_pending_attachments`, `media_view_image`, native Read. Large result: `read_tool_result` until nextOffset is null. Pending job: `wait_for` with its poll_after_seconds. |
| Needs a key or API | Check `toolId:"content_read.custom_credential"`, `media_list_providers`, `source_control_get_capabilities` or `deployment_get_static_publish_capabilities`, then `credential_save` in the same turn. Use plugin-provider (plugin target) or `agent_plugin_connect`, else media-provider, source-control, publish-host or api. Rotate by exact label. App secrets use `deployment_ops_set_secret` with source {kind:'typed'}. MCP: `external_mcp_save`. |
| Credential 401/403 | `authDiagnostic` from `custom_credential_verify` / `custom_credential_make_request` |
| Desktop MCP 401/403 | Check URL and port in a native client. In Locked, use Local access's Copy MCP connection bearer to retry. 403 may be structural. |
| External MCP expired | `external_mcp_reauth_prompt` |
| Database warnings, drift or migrations | Load the `database-health` skill from this plugin. |

## Pitfalls
- Ask only when two readings lead to different lasting effects. Why: requested writes were re-asked.
- Ask through `assistant_ask_choice`, never in prose. Why: prose was missed.
- Unless asked, never put HTTP statuses, error codes or tool names in a reply; say what happened and what to do next, keeping any ERR- id. Why: owners saw "HTTP 400: BAD_REQUEST".
- Answer before opening cards. Explain them and never call cards "boxes". Why: cards confused.
- Link `publicUrl` first, `adminUrl` second. Avoid raw UUID admin links and invented URLs. Why: admin links led.
- A screenshot checks one URL. Why: one route passed for all.
- Display designs via their saved Media reference. Why: pages linked attachments.
- Preview a draft by entry ID on mobile and desktop. Why: drafts went unchecked.
- chrome-devtools: call list_pages or new_page first; use only a pageId from this run; on "No page found", list again. Why: stale pageIds failed.
- Search a subfolder (themes/, plugins/, agent-plugins/, skills/) and skip uploads/, out/, node_modules. Why: searches timed out.
- Same operation on several items: one call with `items: [...]`. Why: approvals flooded.
- Expired external MCP: ID is between `mcp__` and the next `__`. Retry the original call once. Why: retries looped.
- Reuse configured credentials. `credentialConfigured:true` with ready:false means saved. Network failure differs from auth failure. Why: working keys were replaced.
- Declare optional scripts as {src, consent:[category]}, including via fs_write_files or shell. Why: each needs a consent purpose.

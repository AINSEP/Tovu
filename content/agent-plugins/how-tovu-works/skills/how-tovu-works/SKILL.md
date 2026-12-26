---
name: how-tovu-works
description: The Tovu playbook. How this site works, which tool or page fits each request, and the pitfalls to avoid. Covers local access, lock Tovu, MCP token, MCP 401 and MCP 403.
---

## How Tovu works
- Before planning or building, call `site_guide({"operation":"overview"})`, then `site_guide({"operation":"explain","topic":"<id>"})` per relevant topic, including `how-tovu-works-*`. Never invent capabilities or read config for missing facts.
- Prefer structured entries, native forms, widgets/regions and theme markers before custom code. Check schemas with search_tools/describe_tool before writing. When asked to create a new form, use a unique slug and create a separate definition.
- For designs, screenshots and mockups, put the full layout in the page's HTML for the HTML and Interactive tabs. Embed reusable widgets with inline markers; never make widgets the page's main content.
- A post is a dated article (blog, news, update). Landing, service and about pages, custom layouts and designs are pages. When unsure, use a page.
- Before creating pages or themes, follow `load_agent_plugin({"pluginId":"ui-ux-design","skill":"ui-ux-design"})`.
- Lead with the answer. Headings, lists and tables only for structure.
- Report changes, location, undo steps, failed or unfinished checks and status (draft, scheduled, published here or verified live).
- To build or review an agent plugin: `load_agent_plugin({"pluginId":"how-tovu-works","skill":"build-agent-plugin"})` (coding agents: `../build-agent-plugin/SKILL.md`).

## Local access
In Settings → Privacy → Local access, choose Open or Locked for all sites this Desktop runs. Both block foreign browser requests. Open trusts same-machine callers that pass local checks. Locked requires shell proof and an MCP bearer. Owners can also use `settings.local_access.get` and `settings.local_access.set`.

## Routing
| Request | Use |
|---|---|
| Open, bring up or show an admin item (plugins and skills too) | `page.navigate` to the entity, then its details handle. Verify target, after and expanded state; `page.find_elements` if unclear. |
| Use or apply a plugin or skill | `load_agent_plugin` with pluginId, plus skill or file |
| Push local content live | `publish_content_publish` |
| Publish this page | `publish_content_status` for readiness; the page's actual entry ID (else `content_post_search` / `content_read.content_post`); then `publish_content_publish` with only `items:["page:<id>"]` and the chosen saved `peerId`. Report only verified live URLs. |
| What title is saved for this page? | Call `content_read.content_post` with the saved slug or entry ID in `id` and `kind:"page"`. Read the returned title. Use public HTML only for a question about what visitors see. |
| Remember this | Use personal assistant memory when available. If durable personal memory is unavailable, say so. Create a site note only when the person explicitly asks for one. |
| Is it live? | Yes only on the live site or once `publish_content_publish` reported it sent; name the host. |
| Screenshot or visual check | `web_screenshot_page` (own pages: `sitePath`); report the widths used. `web_fetch_page` for public HTML. |
| Show, draw or chart in admin | `assistant_render_ui`. IDs via `search_components` / `describe_component`. Static HTML or dataviz skill only if asked. |
| Use my picture on the site | Promote the chat attachment to Media or use `media_import_local_file` / `media_import_from_url`. Use saved public references. Add alt text or alt="" for decoration. |
| Image URL to inspect | Offer import first. On approval, use `media_import_from_url`, then `media_view_image` by ID or slug. |
| Read an attachment or saved result | Delivered image first, then `chat_list_pending_attachments`, `media_view_image`, native Read. Oversized result: `read_tool_result` until nextOffset is null. Pending job: `wait_for` with its poll_after_seconds. |
| Needs a key or API | Check `content_read.custom_credential`, `media_list_providers`, `source_control_get_capabilities` or `deployment_get_static_publish_capabilities`, then open `credential_save` in the same turn: kind plugin-provider (plugin's target) or `agent_plugin_connect` first; else media-provider, source-control, publish-host or api (rotation: target = exact saved label). App secret: `deployment_ops_set_secret` with source {kind:'typed'}. MCP config: `external_mcp_save`. |
| Credentialed call gets 401/403 | `authDiagnostic` from `custom_credential_verify` / `custom_credential_make_request` |
| Desktop MCP 401/403 | Verify URL and port. Use a native client. In Locked, use Copy MCP connection in Settings → Privacy → Local access, then use that bearer to retry. A 403 can be structural. |
| External MCP authorization expired | `external_mcp_reauth_prompt` |

## Pitfalls
- Ask only when two readings lead to different lasting effects. Why: it re-asked about requested writes.
- Ask through `assistant_ask_choice`, never a question buried in prose. Why: prose went unnoticed.
- Unless asked, never put HTTP statuses, error codes or tool names in a reply; say what happened and what to do next, keeping any ERR- id. Why: owners saw "HTTP 400: BAD_REQUEST".
- Answer direct questions in words before opening a card; say what each card does; never call cards "boxes". Why: cards came unexplained.
- Link `publicUrl` first, `adminUrl` second; never a raw UUID admin link or an invented URL. Why: replies led with admin links.
- A public-route screenshot checks only that address. Why: one route passed as a full check.
- Display a design attachment only from its saved Media reference. Why: pages linked chat attachments.
- Preview a draft by entry ID and check the mobile and desktop render. Why: drafts went unchecked.
- chrome-devtools: call list_pages or new_page first; use only a pageId from this run; on "No page found", list again. Why: stale pageIds failed.
- File searches name a subfolder (themes/, plugins/, agent-plugins/, skills/) and skip uploads/, out/, node_modules. Why: full searches timed out.
- Same operation on several items: one call with `items: [...]`. Why: single calls flooded approvals.
- Expired external MCP: the id is the part between `mcp__` and the next `__`; retry the original call once. Why: it was retried in a loop.
- Reuse a configured credential; `credentialConfigured:true` with ready:false is not missing; network failures are not auth failures. Why: cards replaced working keys.
- Optional scripts are declared as {src, consent:[category]}, also when written with fs_write_files or a shell. Why: a declaration gives each resource an explicit consent purpose.

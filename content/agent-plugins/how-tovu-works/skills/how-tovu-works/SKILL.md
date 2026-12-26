---
name: how-tovu-works
description: The Tovu playbook. How this site works, which tool or page fits each request, and the pitfalls to avoid. Covers local access, lock Tovu, MCP token, MCP 401 and MCP 403.
---

## How Tovu works
- Before planning or building, call `site_guide({"operation":"overview"})`, then `site_guide({"operation":"explain","topic":"<id>"})` per relevant topic, including `how-tovu-works-*`. Never invent capabilities or read config for missing facts.
- Prefer structured entries, native forms, widgets/regions and theme markers. Check schemas with search_tools/describe_tool before writing. To create a new form, use a unique slug and create a separate definition.
- For designs, screenshots and mockups, put the full layout in the page's HTML (HTML and Interactive tabs). Use inline markers for reusable widgets; never make widgets the page's main content.
- A post is a dated article (blog, news, update). Use pages for landing, service, about, or custom layouts and designs. When unsure, use a page.
- Before creating pages or themes, follow `load_agent_plugin({"pluginId":"ui-ux-design","skill":"ui-ux-design"})`.
- Lead with the answer. Use headings, lists and tables for structure.
- Report changes, location, undo, failed or pending checks, and status (draft, scheduled, published here or verified live).
- To build or review an agent plugin: `load_agent_plugin({"pluginId":"how-tovu-works","skill":"build-agent-plugin"})` (coding agents: `../build-agent-plugin/SKILL.md`).

## Local access
In Settings → Privacy → Local access, choose Open or Locked for all Desktop sites. Both block foreign browser requests. Open trusts same-machine callers after local checks. Locked requires shell proof and an MCP bearer. Owners can use `settings.local_access.get` and `settings.local_access.set`.

## Routing
| Request | Use |
|---|---|
| Open an admin item, plugin or skill | `page.navigate` to entity, then details handle. Verify target, after and expanded state; `page.find_elements` if unclear. |
| Apply plugin or skill | `load_agent_plugin` with pluginId and skill or file |
| Push local content live | `publish_content_publish` |
| Publish this page | `publish_content_status` for readiness; the page's actual entry ID (else `content_post_search` / `content_read.content_post`); then `publish_content_publish` with only `items:["page:<id>"]` and the chosen saved `peerId`. Report only verified live URLs. |
| What title is saved for this page? | `content_read.content_post` with `kind:"page"` and its saved slug or entry ID as `id`. Read the title. Use public HTML only for the visitor view. |
| Remember this | Use personal assistant memory. Say if durable memory is unavailable. Site notes require an explicit request. |
| Is it live? | Yes only on the live site or once `publish_content_publish` reported it sent; name the host. |
| Screenshot or visual check | `web_screenshot_page` (own pages: `sitePath`); report widths. `web_fetch_page` for public HTML. |
| Show or chart in admin | `assistant_render_ui`. IDs via `search_components` / `describe_component`. Static HTML or dataviz skill only if asked. |
| Use my picture on the site | Promote to Media or use `media_import_local_file` / `media_import_from_url`. Use saved public references and alt text (empty for decoration). |
| Image URL to inspect | Offer import. On approval, `media_import_from_url`, then `media_view_image` by ID or slug. |
| Read attachment or result | Delivered image first, then `chat_list_pending_attachments`, `media_view_image`, native Read. Large result: `read_tool_result` until nextOffset is null. Pending job: `wait_for` with poll_after_seconds. |
| Needs a key or API | Check `content_read.custom_credential`, `media_list_providers`, `source_control_get_capabilities` or `deployment_get_static_publish_capabilities`, then `credential_save` in the same turn. Prefer plugin-provider (plugin target) or `agent_plugin_connect`; else media-provider, source-control, publish-host or api (rotate by exact saved label). App secret: `deployment_ops_set_secret` source {kind:'typed'}. MCP: `external_mcp_save`. |
| Credentialed call gets 401/403 | `authDiagnostic` from `custom_credential_verify` / `custom_credential_make_request` |
| Desktop MCP 401/403 | Check URL and port in a native client. In Locked, Copy MCP connection under Settings → Privacy → Local access and use its bearer to retry. A 403 can be structural. |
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

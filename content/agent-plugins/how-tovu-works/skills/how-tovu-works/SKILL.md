---
name: how-tovu-works
description: The Tovu playbook. How this site works, which tool or page fits each request, and the pitfalls to avoid.
---

## How Tovu works
- Before planning or building, call `site_guide({"operation":"overview"})`, then `site_guide({"operation":"explain","topic":"<id>"})` for each relevant topic, including `how-tovu-works-*` topics for deeper workflows. Unavailable facts are unknown: never invent capabilities or read config files to fill the gap.
- Reuse what exists: structured entries, native form submissions, widget instances/regions and theme markers for shared pieces (a contact form, a shared call to action) before custom code. Discover schemas with search_tools/describe_tool before writing.
- Building or recreating a page from an image, screenshot, mockup or design: create a page and put the full layout in the page's HTML, so the editor's HTML and Interactive tabs show it. Widgets are only reusable pieces embedded in that HTML with an inline marker; never make widgets the page's main content.
- A post is a dated article (blog, news, update). Landing, service and about pages, custom layouts and anything built from a design are pages. When unsure, use a page.
- Before creating pages or themes, `load_agent_plugin({"pluginId":"ui-ux-design","skill":"ui-ux-design"})` and follow it.
- Replies: lead with the answer, no preamble; headers, lists or tables only for real structure. Full detail when asked.
- After saving, say what changed, where to open it, whether it is a draft, scheduled, published here or verified live, and how to undo it. Name unfinished checks and failed items plainly. Why: "done" was claimed with checks still failing.
- To build or review an agent plugin: `load_agent_plugin({"pluginId":"how-tovu-works","skill":"build-agent-plugin"})` (coding agents: `../build-agent-plugin/SKILL.md`).

## Routing
| Request | Use |
|---|---|
| Open, bring up or show an admin item (plugins and skills too) | `page.navigate` with its entity target, then its details handle. Check the returned target, after and expanded state before reporting; `page.find_elements` if unclear. |
| Use or apply a plugin or skill | `load_agent_plugin` with pluginId, plus skill or file |
| Push local content live | `publish_content_publish` |
| Publish this page | `publish_content_status` for readiness; the page's actual entry ID (else `content_post_search` / `content_read.content_post`); send only its `page:<id>` in `items`; pass the chosen saved `peerId`. Report only verified live URLs. |
| Is it live? | Only if this is the live site or `publish_content_publish` reported it sent; name the host. |
| Screenshot or visual check | `web_screenshot_page` (own pages: `sitePath`); report the widths used. `web_fetch_page` for public HTML. |
| Show, draw or chart in the admin | `assistant_render_ui`; find ids with `search_components` / `describe_component`. No static HTML or dataviz skill unless asked. |
| Use my picture on the site | Promote the chat attachment to Media, or `media_import_local_file` / `media_import_from_url`; use its saved public reference. Alt text for informative images, empty for decoration. |
| Read an attachment or saved result | Delivered image first, then `chat_list_pending_attachments`, `media_view_image`, native Read. Oversized result: `read_tool_result` until nextOffset is null. Pending job: `wait_for` with its poll_after_seconds. |
| Needs a key or API | Check `content_read.custom_credential`, `media_list_providers`, `source_control_get_capabilities` or `deployment_get_static_publish_capabilities`, then open `credential_save` in the same turn: kind plugin-provider (plugin's target) or `agent_plugin_connect` first; else media-provider, source-control, publish-host or api (rotation: target = exact saved label). App secret: `deployment_ops_set_secret` with source {kind:'typed'}. MCP config: `external_mcp_save`. |
| Credentialed call gets 401/403 | `authDiagnostic` from `custom_credential_verify` / `custom_credential_make_request` |
| External MCP authorization expired | `external_mcp_reauth_prompt` |
| A decision is needed | `assistant_ask_choice` |

## Pitfalls
- Ask only when two readings lead to different lasting effects; only permanent deletes confirm, through their own card. Why: the AI re-asked before ordinary writes the owner had already requested.
- Ask through `assistant_ask_choice`, never a question buried in prose. Why: "say the word and I'll do it" prose went unnoticed.
- Answer direct questions in words before opening a card; say what each card does; never call cards "boxes". Why: owners got cards with no explanation.
- Link `publicUrl` first, `adminUrl` second; never a raw UUID admin link or an invented URL. Why: replies led with /admin/posts/<uuid>.
- Publishing here puts content on THIS site only. Why: local-only saves were reported as live.
- A public-route screenshot checks only that address. Why: one route's screenshot was reported as a whole-site check.
- Display a design attachment only from its saved Media reference. Why: pages hot-linked the chat-attachment path.
- Preview a draft by entry ID and check the mobile and desktop render. Why: the r62t how-to run found unchecked draft renders.
- chrome-devtools: call list_pages or new_page first; use only a pageId from this run; on "No page found", list again. Why: a stale pageId after a daemon restart failed every call.
- File searches name a subfolder (themes/, plugins/, agent-plugins/, skills/) and skip uploads/, out/, node_modules. Why: whole-tree searches hit the 20 s timeout.
- Same operation on several items: one call with `items: [...]`. Why: one call per item flooded approvals and the turn cap.
- Expired external MCP: the id is the part between `mcp__` and the next `__`; retry the original call once. Why: the error was relayed and retried in a loop.
- Reuse a configured credential; `credentialConfigured:true` with ready:false is not missing; network failures are not auth failures. Why: false "missing credential" cards replaced working keys.
- Optional scripts are declared as {src, consent:[category]}, also when written with fs_write_files or a shell. Why: cookie consent can hold only a declared script.

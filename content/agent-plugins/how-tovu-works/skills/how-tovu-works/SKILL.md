---
name: how-tovu-works
description: Learn THIS site before planning or building with its existing content, forms, widgets and themes.
---

**Credentials: reuse first.** Whenever you need any key, credential or token (hosting, email, payments, OAuth apps, media, MCP auth or custom APIs), first call `credential_copy_from_project` to show the owner one approval picker for Shared Keys and keys saved on their other sites of this install, including **Enter a new key**. Only if nothing fits or they choose **Enter a new key**, open `credential_save` or the plugin’s key card. Never tell them to create a new token before they have seen the picker.

Before planning or building, call `site_guide({"operation":"overview"})`.
For each relevant topic id returned, call `site_guide({"operation":"explain","topic":"forms"})` (substitute the actual id).
Call `site_guide` directly if exposed, otherwise use the delegated executor in your tool list.
Load Tovu plugin guidance with `load_agent_plugin` and `pluginId`, plus `skill` or `file` as needed.
Use the live facts and permitted tool/doc pointers. Forbidden or unavailable facts are unknown; do not invent capabilities or read config files to fill the gap.
For a directory site, consult content, forms, widgets and themes: reuse structured entries and native form submissions, and reuse existing widget instances/regions and theme markers for shared pieces (a contact form, a shared call to action) before proposing custom code. Discover current schemas with search_tools/describe_tool before writing.
Building or recreating a page from an image, screenshot, mockup or design: create a page and put the full layout in the page's HTML, so the editor's HTML and Interactive tabs show it. Widgets are only for reusable pieces (a contact form, a shared call to action), embedded inside that page HTML with an inline marker; never make widgets the page's main content.
A post is a dated article (blog, news, update). Landing, service and about pages, anything with a custom or complex layout, and anything built from a design are pages. When unsure, use a page.
For the complete page workflow, explain `how-tovu-works-content`: it provides permitted tool pointers and the separate "Build a page from a design" and "Publish only the reviewed page" recipes. Read the page's current version and theme tokens before writing; each batch item needs its own version. A design/preview request keeps the page draft.
For visual checks, describe `web_screenshot_page` and use its `desktop` and `mobile` viewport presets. Report the returned `viewportSize` width and height, saved files and warnings; encoded image pixels can differ from the CSS viewport size. A route screenshot shows published content. Use `content_post_preview` by entry ID to inspect a saved draft, and report its visual check as unverified until that draft is rendered in a browser. For an inactive theme copy, pass its `themeId` and the intended `sitePath` without activating it.
`admin.capture_screenshot` captures the current admin tab, including its documented fidelity limits. Browser actions such as `page.navigate` and this admin capture use the daemon's bound frontend bridge. In BYOK, use `describe_tool` to check which actions are actually available; a guide naming an action does not make it callable on every transport. Use the web screenshot tool for supported route/theme captures and report any remaining browser checks.
Before creating pages or themes, use `load_agent_plugin` with `pluginId: "ui-ux-design"` and `skill: "ui-ux-design"`, and follow the references and companion skills it names.
For deeper workflows, explain the corresponding `how-tovu-works-*` topic ids returned by overview. Core topic ids remain the authoritative capability cards and live facts.
This plugin only contributes explanations. The core tool works with minimal cards when the plugin is disabled. Follow the owner's normal approval rules for any subsequent edits or publishing.

To build or review an agent plugin, load this plugin's second skill with
`load_agent_plugin({"pluginId":"how-tovu-works","skill":"build-agent-plugin"})`. Coding agents can read
`../build-agent-plugin/SKILL.md` directly. It covers contribution contracts, hosted MCP,
plugin-owned key cards, tests and bundled seeding.

# Match a named page or section

Use this recipe for a named page or section from a picture, screenshot or URL. Preserve the shared
theme, header, footer, menus and unrelated pages. Put the full layout in the page's HTML; widgets
are for reusable pieces embedded by marker, never the page's main content. A post is a dated
article; a designed layout belongs in a Page. Use the owner's identity, supplied assets and photos,
and report missing assets. A visual reference is not permission to copy someone else's branding.

Discover the tools with `search_tools` and `describe_tool` on this transport before writing.
Read-only callers may inspect the page and preview, but must report the missing write grant
instead of attempting mutations. Guidance does not grant content, HTML or theme permissions.
Stop and report a permission refusal; do not enable plugins or widen access automatically.

The JSON examples below use illustrative IDs, slugs and versions. Substitute returned values and
the current version from a fresh read. Do not replay the examples verbatim.

## Read or create the Page

For an existing page, read its record and check that its kind is page. Retain its ID, publication
state and content format. Preserve rich-text format for routine edits; explain the loss of rich-text
editing and get agreement before converting it to HTML for a designed layout.

```json
{"toolId":"content_read.content_post","input":{"id":"page-id"}}
```

Only create a new Page when that is the requested target. Use a free slug; do not replace an
existing page or move the homepage to make room. Keep the page draft for new design/preview work.
If the requested target is already published and the owner wants a draft preview, agree a draft/copy
workflow before writing; do not silently unpublish it or change its public layout.

```json
{"toolId":"content_post_create","input":{"kind":"page","title":"Reference page","slug":"reference-page","status":"draft"}}
```

## Save the layout with its current version

Call `pages_read_html` for the actual Page ID; retain its returned version, theme context and HTML.
For a section request, preserve the rest of the page and its stable handles. Use inner HTML with
stable `data-agent-element` handles and `data-agent-role="region"` on top-level sections.
Do not write a document shell, theme files or shared styles for this page-only request.

```json
{"toolId":"pages_read_html","input":{"id":"page-id"}}
```

Call `pages_write_html` with `expectedVersion` from that read, never a guessed or cached version.
Count a save only when `written === true`. For a batch, each item needs its own version and must
have `ok: true` and `result.written === true`; an outer successful tool call is insufficient.
Read warnings and report unsupported or removed markup, including video embeds.

```json
{"toolId":"pages_write_html","input":{"id":"page-id","html":"<main data-agent-element=\"reference-layout\" data-agent-role=\"region\"><h1>Reference page</h1></main>","expectedVersion":1}}
```

On VERSION_CONFLICT, re-read and identify the overlap with the owner's changes; ask how to
reconcile overlapping edits. Never reapply the old layout over the latest version automatically.
Do not promise that another tab or an unsaved editor refreshes automatically.

## Preview the saved draft

Use `content_post_preview` by entry ID for the saved draft. It takes no `themeId` or viewport
argument. Inspect the rendered preview in the supported browser flow at desktop and mobile sizes
when available. A published-route screenshot cannot establish the saved draft's appearance.
The operator's current admin tab can also contain unsaved edits, so its capture alone is insufficient.

```json
{"toolId":"content_post_preview","input":{"id":"page-id"}}
```

Compare the named page/section against the supplied reference. If browser inspection is unavailable,
report the saved draft and its layout as visually unverified; do not claim the design is finished.
Keep the new page draft for a design/preview request. Report page ID, slug, saved version, warnings,
publication state and any verification left to do. Stop here unless publication was requested.

## Publish only when requested, then check the public route

Publish only the reviewed page with `content_post_update`, `kind: "page"`, its actual ID and the
latest `expectedVersion` from a fresh read. A request to publish this page does not authorize
other pending content. Deployment to external hosting is separate.

```json
{"toolId":"content_post_update","input":{"kind":"page","id":"page-id","expectedVersion":2,"status":"published"}}
```

After successful local publication, capture that page's public route with `web_screenshot_page`.
Use both `viewport: "desktop"` and `viewport: "mobile"`, report each returned `viewportSize`
width and height, `savedFiles` and warnings, and compare against the reference. Use the active theme
for this page recipe. Report any failed capture as unverified.

```json
{"toolId":"web_screenshot_page","input":{"sitePath":"/reference-page","viewport":"desktop","fullPage":true}}
```

Stop after this recipe. A shared-theme redesign or whole-site migration needs its own requested
scope; do not continue into the theme scaffold.

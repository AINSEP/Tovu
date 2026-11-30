# Tovu write shapes for site-import

Version: 1.1.0 (2026-11-30), split from the skill's content-mapping reference 1.1.0.

The portable reference (`load_agent_plugin` with `pluginId: "site-import"`, `file: "references/content-mapping.md"`)
owns the rules: slugs, idempotency, media, posts, pages, body conversion, links, SEO, menus,
redirects and batching. This file adds Tovu's exact tool inputs under the same section numbers,
and Tovu's local-folder conversion. Field names are the tools' own input names.

## Local-folder sources (Tovu Theme Part B)

Load this file when Part B needs it, including before forming the cutover proposal for its choice
card, without starting the public crawl; do not run site-import's public-URL
crawl or scope questionnaire. The dropped folder remains read-only. Paths come from
`fs_list_files { root: "custom" }`; resolve each asset relative to the HTML/CSS file that uses it,
then normalize to a root-relative source path. Never widen roots or bypass a denied path.

- Use `media_import_local_file { root, path, alt }` for images/video, in `items` batches.
  Keep a source-path → `{id, publicUrl}` map, including CSS backgrounds and each `srcset` candidate;
  URL sources still use §3. Both importers support sanitized SVG, PNG/JPEG/GIF/WebP/AVIF and MP4/WebM.
- Fonts and theme-only ICO files use `theme_import_local_file { themeId, path, root, sourcePath }`;
  `path` is the destination, `sourcePath` is relative to the selected source root.
- Use §5's inner-HTML Page contract and stable region handles. Preserve layout classes with
  matching family shells/partials/styles in the theme; no theme chrome inside Page bodies.
- Stage imports at free addresses. Update a verified prior import by entry ID and current version.
  Put any proposed move, replacement, theme switch and local publication on the existing choice card.
  Apply only the changes it names and the owner approves. Keep the current homepage and menu serving
  until the approved switch. Assign custom templates only after the approved theme switch;
  templates validate against the active theme.
- Inspect every batch result. Name refused assets and incomplete pages; source paths are never
  rewritten on disk.

## 1. Addresses (slugs)

Tovu serves every page and post at `/<slug>`: one flat namespace, no folders. A slug is
lower-case letters, digits and dashes, at most 120 characters, and never `admin` or `api`.

- Stage imports at free addresses. Update a verified prior import by entry ID and current version.
  Put any proposed move, replacement, theme switch and local publication on the existing choice card.
  Apply only the changes it names and the owner approves.

## 2. Idempotency

For both public-URL and local-folder imports, idempotency requires provenance: retain the
source-URL/source-path → saved-id mapping from successful creates in this conversion or a
trustworthy prior import report for the same source. This includes pages, posts, menus and forms.
A matching slug or kind alone is not provenance; if no reliable mapping is available, treat the
existing record as unrelated and stage a separate copy at a free address. An owner can explicitly
authorize a named replacement on the cutover card. `expectedVersion` guards concurrency, not provenance.

1. Before planning, `content_read.content_post` once per `kind` (fields `id`, `kind`, `slug`,
   `title`, `version`, `author`, `showAuthor`) and index existing rows by slug.
2. Update a verified prior import by entry ID and current version. Confirm the mapped id and kind;
   without verified provenance, stage at a free address. Send the current version as
   `expectedVersion`; a `VERSION_CONFLICT` means a person edited it since.
3. Menu reuse is `menus_update_menu_tree` with the menu's `version`.
4. Duplicate redirects come back in `redirects_import`'s `failed` list.

Before any update, read the selected record through its own read tool and copy its returned
version into `expectedVersion`. SEO and content writes share the same entry row's version, so
re-read after either write before the next one. Menu and form definition versions belong to
their own records. In batches, each batch item needs its own id and `expectedVersion`;
do not share one version at the top level for different records.

On `VERSION_CONFLICT`, re-read the current record and compare the proposed change with the read
it was based on. Preserve the person's intervening edits; if changes overlap, ask before writing.
Never retry by simply replacing `expectedVersion` with the newest number and replaying the old
payload. A refused permission or not-found response leaves that item incomplete; do not switch
identity, enable a plugin, widen a grant or fall back to shell writes to finish it.

## 3. Media

`media_import_from_url { url, filename, alt }` for every unique content image, in `items` batches.
Tovu's Media refuses ICO and data: URIs.

## 4. Posts

```
content_post_create {
  kind: "post",
  title: <source title, without the " | Site name" suffix>,
  slug: <target slug>,
  bodyJson: <TipTap document, § 6>,
  status: "draft",                      // "published" only if the owner asked to publish
  publishAt: "<source date with offset, e.g. 2025-03-14T09:00:00Z>",
  featuredImage: <media id of the lead image>,
  author: <source author display name, or null when absent>,
  showAuthor: <true only when the source visibly shows a byline>
}
```

Then `taxonomy_assign_terms { contentType: "post", contentId: <id>, termIds: [...] }` and
`seo_set_entry_overrides` (§ 8). Send `author: null` and `showAuthor: false` when no source author
exists. `content_read.content_post` returns the saved values. There is no dedicated excerpt field
yet: a separately editable excerpt remains future work.

## 5. Pages

- **Text pages:** `content_post_create { kind: "page", title, slug, bodyJson, status: "draft" }`.
- **Layout pages:** for a layout page, create the draft with no body. Read it with
  `pages_read_html { id }`, then call `pages_write_html { id, html, expectedVersion }` using the
  returned `version`. Keep stable `data-agent-element="<handle>"` and `data-agent-role="region"`
  attributes on top-level sections. In a batch, count the page only when that item has `ok: true`
  and `result.written === true`. Report `written: false` and tool errors as not imported. Re-read
  and reconcile before retrying. Report warnings separately.

## 6. Body conversion (HTML → TipTap document)

| Source | TipTap node / mark |
|---|---|
| `<p>` | `paragraph` |
| `<h2>`–`<h4>` (an `<h1>` repeating the title is dropped) | `heading` with `attrs.level` |
| `<ul>` / `<ol>` / `<li>` | `bulletList` / `orderedList` / `listItem` |
| `<blockquote>` | `blockquote` |
| `<pre><code>` | `codeBlock` |
| `<hr>` | `horizontalRule` |
| `<table>` | `table` / `tableRow` / `tableHeader` / `tableCell` |
| `<img>` | `media` with `attrs: { assetId: <media id>, transformName: "public", alt }` |
| YouTube `<iframe>` | `youtube` |
| `<strong>`/`<b>`, `<em>`/`<i>`, `<code>`, `<s>`, `<u>` | `bold`, `italic`, `code`, `strike`, `underline` marks |
| `<a href>` | `link` mark; href rewritten per § 7 |
| `<br>` | `hardBreak` |

## 8. SEO per entry

Read `content_read.seo_entry_meta` with canonical `id` before writing. Copy its returned
`meta.version` into `expectedVersion` in
`seo_set_entry_overrides { entryId, expectedVersion, title, description, ogImage }`.
SEO and content writes share the entry's version: either write invalidates an earlier read's
version. Re-read after saving the Page body or SEO; do not reuse a version from before that save.
The read card uses `id`; the write tool uses `entryId`. Keep omitted fields unchanged; send
`null` only to clear an override intentionally. Do not replace site-wide SEO settings for a
single imported entry.

These JSON examples show tool inputs; substitute the actual saved entry id and returned version.
The example number is illustrative, never a default.

```json
{"toolId":"content_read.seo_entry_meta","input":{"id":"imported-page-id"}}
```

```json
{"toolId":"seo_set_entry_overrides","input":{"entryId":"imported-page-id","expectedVersion":3,"title":"About our studio","description":"Meet the people behind our studio."}}
```

## 9. Menu

```
menus_create_menu {
  title: "Main menu", slug: "main-menu",
  items: [
    { id: "about", label: "About", target: { kind: "entryRef", entryId: <page id>, entryType: "page" } },
    { id: "shop",  label: "Shop", target: { kind: "url", href: "https://shop.example.com/" } },
    ...
  ]
}
```

A static theme shows a menu where its header partial has a menu marker naming that menu's id:
`<nav class="main-nav" data-embed-config='{"type":"menu","id":"<menu id>","variant":"tree"}'>`.
`menus_assign_location` does not place it. Hand the id from `menus_create_menu` to Tovu Theme
Part C, which writes it into the header partial with the header call-to-action.

Footer columns are menus edited in Admin → Menus:

```
menus_create_menu {
  title: "Footer — Explore", slug: "footer-explore",
  items: [ { id: "services", label: "Services", target: { kind: "entryRef", entryId: <page id>, entryType: "page" } }, ... ]
}
```

The footer partial renders each one under its heading with
`<div data-embed-config='{"type":"menu","id":"footer-explore"}'>`; a static theme resolves the
marker's `id` as a menu slug first. Re-running replaces the tree with `menus_update_menu_tree`
using the same item ids.

For a verified prior import or an explicitly approved existing menu, first read
`content_read.menu` with canonical `id`. A matching slug is not permission to replace a menu.
`menus_update_menu_tree` is a whole-tree replace: include every retained item, including its
children and attrs. Copy existing `entryType` and `lastKnownHref` hints unchanged. Use the menu's
`id` and `expectedVersion` from its returned `version`; keep the current live menu serving until
the approved cutover. Changing its tree can change a live menu immediately, even without calling
`menus_assign_location`. Stage a separate menu if that live change was not approved.

```json
{"toolId":"content_read.menu","input":{"id":"imported-menu-id"}}
```

This example assumes the read returned exactly the two retained items below and version 7.
For a different read, start from that complete tree and apply only the approved changes.

```json
{"toolId":"menus_update_menu_tree","input":{"id":"imported-menu-id","expectedVersion":7,"items":[{"id":"home","label":"Home","target":{"kind":"route","route":"home"}},{"id":"about","label":"Our studio","target":{"kind":"entryRef","entryId":"imported-page-id","entryType":"page","lastKnownHref":"/about"}}]}}
```

## 10. Redirects

```
redirects_import { rules: [
  { matchType: "exact", fromPattern: "/journal/2025/03/hand-thrown-mugs/", toTarget: "/hand-thrown-mugs", statusCode: 301 },
  ...
] }
```

Read `failed` in the result: a duplicate means it already exists; anything else is reported.

## 11. Forms

Forms stay excluded from automatic migration. Use this recipe only when the owner explicitly asks
to rebuild a working form in the imported page; otherwise list the source form as not imported,
as the portable skill requires. An import request alone does not authorize restoring its delivery.

An imported form needs a native definition and a place to render it. Its source `action` endpoint
is not automatically reused: report external destinations and unsupported field behavior instead
of copying credentials, hidden tokens or an old submission script. Do not promise that copying
the markup preserves delivery.

Discover `forms_list_providers` before choosing a collection provider. Explain its answer location
and validation behavior, including any unavailable settings. Keep existing delivery, provider and
notification settings unless their change is explicitly authorized; never guess recipients or
enable a mail integration just to make the import look complete.

```json
{"toolId":"forms_list_providers","input":{}}
```

Find existing definitions through `content_read.form_definition`, listing first if the id is not
known. Read one with canonical `id`. A write's `formId` is the definition's opaque id, not its slug.
Reuse only a verified prior import or a named form the owner approved changing, as in §2.

```json
{"toolId":"content_read.form_definition","input":{"id":"imported-form-id"}}
```

For a new definition at a free slug, use the source's supported native fields. This minimal example
keeps answers local with notifications disabled; it does not recreate an external delivery setup.
Keep stable field ids from a verified previous import. Flag unsupported source fields for review.

```json
{"toolId":"forms_create_definition","input":{"name":"Contact","slug":"import-contact","fields":[{"id":"email","label":"Email","type":"email","required":true},{"id":"message","label":"Message","type":"textarea","required":true}],"notify":{"enabled":false,"recipients":[]}}}
```

For `forms_update_definition`, send `expectedVersion` from the definition's returned `version`.
Omit unchanged fields. If changing fields, send the complete `fields` array: existing field ids
cannot be dropped. The slug is immutable. This name-only example leaves fields, delivery and
notifications intact; substitute the definition's actual id and version.

```json
{"toolId":"forms_update_definition","input":{"formId":"imported-form-id","expectedVersion":2,"name":"Contact us"}}
```

In an HTML Page or theme template, embed the returned definition id (or its slug) in a native
marker: `<div data-embed-config='{"type":"form","id":"imported-form-id"}'></div>`. Save Page HTML
through §5's versioned write contract; preserve draft intent. For a rich-text body, use a
`contact-form` widget with `config: { formDefinitionId: <saved id> }`, then `widgets_insert_embed`;
do not convert a rich-text page to HTML solely to add a form. Discover the widget tools' current
schemas before creating or inserting the instance.

Preview the saved draft and report unsupported controls and rendering warnings. Do not submit a
test response without explicit authorization: submissions can send mail or reach a live provider.
Keep delivery unverified until an authorized running-site check proves it. VERIFY IN CLOUD —
check the rendered controls, validation, actual answer location and configured delivery, and any
static-host republish needed after an approved provider change. A screenshot alone proves none
of those effects.

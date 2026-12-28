# Themes and rendering

The website turns a site URL, content and the selected theme into a visitor document. Start at [`apps/website/src/server/inbound/public-http/routes/site/pages.ts`](../../apps/website/src/server/inbound/public-http/routes/site/pages.ts). Paths below start at `apps/website/src/` unless marked otherwise.

## Which theme is active?

[`server/runtime/composition/site-paths.ts`](../../apps/website/src/server/runtime/composition/site-paths.ts) resolves the site's themes directory, including `TOVU_THEMES_DIR`. [`features/theme/theme-discovery.ts`](../../apps/website/src/features/theme/theme-discovery.ts) skips hidden directories and sorts results by manifest ID. Its built-in scan also searches engine subdirectories. [`features/theme/theme-manifest.ts`](../../apps/website/src/features/theme/theme-manifest.ts) reads slots, scripts, templates and build metadata. A compiled build must declare the static tier and provide source and artifact metadata.

[`features/theme/active-theme.ts`](../../apps/website/src/features/theme/active-theme.ts) treats an explicit no-theme choice separately. For an unresolved active ID it tries named defaults, then a substitute. Check the discovered theme's status as well as the saved ID when a page looks wrong.

**ADR difference.** Repository file [`ADS-memory/reports/architecture/ADR-020-theme-capability-tiers.md`](../../ADS-memory/reports/architecture/ADR-020-theme-capability-tiers.md) describes declarative, templated and code tiers. [`features/theme/theme-manifest-fields.ts`](../../apps/website/src/features/theme/theme-manifest-fields.ts) also accepts `handlebars` and `static`. The parser's list describes manifest values. For actual rendering behavior follow [`server/inbound/public-http/http/site/render-site.ts`](../../apps/website/src/server/inbound/public-http/http/site/render-site.ts).

## Assistant theme changes

The proposal for a once-per-run approval on existing-theme edits is closed. The assistant can write or patch theme files using its existing theme permissions. File replacements retain a previous revision for recovery. Changes to executable content follow their own review rules, and permanent deletions require visible approval.

Changing the active theme follows the existing **Ask before switching the site theme** setting. The preference applies to theme switching and does not grant permission to edit theme files.

## Trace a visitor page

1. [`server/runtime/composition/http-app/mount-public-site.ts`](../../apps/website/src/server/runtime/composition/http-app/mount-public-site.ts) registers theme assets and previews before site pages. [`server/inbound/public-http/routes/site/pages.ts`](../../apps/website/src/server/inbound/public-http/routes/site/pages.ts) orders listing rewrites, home, nested paths and finally `/:slug`. For redirect precedence inspect the pre-content and post-content callbacks in [`server/inbound/public-http/routes/site/pages/handlers/slug-routes.ts`](../../apps/website/src/server/inbound/public-http/routes/site/pages/handlers/slug-routes.ts).
2. [`server/inbound/public-http/routes/site/pages/handlers/home.ts`](../../apps/website/src/server/inbound/public-http/routes/site/pages/handlers/home.ts) supplies the static index, post template and generic render callbacks. [`server/inbound/public-http/routes/site/pages/handlers/post.ts`](../../apps/website/src/server/inbound/public-http/routes/site/pages/handlers/post.ts) binds the post branch. Both use the Tovu renderer in [`server/inbound/public-http/http/site/render-site.ts`](../../apps/website/src/server/inbound/public-http/http/site/render-site.ts), which supplies blocks, the document shell and static rendering to `@jini-ai/cms`. Liquid and Handlebars load [`server/inbound/public-http/http/site/worker-sandbox.ts`](../../apps/website/src/server/inbound/public-http/http/site/worker-sandbox.ts).
3. For static content, [`server/inbound/public-http/routes/site/pages/template-render.ts`](../../apps/website/src/server/inbound/public-http/routes/site/pages/template-render.ts) resolves a page and supplies the content body, terms and comments. [`server/inbound/public-http/routes/site/pages/static-tier.ts`](../../apps/website/src/server/inbound/public-http/routes/site/pages/static-tier.ts) supplies menus, post previews and collections. [`features/theme/static-render.ts`](../../apps/website/src/features/theme/static-render.ts) expands partials and rewrites links in the HTML.
4. [`server/inbound/public-http/routes/site/pages/response.ts`](../../apps/website/src/server/inbound/public-http/routes/site/pages/response.ts) supplies visitor policy, form state, widget partials and plugin head markup to Jini's response code. Check this layer and [consent handling](security-and-auth.md) if the final HTML differs from the template.

## Add a static post layout

Use repository files [`content/themes/static/tovu-starter/theme.json`](../../content/themes/static/tovu-starter/theme.json) and [`content/themes/static/tovu-starter/render/pages/posts-default.html`](../../content/themes/static/tovu-starter/render/pages/posts-default.html) as a pair. Add the HTML file, declare it in `templates`, and include a content marker such as `data-embed-config='{"type":"content"}'`. Rescan with `rescanThemes` in [`features/theme/theme-discovery.ts`](../../apps/website/src/features/theme/theme-discovery.ts). Check both a post with an explicit choice and one with no saved choice.

[`features/theme/static-template-resolution.ts`](../../apps/website/src/features/theme/static-template-resolution.ts) strips the HTML suffix and checks legacy aliases after a miss. An unusable choice can fall back to the first manifest template. An explicit empty string goes straight to the diagnostic page. A file without a parsed content marker cannot serve as a content template. Check the body for the diagnostic from [`server/inbound/public-http/routes/site/pages/template-render.ts`](../../apps/website/src/server/inbound/public-http/routes/site/pages/template-render.ts).

## Inherit templates from a bundled original

An authored static theme can set `templateParent` in its manifest to a bundled
authored static theme ID with the same layout and rendering engine versions.
Omitting the setting keeps the existing same-ID fallback. Inheritance goes one
level deep. The child keeps its own templates in order, and a local file with
the same name takes precedence. Missing parent templates are appended in
parent order. The child's applicability declarations override the parent's
for templates declared by both. Inherited sources are read-only. The child
supplies its own assets, slots, scripts and styling, so preview inherited
templates with the child's assets before switching.

Theme switches keep the saved template choice. When a new theme cannot honor
that choice, the renderer can use the new theme's first declared template if
it contains a content slot. The Themes screen warns that the appearance can
change. The switch confirmation setting controls owner review of assistant
switches. Preview posts and pages that depend on specific templates. Compiled themes and the other rendering tiers
use their own layouts.

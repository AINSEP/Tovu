# site-export

Tovu's static-export bindings. The render, crawl and write engine is
`@jini-ai/devops/static-export/site/site-exporter`; `site-exporter.ts` supplies the site's app factory,
theme layout, declared assets, media lookup, HTML/security policies, observability and warning copy.
The app factory is injected so the feature does not import the server composition root or implement
a second renderer. `index.ts` exports `buildRouteManifest` and `exportSite` with their dependency and
option types.

`route-manifest.ts` supplies Tovu's convention paths, product paths, theme selection and standalone-page
policy to `@jini-ai/devops/static-export/site/route-manifest`. Its injected resolvers use the same
active-theme, published-post and product sources as the live site. Theme template shells are excluded:
they need a post's content and would be incomplete documents as standalone exports.
Missing and deliberately disabled themes have distinct notices; both explain that theme pages and
posts are omitted while convention routes remain in the manifest.
`theme-preview-manifest.ts` binds preview settings and paths; `theme-preview-report.ts` measures the
additional pages and bytes. A request-local `themeId` selects a capture without activating that theme.

`export-failure-summary.ts` is the narrow binding to `@jini-ai/devops/static-export/failure-summary`.
It checks failed routes before failed assets. Publishing can use it without importing the renderer;
it is a separate entrypoint, not an export from `index.ts` or `site-exporter.ts`.

Preflight collection belongs to `@jini-ai/devops/static-export/site/export-preflight`.
`export-preflight-copy.ts` supplies Tovu's placeholder and warning sentences. These warnings never
block an export or a publish; they ride the export report's `consentWarning` field.

- A421: a page that still shows the privacy template's `ADD YOUR CONTACT EMAIL` placeholder.
- A400: a page that loads an authored third-party `<script src>` (another origin, not a declared consent script)
  while cookie consent is configured. The banner does not hold such scripts back; the owner is told to declare
  them in the theme's scripts with a consent category or remove them.

Existing `node:test` suites cover the host boundary: `__tests__/index.test.ts` pins the barrel's live
bindings, `route-manifest.test.ts` covers route selection, `site-exporter.test.ts` renders through the
in-memory app over HTTP, and `export-preflight.{unit,integration}.test.ts` covers warning detection and
copy. `export-failure-summary.test.ts` pins route precedence and per-collection counts. Source ownership
does not establish that these suites pass on a clean installed tree; cloud execution is still required.

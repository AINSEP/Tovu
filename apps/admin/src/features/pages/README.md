# features/pages

The Pages list — the screen behind the sidebar's **Content → Pages** entry.

| file | what it is |
|---|---|
| `Pages.tsx` | Host wiring for the list view, which renders from `@jini-ai/admin/pages/Pages` (same `DataTable` + `RowMenu` shape as `features/posts`'s `Posts.tsx`). Binds `useWiredPages` (`hooks/use-pages.hooks.ts`, over `@jini-ai/admin/pages/hooks/use-pages.hooks`), the Theme Pages hook + tab, `PublishSectionButton`, `ServerLabel`, `lib/admin-post-list-sort.ts` and the `rules.ts` link rules. |
| `PageEditor.tsx` | The editor itself — bespoke HTML preview/source view, not Tiptap. Markup only; state lives in `hooks/use-page-editor.hooks.ts`. Reached via `/admin/pages/{pageId}` (`panels.tsx`'s `pages` section, `page-editor` view). |
| `PageBodyNotice.tsx` | Notice for a document-format page: why its text is read-only, the confirmed "Convert to HTML to edit" step (`hooks/use-page-html-conversion.hooks.ts`), and why a conversion did not go through. |
| `index.ts` | The only surface `panels.tsx` may import. |

## Wiring

- `ThemeCanvasPort`/`ThemePagesPort` and `theme-canvas-wrapper` come from `@jini-ai/admin/pages/…`;
  this folder keeps the implementations (`theme-canvas-dependencies.hooks.ts` over the browser's
  `fetch`, `theme-pages-dependencies.hooks.ts` over `themesApi`).
- `@jini-ai/admin/pages/ThemePageDetailsModal.hooks` reads `openLightboxDialog`/`closeLightboxDialog`
  from the admin kit, so it needs the `AdminKitProvider` mounted in `main.tsx`.
- `hooks/use-page-editor.hooks.ts` hands `@jini-ai/ui/panel-kit`'s `useSettlementGeneration` to
  `@jini-ai/admin`'s `useExternalEntryRefresh` as a required input (its own counter instance,
  separate from the editor's save settlement).
- `hooks/page-editor-wiring.hooks.ts` binds the editor's two `@jini-ai/admin` leaf hooks for
  `usePageEditor`: `useWiredInteractiveEditorFlush` gives
  `@jini-ai/admin/pages/hooks/use-interactive-flush.hooks` this app's `isEditorSourceError`
  (`@jini-ai/canvas/html-editor`), `normalizeEmbedMarkerQuoting` (`@jini-ai/cms/widgets/markers`) and
  `adminLogger` (`lib/shell-collaborators.ts`); `useWiredEditorHtmlJump` gives
  `@jini-ai/admin/pages/hooks/use-editor-html-jump.hooks` `findEditorBlockOpening`
  (`@jini-ai/canvas/adapters/grapesjs`). Their tests moved with them to `@jini-ai/admin`.
- `page-editor-i18n.ts` binds `@jini-ai/admin/pages/page-editor-i18n`'s `createPageEditorTranslator`
  to this app's `COMMON_I18N` and routes the shared editor vocabulary to `features/posts/posts-i18n.ts`'s
  `t`; its exported `t` is unchanged for every call site. This host's page body notice copy
  (`PAGE_BODY_MESSAGES`) has its own dictionary in `page-body-i18n.ts`, which `t` routes those strings to.
- The editor's pure rules come from `@jini-ai/admin/pages/page-editor-rules`; `rules.ts` keeps the link
  rules (`pageAdminPath`, `pagePublicPath`, `PAGES_RESOURCE`), the theme-backed rules (`pagePickerValue`,
  `pageEditorSurface`, `themePageRowMenuItems`) and the version-conflict aliases over `lib/version-conflict`.

## What this feature does not own

- **Posts.** A separate feature, despite the near-identical list shape. They diverge by design —
  see [ADR-056](../../../../../ADS-memory/reports/architecture/ADR-056-pages-vibecoding.md): posts
  stay Tiptap, pages become AI-generated HTML. Merging the two now would have to be undone. A page
  is still a `post` row with `kind: "page"` server-side, but it is edited through this feature's own
  `PageEditor`, not `features/posts`'s `PostEditor` — see `PageEditor.tsx`'s own file header for why
  a shared Tiptap editor was the wrong call here.

## Notes for anyone editing here

`Pages.tsx` is driven end to end by `__tests__/Pages.unit.test.tsx` (through this wiring and the
real kits); the list's own pure/seam tests live with it in `@jini-ai/admin`. `PageEditor.tsx` does now (`__tests__/PageEditor.unit.test.tsx`, characterisation tests
written 2026-08-06).

Pages share the `posts` table with Posts: Page rows have `kind: "page"` and
`body_format: "html"`. Their write paths remain separate: Post writes produce doc
bodies, while `PagesHtmlDocumentStore` writes HTML bodies (ADR-056 CIC-3).

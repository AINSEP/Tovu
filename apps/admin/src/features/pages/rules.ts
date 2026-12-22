import { createPageRouteRules } from "@jini-ai/admin/pages/page-route-rules";
import { pageAcceptsHtmlBody, THEME_DEFAULT_SENTINEL } from "@jini-ai/admin/pages/page-editor-rules";
import type { AdminPost } from "@jini-ai/admin/posts/api/posts-api.types";

/** The Tovu-owned canonical document-shell filename(s) a `static`-tier theme ships for a
 *  `kind: "page"`, `bodyFormat: "html"` row with no explicit template choice — the browser-side twin
 *  of `STATIC_TIER_PAGE_SHELL_IDS` in `apps/website/src/features/theme/static-render.ts` (see
 *  `resolveStaticTierPageShellFallback` there), which the live render path consults for exactly this
 *  case. That module is server/Node-only (its theme discovery reads real files off disk) and is not
 *  exposed through `@jini-ai/cms/themes/layout`, the deliberately-pure cross-runtime module the canvas hook
 *  imports from — so its constant cannot be imported here the
 *  way `resolveThemeLayout` is. This is the one fact of theirs `resolveCanvasTemplateChoice`
 *  actually needs, kept in sync by hand: if the canonical filename(s) ever change, update both.
 *
 *  ORDERED, new name first: bundled themes use `pages-default.html`; installed or imported legacy
 *  themes may still use `page-shell.html`. The fetch tries both so those themes keep working. */
export const STATIC_TIER_PAGE_SHELL_TEMPLATES: readonly string[] = ["pages-default.html", "page-shell.html"];

export const PAGES_RESOURCE = "pages";
export const HOME_PAGE_HANDLE = "home";

export const { pageAdminPath, themePageRowMenuItems, pagePickerValue } = createPageRouteRules({
  deps: {
    THEME_DEFAULT_SENTINEL,
    routeBase: "/pages", rootAlias: HOME_PAGE_HANDLE,
    shellNames: STATIC_TIER_PAGE_SHELL_TEMPLATES,
    actions: { details: { key: "details", label: "Details" }, edit: { key: "edit", label: "Edit" } },
  },
});

/** A `doc`-format page with a real document: Save keeps that document, so anything typed into this
 *  screen's HTML or canvas editors would be thrown away. Asked of the save rule itself (with any
 *  non-empty markup) so the two cannot disagree. */
export function pageBodyIsReadOnly({ page }: { page: AdminPost | null }, _options = {}): boolean {
  return page !== null && !pageAcceptsHtmlBody({ page, html: "<p></p>" });
}

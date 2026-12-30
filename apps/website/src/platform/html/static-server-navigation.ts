import { withoutExportPrefix } from "@jini-ai/devops/backup/site/static-download-html";
import { newsletterConfirmRoute } from "@jini-ai/user-management/public-http/routes/newsletter/confirm";
import { newsletterUnsubscribeGetRoute } from "@jini-ai/user-management/public-http/routes/newsletter/unsubscribe";
import type { ExportReport } from "@tovu/contracts/export-report";
import { downloadHtmlSourceEdits as sourceEdits } from "./download-html-source-edits.js";

// Member account pages need a session and /admin is the running app. Sign-in links stay with the
// download's own sign-in policy, which a publish deliberately does not apply.
const DESTINATIONS: ReadonlySet<string> = new Set([newsletterConfirmRoute.path, newsletterUnsubscribeGetRoute.path,
  "/account", "/forgot-password", "/reset-password", "/admin"]);
/** The theme hook for a search box that asks the server. Without it the button keeps its `hidden`. */
const SEARCH_OPENER = "data-site-search-open";
const SEARCH_ROUTE = "/api/search";
type Reference = ExportReport["droppedReferences"][number];
type Node = ReturnType<typeof sourceEdits.elements>[number];

function serverDestination({ href, base, basePath }: { href: string; base: URL; basePath?: string }, _optional = {}): string | undefined {
  if (!URL.canParse(href, base.href)) return undefined;
  const url = new URL(href, base);
  if (url.origin !== base.origin) return undefined;
  const pathname = withoutExportPrefix({ url, basePath }).pathname.replace(/\/$/, "").toLowerCase();
  return DESTINATIONS.has(pathname) || pathname.startsWith("/admin/") ? pathname : undefined;
}

/** Preserve the visible label and remove the navigation, including its private query parameters. */
function disableAnchor({ node }: { node: Node }, _optional = {}) {
  const href = node.sourceCodeLocation?.attrs?.href;
  if (!href) return [];
  const disabled = node.sourceCodeLocation?.attrs?.["aria-disabled"];
  const marker = { ...(disabled ?? href), text: 'aria-disabled="true"' };
  return disabled ? [{ ...href, text: "" }, marker] : [marker];
}

function disableSearch({ node }: { node: Node }, _optional = {}) {
  const location = node.sourceCodeLocation?.attrs?.[SEARCH_OPENER];
  return location ? [{ ...location, text: "" }] : [];
}

/** The server address this element leads to, with the edits that stop it leading there. */
function serverElement({ node, base, basePath }: { node: Node; base: URL; basePath?: string }, _optional = {}) {
  const search = disableSearch({ node });
  if (search.length) return { url: SEARCH_ROUTE, attribute: SEARCH_OPENER, edits: search };
  if (node.tagName !== "a") return undefined;
  const href = sourceEdits.attribute({ node, name: "href" });
  const url = href && serverDestination({ href, base, basePath });
  return url ? { url, attribute: "href", edits: disableAnchor({ node }) } : undefined;
}

/** Server actions with visible links are disabled by the same policy on disk and before upload. */
export function disableStaticServerNavigation({ html, page, publicOrigin, basePath }: {
  html: string; page: string; publicOrigin?: string; basePath?: string;
}, _optional = {}): { html: string; removed: Reference[] } {
  const base = new URL((basePath ?? "") + page, publicOrigin ?? "https://static-copy.invalid");
  const found = new Map<string, string>();
  const edits = sourceEdits.elements({ html }).flatMap(node => {
    const element = serverElement({ node, base, basePath });
    if (!element) return [];
    found.set(element.url, element.attribute);
    return element.edits;
  });
  return {
    html: sourceEdits.editedHtml({ html, edits }),
    removed: [...found].map(([url, attribute]) => ({ page, url, attribute, reason: "needs-server" })),
  };
}

/** Review can name the server routes before the exporter knows which pages link to them. */
export function staticServerNavigationWarning(_required: Record<string, never>, _optional = {}): string {
  return `Any links to these pages, and any site search, will be disabled because the static site has no server: ${[...DESTINATIONS].join(", ")}.`;
}

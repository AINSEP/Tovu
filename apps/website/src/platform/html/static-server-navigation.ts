import { withoutExportPrefix } from "@jini-ai/devops/backup/site/static-download-html";
import { newsletterConfirmRoute } from "@jini-ai/user-management/public-http/routes/newsletter/confirm";
import { newsletterUnsubscribeGetRoute } from "@jini-ai/user-management/public-http/routes/newsletter/unsubscribe";
import type { ExportReport } from "@tovu/contracts/export-report";
import { downloadHtmlSourceEdits as sourceEdits } from "./download-html-source-edits.js";

// Member account pages need a session and /admin is the running app. Sign-in links stay with the
// download's own sign-in policy, which a publish deliberately does not apply.
// Category and tag archives are paged lists the running site builds; a copy holds no file for them.
const SERVER_PAGES: ReadonlySet<string> = new Set([
  newsletterConfirmRoute.path, newsletterUnsubscribeGetRoute.path,
  "/account", "/forgot-password", "/reset-password", "/admin", "/admin/*",
  "/archive/category/*", "/archive/tag/*",
]);
type Reference = ExportReport["droppedReferences"][number];
type Node = ReturnType<typeof sourceEdits.elements>[number];

/** Resolve only local destinations that cannot be served by static files. */
export function staticServerDestination({ href, base, basePath }: { href: string; base: URL; basePath?: string }, _optional = {}): string | undefined {
  if (!URL.canParse(href, base.href)) return undefined;
  const url = new URL(href, base);
  if (url.origin !== base.origin) return undefined;
  const pathname = withoutExportPrefix({ url, basePath }).pathname.replace(/\/$/, "").toLowerCase();
  const matches = [...SERVER_PAGES].some(page => page.endsWith("*")
    ? pathname.startsWith(page.slice(0, -1))
    : pathname === page);
  return matches ? pathname : undefined;
}

/** Preserve the visible label and remove the navigation, including its private query parameters. */
export function disableStaticAnchor({ node }: { node: Node }, _optional = {}) {
  const href = node.sourceCodeLocation?.attrs?.href;
  if (!href) return [];
  const disabled = node.sourceCodeLocation?.attrs?.["aria-disabled"];
  const marker = { ...(disabled ?? href), text: 'aria-disabled="true"' };
  return disabled ? [{ ...href, text: "" }, marker] : [marker];
}

/** Server actions with visible links are disabled by the same policy on disk and before upload. */
export function disableStaticServerNavigation({ html, page, publicOrigin, basePath }: {
  html: string; page: string; publicOrigin?: string; basePath?: string;
}, _optional = {}): { html: string; removed: Reference[] } {
  const base = new URL((basePath ?? "") + page, publicOrigin ?? "https://static-copy.invalid");
  const found = new Set<string>();
  const edits = sourceEdits.elements({ html }).flatMap(node => {
    if (node.tagName !== "a") return [];
    const href = sourceEdits.attribute({ node, name: "href" });
    const url = href && staticServerDestination({ href, base, basePath });
    if (!url) return [];
    found.add(url);
    return disableStaticAnchor({ node });
  });
  return {
    html: sourceEdits.editedHtml({ html, edits }),
    removed: [...found].map(url => ({ page, url, attribute: "href", reason: "needs-server" })),
  };
}

/** Review can name the server routes before the exporter knows which pages link to them. */
export function staticServerNavigationWarning(_required: Record<string, never>, _optional = {}): string {
  return `Any links to these pages will be disabled because the static site has no server: ${[...SERVER_PAGES].join(", ")}.`;
}

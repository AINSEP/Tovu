import { pageAdminPath } from "../rules";
import { useCallback, useMemo, useRef } from "react";
import { useRouteLocation } from "@jini-ai/admin/shell/lib/router";
import { locateContent, useAdminContentEditor } from "@/lib/admin-live-content";
import type { bindPageEditorHostHooks } from "@jini-ai/admin/pages/hooks/page-editor-host.hooks";

type Controller = ReturnType<ReturnType<typeof bindPageEditorHostHooks>["useWiredPageEditor"]>;

function htmlRegions({ html, createTemplate }: {
  html: string; createTemplate(): HTMLTemplateElement;
}, _optional = {}): { id: string; text: string }[] {
  // Template contents are inert. The locator must not load resources or run scripts from the page.
  const template = createTemplate();
  template.innerHTML = html;
  const marked = [...template.content.querySelectorAll("[data-region],[data-agent-element]")];
  const elements = marked.length > 0 ? marked : [...template.content.children];
  return elements.map((node, index) => ({
    id: (node.getAttribute("data-region") ?? node.getAttribute("data-agent-element") ?? node.id) || "block-" + (index + 1),
    text: node.textContent ?? "",
  }));
}

export function usePageLiveContent({ controller, routeSlug }: { controller: Controller; routeSlug: string },
  { createTemplate, newToken }: { createTemplate(): HTMLTemplateElement; newToken(): string },
): Controller {
  const { page, html, view, draftHtml, title, slug, status } = controller;
  const path = useRouteLocation().split("?", 1)[0]!;
  const revision = useMemo(() => newToken(), [newToken, page, html, draftHtml, title, slug, status]);
  const source = useRef<HTMLTextAreaElement | null>(null);
  const sourceRef = useCallback((node: HTMLTextAreaElement | null) => {
    source.current = node;
    controller.htmlTextareaRef(node);
  }, [controller.htmlTextareaRef]);
  const active = page && (page.slug === routeSlug || page.id === routeSlug || pageAdminPath(page) === path);
  useAdminContentEditor({ editor: active ? {
    path, id: page.id, kind: page.kind, mode: view, savedVersion: page.version, revision,
    readSelection() {
      const node = source.current;
      if (view !== "html" || !node) return;
      return node.value.slice(node.selectionStart, Math.min(node.selectionEnd, node.selectionStart + 500));
    },
    locate({ basis, region, text }) {
      // The released interactive canvas can hold unflushed edits. Calling flush from a read would
      // change editor state and schedule autosave, so use its last published HTML.
      const selectedHtml = basis === "saved" ? page.bodyHtml : html;
      if (selectedHtml === null) return { status: "html_unavailable" };
      // An omitted body has no searchable regions, so preserve the empty search result.
      const result = locateContent({ text, region, regions: htmlRegions({ html: selectedHtml ?? "", createTemplate }) });
      return { ...result, ...(basis === "live-draft" && view === "interactive" ? { mayHaveUnflushedEdits: true } : {}) };
    },
  } : null });
  return { ...controller, htmlTextareaRef: sourceRef };
}

import { useMemo } from "react";
import { useRouteLocation } from "@jini-ai/admin/shell/lib/router";
import { mintEditorRevision, useAdminContentEditor, type AdminContentTarget, type DetailPanel } from "./admin-live-content";

type PanelActions = Pick<Extract<AdminContentTarget, { panel: DetailPanel }>, "move" | "selectedPlacement">;

/** Only the loaded record can supply an identity. Match its key or slug to the committed
 * route, never report a route parameter as a saved ID or copy a controller into chat. */
export function useAdminDetailPanel(
  { panel, paths }: { panel: DetailPanel | null; paths: string[] },
  { order, ...actions }: PanelActions & { order?: readonly unknown[] } = {},
): void {
  const [path = ""] = useRouteLocation().split("?", 1);
  const active = panel?.id && Number.isSafeInteger(panel.version) && panel.version >= 0 && paths.includes(path) ? panel : null;
  const id = active?.id;
  const version = active?.version;
  const draftRevision = useMemo(() => order && id && version !== undefined
    ? mintEditorRevision({}) : undefined, [order, id, version]);
  useAdminContentEditor({ editor: active ? { path, panel: active, draftRevision, ...actions } : null });
}

export function recordPaths({ base, row }: { base: string; row: { id: string; slug: string } | null }, _optional = {}): string[] {
  return row ? [row.id, row.slug].filter(key => key && key !== "new").map(key => base + "/" + encodeURIComponent(key)) : [];
}

import { reactModuleUi } from "@jini-ai/admin/core/react";
import type { createFormEditorController } from "@jini-ai/admin/forms";
import type { createWidgetInstanceEditorController, createWidgetRegionEditorController } from "@jini-ai/admin/widgets";
import { buildAgentListHandles } from "@jini-ai/core/agent-handles";
import type { UseAdminController } from "@jini-ai/core/contracts/admin-module";
import { useLayoutEffect, useRef } from "react";
import { recordPaths, useAdminDetailPanel } from "@/lib/admin-detail-panel.hooks";
import type { DetailPanel } from "@/lib/admin-live-content";

type FormEditor = ReturnType<typeof createFormEditorController>;
type WidgetEditor = ReturnType<typeof createWidgetInstanceEditorController>;
type RegionEditor = ReturnType<typeof createWidgetRegionEditorController>;
type Placements = ReturnType<RegionEditor["getSnapshot"]>["placements"];

// Each module injects one hook for several controllers, including nested dialogs. Only
// the owning editor has these actions. Never publish a list row or a submission detail.
function isFormEditor(controller: object): controller is FormEditor {
  return "seed" in controller && "changeMode" in controller;
}
function isWidgetEditor(controller: object): controller is WidgetEditor {
  return "setParams" in controller && "setConfig" in controller;
}
function isRegionEditor(controller: object): controller is RegionEditor {
  return "setRegionKey" in controller && "moveAt" in controller;
}

const useFormController: UseAdminController = (required, optional) => {
  const result = reactModuleUi.useController(required, optional);
  const controller: object | null = result.controller;
  const row = controller && isFormEditor(controller) ? controller.getSnapshot().form : null;
  const paths = recordPaths({ base: "/forms", row });
  useAdminDetailPanel({ paths: [...paths, ...paths.map(path => path + "/submissions")],
    panel: row && row.version !== undefined
      ? { kind: "form_definition", id: row.id, version: row.version, status: row.status } : null });
  return result;
};

/** Match the shared view's exact handles. Keep focus when chat takes over, retire it
 * when the order changes. Two placements can point to the same widget. */
function usePlacementSelection(placements: Placements | undefined) {
  const selected = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    selected.current = undefined;
    if (!placements) return;
    const handles = buildAgentListHandles({ prefix: "widget-region-placement", ids: placements.map(p => p.placementId) });
    function onFocus(event: FocusEvent) {
      const handle = event.target instanceof Element ? event.target.getAttribute("data-agent-element") : null;
      if (!handle) return;
      const index = handles.findIndex(base => ["enabled", "move-up", "move-down", "remove"].some(action => handle === base + "-" + action));
      if (index >= 0) selected.current = placements?.[index]?.placementId;
    }
    document.addEventListener("focusin", onFocus);
    return () => document.removeEventListener("focusin", onFocus);
  }, [placements]);
  return () => selected.current;
}

const useWidgetController: UseAdminController = (required, optional) => {
  const result = reactModuleUi.useController(required, optional);
  const controller: object | null = result.controller;
  const region = controller && isRegionEditor(controller) ? controller : null;
  const state = region?.getSnapshot();
  const instance = controller && isWidgetEditor(controller) ? controller.getSnapshot() : null;
  const widget = instance && !instance.loading ? instance.widget : null;
  const area = state && !state.loading && !state.error ? state.area : null;
  const placements = area ? state?.placements : undefined;
  const panel: DetailPanel | null = area && placements ? {
    kind: "widget_region", id: area.id, version: area.version, regionKey: area.regionKey,
    placements: placements.map(({ placementId, widgetEntryId, enabled }) => ({ placementId, widgetEntryId, enabled })),
  } : widget ? { kind: "widget_instance", id: widget.id, version: widget.version, status: widget.status } : null;
  const selectedPlacement = usePlacementSelection(placements);
  useAdminDetailPanel({ panel, paths: area ? ["/widgets/regions/" + encodeURIComponent(area.regionKey)] : recordPaths({ base: "/widgets", row: widget }) },
    { order: placements, selectedPlacement, move({ itemId, direction }) {
      if (!region || !placements || region.getSnapshot() !== state || state?.saving) return false;
      const index = placements.findIndex(p => p.placementId === itemId);
      if (index < 0 || !placements[index + direction] || placements.some((p, i) => i !== index && p.placementId === itemId)) return false;
      region.moveAt({ index, direction });
      return true;
    } });
  return result;
};

export const formsModuleUi = { ...reactModuleUi, useController: useFormController };
export const widgetsModuleUi = { ...reactModuleUi, useController: useWidgetController };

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

/** The placement a pointer or focus event happened in, found through the shared view's exact
 * handles on that row's controls, so pressing the title counts as much as focusing a control. */
function placementRow(target: EventTarget | null, handles: readonly string[]): { row: Element; index: number } | null {
  const row = target instanceof Element ? target.closest(".menu-item-row") : null;
  const handle = row?.querySelector("[data-agent-element]")?.getAttribute("data-agent-element");
  const index = handles.findIndex(base => handle === base + "-enabled");
  return row && index >= 0 ? { row, index } : null;
}

/** Keep the choice when chat takes over, retire it when the order changes. Two placements can
 * point to the same widget. The row is marked so the operator sees what "this one" means. */
function usePlacementSelection(placements: Placements | undefined) {
  const selected = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    selected.current = undefined;
    if (!placements) return;
    const handles = buildAgentListHandles({ prefix: "widget-region-placement", ids: placements.map(p => p.placementId) });
    let marked: Element | undefined;
    function choose(event: Event) {
      const hit = placementRow(event.target, handles);
      if (!hit) return;
      selected.current = placements?.[hit.index]?.placementId;
      marked?.removeAttribute("aria-current");
      marked = hit.row;
      marked.setAttribute("aria-current", "true");
    }
    document.addEventListener("focusin", choose);
    document.addEventListener("click", choose);
    return () => {
      marked?.removeAttribute("aria-current");
      document.removeEventListener("focusin", choose);
      document.removeEventListener("click", choose);
    };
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

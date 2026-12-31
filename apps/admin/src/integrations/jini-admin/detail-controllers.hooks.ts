import { reactModuleUi } from "@jini-ai/admin/core/react";
import type { createFormEditorController } from "@jini-ai/admin/forms";
import type { createWidgetInstanceEditorController, createWidgetRegionEditorController } from "@jini-ai/admin/widgets";
import { buildAgentListHandles } from "@jini-ai/core/agent-handles";
import type { UseAdminController } from "@jini-ai/core/contracts/admin-module";
import { navigate, useRouteLocation } from "@jini-ai/admin/shell/lib/router";
import { useEffect, useLayoutEffect, useRef } from "react";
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

interface SubmissionList {
  update: (change: { key: "selectedId"; value: string }) => void;
}

function isSubmissionList(controller: object, snapshot: unknown): controller is SubmissionList {
  return "update" in controller && typeof snapshot === "object" && snapshot !== null
    && "selectedId" in snapshot && "morePages" in snapshot;
}

function useSubmissionLink(controller: object | null, snapshot: unknown) {
  const list = controller && isSubmissionList(controller, snapshot) ? controller : null;
  const route = useRouteLocation();
  useEffect(() => {
    if (!list) return;
    const [path, query] = route.split("?");
    const params = new URLSearchParams(query);
    const id = params.get("submission");
    if (!id || !path?.endsWith("/submissions")) return;
    // The package clears selection on a form change. Apply the link after that reset and
    // consume it once so Back and the existing delete dialog keep their normal behaviour.
    let current = true;
    queueMicrotask(() => {
      if (!current) return;
      list.update({ key: "selectedId", value: id });
      params.delete("submission");
      navigate({ routePath: params.size ? path + "?" + params.toString() : path }, { replace: true });
    });
    return () => { current = false; };
  }, [list, route]);
}

const useFormController: UseAdminController = (required, optional) => {
  const result = reactModuleUi.useController(required, optional);
  const controller: object | null = result.controller;
  useSubmissionLink(controller, result.snapshot);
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

/** The loaded widget region's area and placements, or a loaded widget instance, from the module's controller. */
function widgetSnapshots({ controller }: { controller: object | null }) {
  return { ...regionSnapshot({ controller }), widget: loadedWidget({ controller }) };
}

function regionSnapshot({ controller }: { controller: object | null }) {
  const region = controller && isRegionEditor(controller) ? controller : null;
  const state = region?.getSnapshot();
  const area = state && !state.loading && !state.error ? state.area : null;
  const placements = area ? state?.placements : undefined;
  return { region, state, area, placements };
}

function loadedWidget({ controller }: { controller: object | null }) {
  const instance = controller && isWidgetEditor(controller) ? controller.getSnapshot() : null;
  return instance && !instance.loading ? instance.widget : null;
}

type WidgetSnapshots = ReturnType<typeof widgetSnapshots>;

function widgetPanel({ widget, area, placements }: Pick<WidgetSnapshots, "widget" | "area" | "placements">): DetailPanel | null {
  if (area && placements) return {
    kind: "widget_region", id: area.id, version: area.version, regionKey: area.regionKey,
    placements: placements.map(({ placementId, widgetEntryId, enabled }) => ({ placementId, widgetEntryId, enabled })),
  };
  return widget ? { kind: "widget_instance", id: widget.id, version: widget.version, status: widget.status } : null;
}

/** Move one placement, only while the region snapshot the assistant read is still current and idle. */
function movePlacement({ region, state, placements }: Pick<WidgetSnapshots, "region" | "state" | "placements">, { itemId, direction }: { itemId: unknown; direction: -1 | 1 }): boolean {
  if (!region || !placements || region.getSnapshot() !== state || state?.saving) return false;
  const index = placements.findIndex(p => p.placementId === itemId);
  if (index < 0 || !placements[index + direction] || placements.some((p, i) => i !== index && p.placementId === itemId)) return false;
  region.moveAt({ index, direction });
  return true;
}

const useWidgetController: UseAdminController = (required, optional) => {
  const result = reactModuleUi.useController(required, optional);
  const snapshots = widgetSnapshots({ controller: result.controller });
  const { widget, area, placements } = snapshots;
  const panel = widgetPanel(snapshots);
  const selectedPlacement = usePlacementSelection(placements);
  useAdminDetailPanel({ panel, paths: area ? ["/widgets/regions/" + encodeURIComponent(area.regionKey)] : recordPaths({ base: "/widgets", row: widget }) },
    { order: placements, selectedPlacement, move: (input) => movePlacement(snapshots, input) });
  return result;
};

export const formsModuleUi = { ...reactModuleUi, useController: useFormController };
export const widgetsModuleUi = { ...reactModuleUi, useController: useWidgetController };

import type { WidgetPickerPort } from "@jini-ai/admin/shell/components/WidgetPickerDialog/widget-picker-port.hooks";
import {
  useEmbedInsertControl as useJiniEmbedInsertControl,
  type EmbedEditor,
} from "@jini-ai/cms/react/widgets/EmbedInsertControl/EmbedInsertControl.hooks";
import { useWidgetAddControl } from "../WidgetPickerDialog/WidgetPickerDialog.hooks";
import { newPlacementId } from "../../lib/widget-embed-extension.hooks";

/**
 * @file The host binding of `@jini-ai/cms`'s `useEmbedInsertControl`: Tovu's widget add-control
 * hook and placement-id minting, and the shared-components dictionary for its copy.
 */

export type { EmbedEditor };

/** The bound state hook; `widgetPort` and `mintPlacementId` stay injectable for tests. */
export function useEmbedInsertControl({ editor }: { editor: EmbedEditor | null }, { widgetPort, mintPlacementId = newPlacementId }: { widgetPort?: WidgetPickerPort; mintPlacementId?: () => string } = {}) {
  return useJiniEmbedInsertControl({ editor, useWidgetAddControlHook: useWidgetAddControl, mintPlacementId }, widgetPort ? { widgetPort } : {});
}

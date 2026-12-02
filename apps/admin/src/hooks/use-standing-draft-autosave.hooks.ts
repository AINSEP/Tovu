/** Host backup binding; Jini owns autosave ordering, recovery and exit flushing. */
import { useStandingDraftAutosave as useAutosave, type StandingDraftAutosaveOptions } from "@jini-ai/ui/panel-kit";
import { standingDraftLocalBackup } from "../lib/shell-collaborators";
export type { StandingDraftAutosaveInput, StandingDraftAutosaveSnapshot, StandingDraftStaleBasis } from "@jini-ai/ui/panel-kit";

export function useStandingDraftAutosave(input: Omit<StandingDraftAutosaveOptions, "backup">, _options = {}) {
  return useAutosave({ ...input, backup: standingDraftLocalBackup }, {});
}

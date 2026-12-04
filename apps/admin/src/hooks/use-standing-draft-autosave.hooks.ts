import { canonicalJson } from "@jini-ai/core/records";
/** Host backup binding; Jini owns autosave ordering, recovery and exit flushing. */
import { useStandingDraftAutosave as useAutosave, type StandingDraftAutosaveOptions, type StandingDraftAutosaveSnapshot } from "@jini-ai/ui/panel-kit";
import { standingDraftLocalBackup } from "../lib/shell-collaborators";
export type { StandingDraftAutosaveInput, StandingDraftAutosaveSnapshot, StandingDraftStaleBasis } from "@jini-ai/ui/panel-kit";

export function useStandingDraftAutosave(input: Omit<StandingDraftAutosaveOptions, "backup">, _options = {}) {
  return useAutosave({ ...input, backup: standingDraftLocalBackup }, {});
}

/** Match the exact recovered payload against the same server/local precedence as mount recovery. */
export function matchesRecoveredDraft({ shown, server, local, principal }: {
  shown: StandingDraftAutosaveSnapshot;
  server: StandingDraftAutosaveSnapshot | null;
  local: StandingDraftAutosaveSnapshot | null;
  principal: string;
}, _optional = {}): boolean {
  const newest = local && (!server || local.savedAt > server.savedAt) ? local : server;
  if (!newest || newest.savedByPrincipalId !== principal) return false;
  return draftFingerprint({ draft: shown }) === draftFingerprint({ draft: newest });
}

function draftFingerprint({ draft }: { draft: StandingDraftAutosaveSnapshot }, _optional = {}): string {
  // The editor decorates its banner copy with a comparison timestamp. It is not part of the draft.
  const { serverUpdatedAt: _serverUpdatedAt, ...payload } = draft;
  return canonicalJson({ value: payload });
}

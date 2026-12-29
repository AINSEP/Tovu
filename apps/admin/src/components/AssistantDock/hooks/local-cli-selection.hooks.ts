import { useCallback, useRef } from "react";
import { resolveChatPaneSelection } from "@jini-ai/chat/react";
import type { ExecutionConfig } from "@jini-ai/core/contracts/execution";
import { useLocalCliSelection as useAdminLocalCliSelection } from "@jini-ai/admin/shell/components/AssistantDock/hooks/local-cli-selection.hooks";
import type { UseLocalCliSelection } from "@jini-ai/admin/shell/components/AssistantDock/hooks/local-cli-selection.hooks";
import type { ExecutionWrite } from "@jini-ai/admin/shell/components/AssistantDock/hooks/execution-config.hooks";
import { readAgentsSnapshot } from "@/lib/shell-collaborators";
import { applyExecutionConfigChange, persistExecutionConfigWrite, withLocalCliSelection, localCliSelectionFromConfig } from "../execution-config-write";

export function useLocalCliSelection(
  { executionConfig, setExecutionConfig, configLoaded }: {
    executionConfig: ExecutionConfig;
    setExecutionConfig: React.Dispatch<React.SetStateAction<ExecutionConfig>>;
    configLoaded: boolean;
  },
  { persistWrite = persistExecutionConfigWrite }: { persistWrite?: typeof persistExecutionConfigWrite } = {},
): UseLocalCliSelection {
  const persistSelection = useLocalCliSelectionSave({ setExecutionConfig, persistWrite });
  /**
   * Same hardcoded starting point the dock always used (`{ agentId: "claude" }`) before this hook
   * existed — now just the value shown for the brief window before the ledger's GET settles, or
   * permanently for an operator who has never picked anything.
   */
  return useAdminLocalCliSelection({
    executionConfig, setExecutionConfig, configLoaded, initialSelection: { agentId: "claude" },
    readAgentsSnapshot, resolveChatPaneSelection, readSavedSelection: localCliSelectionFromConfig,
    withSelection: withLocalCliSelection, applyChange: applyExecutionConfigChange, persistWrite: persistSelection,
  });
}

interface PendingSelectionWrites {
  saved: ExecutionConfig["localCli"];
  count: number;
  tail: Promise<boolean>;
}

function useLocalCliSelectionSave({ setExecutionConfig, persistWrite }: {
  setExecutionConfig: React.Dispatch<React.SetStateAction<ExecutionConfig>>;
  persistWrite: typeof persistExecutionConfigWrite;
}) {
  const pending = useRef<PendingSelectionWrites | undefined>(undefined);
  return useCallback(({ write }: { write: ExecutionWrite }) => {
    const previousBatch = pending.current;
    const batch = previousBatch ?? { saved: write.previous.localCli, count: 0, tail: Promise.resolve(true) };
    pending.current = batch;
    const sequence = ++batch.count;
    async function save() {
      // The ledger rolls a rejected diff back to its baseline. Compose queued picks against the
      // last successful save so that a rejected pick can never become the next rollback baseline.
      const previous = { ...write.previous, localCli: batch.saved };
      const saved = await persistWrite({ write: { previous, next: write.next }, failureLog: "[AssistantDock] failed to save Local CLI selection" });
      if (saved) batch.saved = write.next.localCli;
      if (sequence === batch.count) {
        pending.current = undefined;
        if (!saved) {
          setExecutionConfig(current => ({
            ...current,
            localCli: { ...(current.localCli === write.next.localCli ? batch.saved : current.localCli) },
          }));
        }
      }
      // Either the write succeeded or controlled config has been restored. Release the shared
      // picker's pending selection so it can follow the ledger again.
      return true;
    }
    batch.tail = previousBatch ? batch.tail.then(save) : save();
    return batch.tail;
  }, [persistWrite, setExecutionConfig]);
}

export function useLocalCliSelectionSeam(
  { override, input }: {
    override: typeof useLocalCliSelection | undefined;
    input: { executionConfig: ExecutionConfig; setExecutionConfig: React.Dispatch<React.SetStateAction<ExecutionConfig>>; configLoaded: boolean };
  },
  _options: Record<string, never> = {},
): UseLocalCliSelection {
  return (override ?? useLocalCliSelection)(input);
}


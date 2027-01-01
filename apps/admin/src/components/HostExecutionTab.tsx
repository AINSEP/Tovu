import type { ComponentProps } from "react";
import { ExecutionTab } from "@jini-ai/ui";
import { useEndpointEdit, useSettledExecutionPort } from "@/hooks/use-tovu-execution-adapters.hooks";

/** Jini's execution tab as both admin screens mount it: it asks for no models until the server has
 * said whether a saved Local CLI choice applies here (`useTovuExecutionPolicy`). */
export function HostExecutionTab(
  { useSettledPortHook = useSettledExecutionPort, ...props }: ComponentProps<typeof ExecutionTab> & {
    useSettledPortHook?: typeof useSettledExecutionPort;
  },
) {
  const { onConfigChange, editingBlank } = useEndpointEdit({ onChange: props.onConfigChange });
  const port = useSettledPortHook({ editingBlank, port: props.port, unavailableReason: props.localCliUnavailableReason });
  return <ExecutionTab {...props} onConfigChange={onConfigChange} port={port} />;
}

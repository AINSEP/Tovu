import type { ComponentProps } from "react";
import { ExecutionTab } from "@jini-ai/ui";
import { useSettledExecutionPort } from "@/hooks/use-tovu-execution-adapters.hooks";

/** Jini's execution tab as both admin screens mount it: it asks for no models until the server has
 * said whether a saved Local CLI choice applies here (`useTovuExecutionPolicy`). */
export function HostExecutionTab(
  { useSettledPortHook = useSettledExecutionPort, ...props }: ComponentProps<typeof ExecutionTab> & {
    useSettledPortHook?: typeof useSettledExecutionPort;
  },
) {
  const port = useSettledPortHook({ port: props.port, unavailableReason: props.localCliUnavailableReason });
  return <ExecutionTab {...props} port={port} />;
}

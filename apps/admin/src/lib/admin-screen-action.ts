import { useLayoutEffect } from "react";
import { ToolInputError } from "@jini-ai/core";

type ScreenAction = (input: Record<string, unknown>) => unknown;
const mountedActions = new Map<string, ScreenAction>();

/** Only the mounted screen can act on its own rows and dialogs. */
export function useAdminScreenAction({ id, handler }: { id: string; handler: ScreenAction }, _optional = {}) {
  useLayoutEffect(() => {
    mountedActions.set(id, handler);
    return () => { if (mountedActions.get(id) === handler) mountedActions.delete(id); };
  }, [id, handler]);
}

export function requestAdminScreenAction({ id, input, screen }: { id: string; input: Record<string, unknown>; screen: string }, _optional = {}): unknown {
  const handler = mountedActions.get(id);
  if (!handler) throw new ToolInputError({ message: `Open ${screen} in the attached admin tab first.` });
  return handler(input);
}

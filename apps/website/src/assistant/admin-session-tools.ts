import { ToolInputError, type Principal } from "@jini-ai/core";

const sessionChat = Symbol("admin session chat");

type ChatPrincipal = Principal & { [sessionChat]?: true };

/** Mark only the authority the admin HTTP ingress or persisted run authenticated. */
export function adminSessionPrincipal({ principal, authenticated }: {
  principal: Principal; authenticated: boolean;
}, _optional = {}): ChatPrincipal {
  return authenticated ? { ...principal, [sessionChat]: true } : principal;
}

export function hasAdminSessionChat({ principal }: { principal: ChatPrincipal }, _optional = {}): boolean {
  return principal[sessionChat] === true;
}

export function requireAdminSessionChat({ principal }: { principal: Principal }, _optional = {}): void {
  if (!hasAdminSessionChat({ principal })) {
    throw new ToolInputError({ message: "Use this tool from your signed-in admin chat. Nothing was changed." });
  }
}

/** Only use this reader with the server-owned context persisted at run acceptance. */
export function recordedAdminSessionChat({ contextRef }: { contextRef: string }, _optional = {}): boolean {
  try {
    const context = JSON.parse(contextRef) as { adminSessionChat?: unknown; routine?: unknown } | null;
    return context?.adminSessionChat === true && context.routine === undefined;
  } catch {
    return false;
  }
}

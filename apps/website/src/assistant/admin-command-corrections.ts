import type { Principal, ToolDescriptor, ToolRegistry } from "@jini-ai/core";
import { isNonArrayRecord } from "@jini-ai/core/records";
import type { ToolExecutor } from "@jini-ai/daemon";
import { checkReadOnlyTool, defaultDaemonMessages } from "@jini-ai/daemon/read-only-tools";
import { META_TOOLS, type createCommandSurface } from "@jini-ai/mcp";

type CommandResult = Awaited<ReturnType<ReturnType<typeof createCommandSurface>["executeTool"]>>;

export function isDelegatedGateway(name: string): boolean {
  return name === META_TOOLS.execute || name === META_TOOLS.executeReadonly;
}

/** The gateways validate before dispatch. Direct callers need the same registered command contract. */
export function checkedExecutor(inner: ToolExecutor): ToolExecutor {
  return { ...inner, async execute(call, options) {
    const result = await inner.execute(call, { ...options, validateCommandInput: true });
    if (result.status !== "failed" || !result.error || result.error.includes(call.toolId)) return result;
    if (result.errorKind !== "internal" && !result.inputRecovery) return result;
    // Keep the incident prefix intact so existing clients can still extract the report ID.
    const prefix = "Error " + result.errorId + ": ";
    const error = result.error.startsWith(prefix)
      ? prefix + call.toolId + ": " + result.error.slice(prefix.length)
      : call.toolId + ": " + result.error;
    return { ...result, error };
  } };
}

function requestedName(call: { name: string; input: unknown }) {
  const args = { value: call.input };
  if (!isNonArrayRecord(args)) return undefined;
  if (isDelegatedGateway(call.name)) return args.value.toolId;
  if (call.name === META_TOOLS.describe) return args.value.id;
  return call.name;
}

/** Rank only the caller's discoverable names. A hidden command must keep the generic refusal.
 * The daemon supplies spelling suggestions without ever dispatching an alternative. */
export async function suggestCommand({ call, result, principal, registry, visibleRegistry, admits }: {
  call: { name: string; input: unknown }; result: CommandResult;
  principal: Principal; admits: (command: ToolDescriptor) => boolean; registry: ToolRegistry; visibleRegistry: ToolRegistry;
}) {
  if (!result.isError || typeof result.content !== "string") return result;
  if (!/^(Command not found\.|There is no tool named )/.test(result.content)) return result;
  const toolId = requestedName(call);
  if (typeof toolId !== "string" || registry.has({ toolId })) return result;
  const tools = await visibleRegistry.listForModel?.({ principal }) ?? [];
  const visible = tools.filter(admits);
  const hint = checkReadOnlyTool({ toolId, registry: { list: () => visible }, messages: {
    ...defaultDaemonMessages.readOnly,
    unknownToolMessage: ({ candidates }) => candidates.length ? "Unknown tool. Did you mean " + candidates.join(", ") + "?" : "",
  } });
  return hint ? { ...result, content: hint } : result;
}

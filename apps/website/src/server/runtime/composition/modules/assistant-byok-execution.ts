import type { Principal } from "@jini-ai/core";
import type { ResolvedProviderCredential } from "@jini-ai/agent-runtime/providers/credentials";
import { providerTurnAdapters, runProviderToolTurn, type ProviderToolTurnInput, type ProviderToolTurnOptions } from "@jini-ai/agent-runtime/providers/tool-turn";
import type { AdminCommandSurface } from "#src/assistant/index";

export type ByokExecutionEvent = Record<string, unknown> & { type: string };

export interface ByokExecutionInput extends Pick<ProviderToolTurnInput, "system" | "messages" | "executeTool"> {
  credential: ResolvedProviderCredential;
  toolSurface: Pick<AdminCommandSurface, "providerTools">;
  abort: AbortController;
  run: { id: string };
  principal: Principal;
  onEvent(event: ByokExecutionEvent): void;
  onFailure(required: { error: unknown; displayMessage?: string }): void;
}

export type ByokExecutor = (required: ByokExecutionInput) => Promise<{ stopReason: string | null }>;

/** Keep the provider-direct turn available through the same host contract as other executors. */
export function createBuiltinByokExecutor({ runProvider = runProviderToolTurn }: { runProvider?: typeof runProviderToolTurn }, _optional = {}): ByokExecutor {
  return input => runProvider(...byokProviderTurnOptions(input));
}

/** Raises the bound each `run*ToolTurn` adapter would otherwise take from its own
 *  `DEFAULT_MAX_TOOL_TURNS` (8 in `@jini-ai/agent-runtime`'s provider adapters, each of which reads
 *  `options.maxToolTurns ?? DEFAULT_MAX_TOOL_TURNS`). This route's meta-tool surface costs up to 3 calls
 *  per real action (`search_tools` → `describe_tool` → `execute_delegated_tool`), so a low cap ends an
 *  ordinary multi-step task early, and a truncated turn reaches the client as an ordinary stop.
 *  Why 100: owner 12-09 (Jini 0.7.13 gate relaxations). Jini 0.7.15 classifies a spent budget as
 *  `max_tool_turns`; this route forwards that result as its terminal reason so chat can offer Continue. */
const BYOK_MAX_TOOL_TURNS = 100;

// The Google transport drops the lookup schema's alias alternatives. Publish the canonical
// required id on that wire while leaving the command registry and its alias handling intact.
function googleToolDeclarations(tools: AdminCommandSurface["providerTools"]): AdminCommandSurface["providerTools"] {
  return tools.map(tool => {
    const schema = tool.inputSchema;
    if (tool.id !== "describe_tool" || !schema || typeof schema !== "object") return tool;
    if (!("anyOf" in schema) || !Array.isArray(schema.anyOf)) return tool;
    return { ...tool, inputSchema: { ...schema, required: ["id"] } };
  });
}

export function byokProviderTurnOptions({ credential, system, messages, toolSurface, executeTool, abort, onEvent }: {
  credential: ResolvedProviderCredential; toolSurface: Pick<AdminCommandSurface, "providerTools">;
  abort: AbortController;
} & Pick<ProviderToolTurnInput, "system" | "messages" | "executeTool" | "onEvent">, _optional = {}): [ProviderToolTurnInput, ProviderToolTurnOptions] {
  return [{
            protocol: credential.protocol,
            adapters: providerTurnAdapters,
            apiKey: credential.apiKey,
            model: credential.model,
            system,
            messages,
            tools: credential.protocol === "google" ? googleToolDeclarations(toolSurface.providerTools) : toolSurface.providerTools,
            executeTool,
            // `error`-typed events get their OWN SSE event name, not folded into `agent` — mirrors the
            // daemon path's distinct `source.addEventListener("error", ...)` on the client
            // (`assistant-transport.ts`), which is what actually calls `handlers.onError` rather than
            // rendering an unrecognized `ext` event. Everything else rides `agent`, reusing
            // `translateRunAgentPayload`'s existing switch on the client with zero new cases.
            onEvent,
          }, {
            ...(credential.baseUrl ? { baseUrl: credential.baseUrl } : {}),
            ...(credential.maxTokens !== undefined ? { maxTokens: credential.maxTokens } : {}),
            maxToolTurns: BYOK_MAX_TOOL_TURNS,
            onSchemaFallback: ({ toolId, protocol, reason }) => {
              console.warn("[assistant-byok] tool schema fallback", { toolId, protocol, reason });
            },
            signal: abort.signal,
          }];
}

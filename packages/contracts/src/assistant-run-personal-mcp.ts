import { planRun, resolveNativeToolPolicy } from "@jini-ai/agent-runtime/native-tool-policy";
import type { RuntimeAgentDef } from "@jini-ai/core/contracts/agents";

/** Ask the engine whether an explicit MCP deny alone prevents this CLI from running. */
export function requiresPersonalMcp({ def }: { def: RuntimeAgentDef }, _optional = {}): boolean {
  const policy = resolveNativeToolPolicy({ def, policy: { nativeCapabilities: { userMcp: false } } });
  const plan = planRun({ def, policy });
  return plan.verdict === "ASK" && plan.keys.includes("userMcp");
}

import { ToolInputError } from "@jini-ai/core";

type Change = { agentId: string; enabled: boolean };
type Result = { status: "confirmation-required" | "saved" | "unchanged"; agentId: string; enabled: boolean };
type Handler = (change: Change) => Promise<Result>;

let current: Handler | undefined;

/** A closed dock cannot service a request or leave its owner controls registered. */
export function mountPersonalMcpChat({ change }: { change: Handler }, _optional = {}): () => void {
  current = change;
  return () => { if (current === change) current = undefined; };
}

export async function requestPersonalMcpChange({ input }: { input: Record<string, unknown> }, _optional = {}): Promise<Result> {
  const { agentId, enabled } = input;
  if (typeof agentId !== "string" || !agentId.trim() || typeof enabled !== "boolean") {
    throw new ToolInputError({ message: "Provide an installed agentId and an enabled boolean." });
  }
  if (!current) throw new ToolInputError({ message: "Open an admin chat to change personal MCP access." });
  return current({ agentId, enabled });
}

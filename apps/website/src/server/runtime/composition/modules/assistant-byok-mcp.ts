import { randomUUID } from "node:crypto";
import { createNodeListener } from "@jini-ai/http-kit/node-listener";
import { createMcpHttpHandler, createNodeMcpHttpHandler, type McpHttpCommandSurface } from "@jini-ai/mcp";
import { redactSecrets, redactValue } from "@jini-ai/core/redaction";
import type { ByokExecutionInput } from "./assistant-byok-execution.js";

type McpTurn = Pick<ByokExecutionInput, "toolSurface" | "executeTool" | "onEvent" | "credential">;

function commandSurface({ toolSurface, executeTool, onEvent, credential }: McpTurn): McpHttpCommandSurface<undefined> {
  const admitted = new Set(toolSurface.providerTools.map(({ id }) => id));
  const mask = { policy: "exact-only" as const, exactSecrets: [credential.apiKey] };
  return {
    providerTools: toolSurface.providerTools.map(({ id, description, inputSchema }) => ({ id, description, inputSchema })),
    async call({ name, input }) {
      // The provider-direct surface publishes these same names and authorizes inside executeTool.
      if (!admitted.has(name)) return { isError: true, content: [{ type: "text", text: "This tool is unavailable." }] };
      const id = randomUUID();
      onEvent({ type: "tool_use", id, name, input: redactValue({ value: input }, mask) });
      const result = await executeTool({ id, name, input });
      const output = typeof result.content === "string" ? [{ type: "text" as const, text: result.content }] : [...result.content];
      const content = output.map(block => block.type === "text" ? { ...block, text: redactSecrets({ input: block.text }, mask) } : block);
      onEvent({ type: "tool_result", toolUseId: id, content: typeof result.content === "string" ? redactSecrets({ input: result.content }, mask) : JSON.stringify(content), isError: result.isError ?? false });
      return { content, ...(result.isError ? { isError: true } : {}) };
    },
  };
}

/** Give a single turn's existing command surface a private MCP transport. */
export async function openByokMcp(turn: McpTurn, _optional = {}) {
  const authorization = `Bearer ${randomUUID()}`;
  const binding = createMcpHttpHandler(commandSurface(turn), { serverName: "tovu", resolveContext: request => {
    if (request.headers.get("authorization") !== authorization) return new Response(null, { status: 401 });
    return undefined;
  } });
  const handle = createNodeMcpHttpHandler(binding);
  // Loopback only. Stop closes open calls at once, so a waiting tool call cannot hold the turn open.
  const listener = createNodeListener({ port: 0, limits: { shutdownTimeoutMs: 0 },
    dispatcher: { handle: async ({ incoming, out }) => handle(incoming, out) } });
  await listener.start();
  const origin = listener.origin();
  if (!origin) throw new Error("Could not bind the assistant tool transport.");
  return {
    url: `${origin}/mcp`,
    headers: { authorization },
    close: () => listener.stop(),
  };
}

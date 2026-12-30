import { createAgentHarness, type AgentHarnessBinding, type AgentHarnessEvent, type AgentHarnessResult, type AgentHarnessTurn } from "@jini-ai/agent-harness/opencode";
import { orFallback } from "@jini-ai/core/errors/idioms";
import type { DeleteApprovalDecision, DeleteApprovalPort, DeleteApprovalProposal } from "@jini-ai/core/contracts/agents/live-chat-session";

type Start = {
  type: "start";
  binding: Omit<AgentHarnessBinding, "deleteApproval">;
  turn: Pick<AgentHarnessTurn, "prompt" | "history" | "runId">;
  system: string;
  mcp: { url: string; headers: Record<string, string> };
};
export type WorkerInput = Start | { type: "stop" } | { type: "decision"; decision: DeleteApprovalDecision };
export type WorkerOutput = { type: "event"; event: AgentHarnessEvent }
  | { type: "result"; result: AgentHarnessResult } | { type: "delete"; proposal: DeleteApprovalProposal };

const abort = new AbortController();
const send = (message: WorkerOutput) => { if (process.connected) process.send?.(message); };

function askToDelete(proposal: DeleteApprovalProposal, { signal }: Parameters<DeleteApprovalPort["requestApproval"]>[1]) {
  return new Promise<DeleteApprovalDecision>(resolve => {
    const done = (decision: DeleteApprovalDecision) => {
      process.off("message", onDecision);
      signal.removeEventListener("abort", stop);
      resolve(decision);
    };
    const onDecision = (message: WorkerInput) => { if (message.type === "decision") done(message.decision); };
    const stop = () => done({ approved: false });
    if (signal.aborted || !process.connected) return stop();
    process.on("message", onDecision);
    signal.addEventListener("abort", stop, { once: true });
    send({ type: "delete", proposal });
  });
}

async function run({ binding, turn, system, mcp }: Start) {
  // The helper has a private home and cwd. Only this host-supplied config is available to discover.
  process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ agent: { build: { prompt: system } } });
  const harness = createAgentHarness({ ...binding, mcpServers: { tovu: mcp }, deleteApproval: { requestApproval: askToDelete } });
  let result: AgentHarnessResult;
  try { result = await harness.run({ ...turn, signal: abort.signal, onEvent: event => send({ type: "event", event }) }); }
  finally { await harness.dispose?.(); }
  return result;
}

function finish(result: AgentHarnessResult) {
  // Let the final IPC frame flush before exiting, even if native handles remain open.
  if (process.connected && process.send) process.send({ type: "result", result }, () => process.exit(0));
  else process.exit(0);
}

let running = false;
process.on("disconnect", () => {
  if (!running) process.exit(0);
  abort.abort();
});
process.on("message", (message: WorkerInput) => {
  if (message.type === "stop") {
    if (!running) return finish({ reason: "cancelled" });
    abort.abort();
  }
  if (message.type === "start" && !running) {
    running = true;
    void orFallback({ work: () => run(message), fallback: { reason: "error" } as const, step: "Run the isolated assistant" }, {
      observe: ({ error }) => {
        // The parent owns the turn's redacting reporter and terminal response.
        send({ type: "event", event: { event: "agent", payload: { type: "error", message: error instanceof Error ? error.message : "OpenCode execution failed." } } });
      },
    }).then(finish);
  }
});

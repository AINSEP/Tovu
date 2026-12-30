import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import type { ChildProcess } from "node:child_process";
import { orFallback } from "@jini-ai/core/errors/idioms";
import { redactSecrets } from "@jini-ai/core/redaction";
import { launchChild } from "@jini-ai/platform/process";
import { createAgentHarnessByokTurn, type AgentHarnessByokRequest } from "@jini-ai/daemon/http";
import type { AgentHarnessBinding, AgentHarnessResult, AgentHarnessTurn } from "@jini-ai/core/contracts/agents";
import type { DeleteApprovalPort } from "@jini-ai/core/contracts/agents/live-chat-session";
import type { AdminCommandSurface } from "#src/assistant/index";
import { createSiteCliApprovals } from "#src/server/inbound/assistant/agent-daemon-cli-approvals";
import { openByokMcp } from "./assistant-byok-mcp.js";
import type { ByokExecutionInput, ByokExecutor } from "./assistant-byok-execution.js";
import type { WorkerInput, WorkerOutput } from "./assistant-opencode-worker.js";

const WORKER_ENTRY = fileURLToPath(new URL(import.meta.url.endsWith(".ts")
  ? "./assistant-opencode-worker.ts" : "./assistant-opencode-worker.js", import.meta.url));
const INSTALL_MESSAGE = "Reinstall the Tovu desktop app or install the OpenCode 1.19.6 packages for your local Tovu installation.";
const STARTUP_MESSAGE = `OpenCode could not start. ${INSTALL_MESSAGE}`;
const HELPER_STOP_GRACE_MS = 10_000;
const AZURE_MESSAGE = "Use the built-in engine for Azure OpenAI deployments.";

function helperEnvironment({ home }: { home: string }): NodeJS.ProcessEnv {
  const env = process.env;
  // Only OS plumbing crosses this boundary. Provider credentials travel over the private IPC pipe.
  return { PATH: env.PATH ?? env.Path, SystemRoot: env.SystemRoot, ComSpec: env.ComSpec,
    HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, TMPDIR: home, TMP: home, TEMP: home,
    ELECTRON_RUN_AS_NODE: env.ELECTRON_RUN_AS_NODE,
  };
}

function nativeDeleteApprovals({ turn, surfaceExchanges }: { turn: ByokExecutionInput; surfaceExchanges: AdminCommandSurface["surfaceExchanges"] }): DeleteApprovalPort {
  return createSiteCliApprovals({ surfaceExchanges, randomUUID,
    principalOfRun: () => turn.principal,
    lifecycle: { emit: async ({ input }) => { if (input.event === "agent") turn.onEvent(input.data); },
      suspendSlowRunNotice: () => {}, resumeSlowRunNotice: () => {} },
  }).nativeDeleteApproval;
}

function send(child: ChildProcess, message: WorkerInput) {
  if (child.connected) child.send(message, () => {});
}

function filterMcpProtocolEvents() {
  const duplicateIds = new Set<string>();
  return (event: Record<string, unknown>) => {
    // The site's MCP transport publishes these calls so a card can use its genuine tool-use id.
    if (event.type === "tool_use" && typeof event.id === "string" && typeof event.name === "string" && event.name.startsWith("tovu_")) {
      duplicateIds.add(event.id);
      return false;
    }
    return !(event.type === "tool_result" && typeof event.toolUseId === "string" && duplicateIds.has(event.toolUseId));
  };
}

function reportStartupFailure({ turn, message }: { turn: ByokExecutionInput; message: unknown }) {
  const detail = typeof message === "string" ? message : "The OpenCode process did not start.";
  const missing = /no executable opencode|optional peer|cannot find package|enoent/iu.test(detail);
  const displayMessage = missing ? `The OpenCode executable or runtime packages are missing. ${INSTALL_MESSAGE}` : STARTUP_MESSAGE;
  turn.onFailure({ error: new Error(detail), displayMessage });
}

type HelperOptions = { turn: ByokExecutionInput; cwd: string; mcp: Awaited<ReturnType<typeof openByokMcp>> };

function observeHelper({ child, turn, binding, events, cwd, expectExit }: HelperOptions & {
  child: ChildProcess; binding: AgentHarnessBinding; events: AgentHarnessTurn; expectExit: () => void;
}) {
  let result: AgentHarnessResult = { reason: "error" };
  const nativeApproval = async (proposal: Extract<WorkerOutput, { type: "delete" }>["proposal"]) => {
    let decision;
    try {
      decision = await binding.deleteApproval?.requestApproval(proposal, { turnId: turn.run.id, workspaceRoot: cwd, signal: turn.abort.signal });
    } catch (error) {
      turn.onFailure({ error });
    }
    send(child, { type: "decision", decision: decision ?? { approved: false } });
  };
  const receive = (message: WorkerOutput) => {
    if (message.type === "delete") return void nativeApproval(message.proposal);
    if (message.type === "event") events.onEvent?.(message.event);
    else { result = message.result; expectExit(); }
  };
  child.on("message", receive);
  return () => {
    child.off("message", receive);
    return turn.abort.signal.aborted ? { reason: "cancelled" } as const : result;
  };
}

function helperRequest({ turn, binding, events, mcp }: HelperOptions & { binding: AgentHarnessBinding; events: AgentHarnessTurn }): WorkerInput {
  const { provider, apiKey, model, baseUrl, cwd, loadUserConfig } = binding;
  const redact = (input: string) => redactSecrets({ input }, { policy: "exact-only", exactSecrets: [apiKey] });
  const { history, prompt, runId } = events;
  return { type: "start", system: redact(turn.system), mcp: { url: mcp.url, headers: mcp.headers },
    binding: { provider, apiKey, model: redact(model), baseUrl, cwd, loadUserConfig }, turn: { history, prompt, runId },
  };
}

function watchHelperExit({ stopTree, onFailure }: {
  stopTree: ReturnType<typeof launchChild>["stop"];
  onFailure: ByokExecutionInput["onFailure"];
}) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopping: Promise<void> | undefined;
  return {
    arm: () => {
      // The native process can still be waiting for readiness when Stop arrives.
      timer ??= setTimeout(() => {
        stopping = orFallback({ work: () => stopTree(), fallback: undefined, step: "Stop the assistant process tree" }, {
          observe: ({ error }) => onFailure({ error }),
        });
      }, HELPER_STOP_GRACE_MS);
    },
    clear: async () => {
      clearTimeout(timer);
      await stopping;
    },
  };
}

async function runHelper(options: HelperOptions & { binding: AgentHarnessBinding; events: AgentHarnessTurn }) {
  const { turn, cwd } = options;
  const { child, exited, stop: stopTree } = launchChild({ command: process.execPath, args: [WORKER_ENTRY], cwd, env: helperEnvironment({ home: cwd }),
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  }, { wrapper: "sibling" });
  const watchdog = watchHelperExit({ stopTree, onFailure: turn.onFailure });
  const outcome = observeHelper({ child, ...options, expectExit: watchdog.arm });
  const stop = () => { watchdog.arm(); send(child, { type: "stop" }); };
  const { signal } = turn.abort;
  signal.addEventListener("abort", stop, { once: true });
  child.once("disconnect", watchdog.arm);
  try {
    if (signal.aborted) stop();
    else send(child, helperRequest(options));
    await exited;
    return outcome();
  } finally {
    signal.removeEventListener("abort", stop);
    child.off("disconnect", watchdog.arm);
    await watchdog.clear();
  }
}

function bindHarnessEvents(turn: ByokExecutionInput) {
  const show = filterMcpProtocolEvents();
  let stopReason = "error";
  let started = false;
  let reportedError = false;
  const send: AgentHarnessByokRequest["send"] = (event, payload) => {
    if (event === "end") { stopReason = String(payload.reason); return; }
    if (event !== "agent" || typeof payload.type !== "string") return;
    if (payload.type === "status" && payload.label === "model") started = true;
    if (payload.type === "error") {
      reportedError = true;
      if (!started) return reportStartupFailure({ turn, message: payload.message });
    }
    if (show(payload)) turn.onEvent({ ...payload, type: payload.type });
  };
  return { send, finish: () => {
    if (stopReason === "error" && !reportedError && !turn.abort.signal.aborted) {
      turn.onFailure({ error: new Error("OpenCode helper ended before completing the turn."), ...(!started ? { displayMessage: STARTUP_MESSAGE } : {}) });
    }
    return { stopReason };
  } };
}

async function executeHarness(options: HelperOptions & { approval: DeleteApprovalPort; protocol: AgentHarnessByokRequest["byok"]["protocol"] }) {
  const { turn, cwd, approval, protocol } = options;
  const { send, finish } = bindHarnessEvents(turn);
  const execute = createAgentHarnessByokTurn({ engine: "opencode", loadUserConfig: true,
    createAgent: binding => ({ run: events => runHelper({ ...options, binding, events }) }),
  });
  await execute({ byok: { ...turn.credential, protocol }, messages: turn.messages, cwd, runId: turn.run.id,
    signal: turn.abort.signal, approvals: approval, send,
  });
  return finish();
}

/** Bind the native program and the site's existing approval and tool channels to a single turn. */
export function createOpenCodeByokExecutor({ surfaceExchanges }: Pick<AdminCommandSurface, "surfaceExchanges">, _optional = {}): ByokExecutor {
  return async turn => {
    const { protocol } = turn.credential;
    if (protocol === "azure") {
      turn.onFailure({ error: new Error("Unsupported assistant execution provider."), displayMessage: AZURE_MESSAGE });
      return { stopReason: "error" };
    }
    if (turn.messages.some(message => message.images?.length)) {
      turn.onFailure({ error: new Error("Unsupported assistant image attachment."), displayMessage: "Use the built-in engine to send image attachments." });
      return { stopReason: "error" };
    }
    const cwd = await mkdtemp(join(tmpdir(), "tovu-assistant-"));
    try {
      const mcp = await openByokMcp(turn);
      try { return await executeHarness({ turn, cwd, mcp, approval: nativeDeleteApprovals({ turn, surfaceExchanges }), protocol }); }
      finally { await mcp.close(); }
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  };
}

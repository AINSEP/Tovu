import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAgentRuntimeBindings, type NativeAgentRuntime } from "@jini-ai/agent-runtime";
import { createInMemoryEventLog } from "@jini-ai/daemon";
import type { AssistantHostRequired } from "@jini-ai/daemon/host";
import type { installOwnedJsonAgent, McpLaunchSpec } from "@jini-ai/mcp";
import { createAtomicWriterPort, createFileLockPort } from "@jini-ai/node-adapters/fs";
import { createProcessControlPort, nodeCommandShell, nodeSpawnPort } from "@jini-ai/node-adapters/process";
import { backupOriginalOnce, withFileLock, writeFileAtomicAsync, writeJsonFileAtomicAsync } from "@jini-ai/platform/fs";
import { listProcessSnapshots, stopProcesses, waitForProcessExit } from "@jini-ai/platform/process";

type Pad = Record<string, never>;
type HostRequired = AssistantHostRequired<unknown, unknown, unknown>;
type InstallConnector = typeof installOwnedJsonAgent;
const DESKTOP_MCP_SERVER_NAME = "tovu-desktop";

/** The native runtime is app-owned and is also the source for the desktop inventory. */
export function bindDesktopExecution(
  { agentRuntime, workDir, ensureDirectory, execPath, platform, homeDirectory, installConnector, resolveMcpEntry }: {
    agentRuntime: NativeAgentRuntime;
    workDir: string;
    ensureDirectory: HostRequired["run"]["ensureDirectory"];
    execPath: string;
    platform: NodeJS.Platform;
    homeDirectory: () => string;
    installConnector: InstallConnector;
    resolveMcpEntry: () => string;
  },
  { mcpServeScript }: { mcpServeScript?: string } = {},
): Pick<HostRequired, "run" | "mcp"> {
  const { hostEnv } = agentRuntime;
  const fileLock = createFileLockPort({ withFileLock });
  const writer = createAtomicWriterPort({ writeFileAtomicAsync, writeJsonFileAtomicAsync, backupOriginalOnce });
  const processes = createProcessControlPort({ functions: { listProcessSnapshots, stopProcesses, waitForProcessExit } });
  const serveScript = mcpServeScript ?? path.join(path.dirname(fileURLToPath(resolveMcpEntry())), "bin", "serve.js");
  const launch: McpLaunchSpec = { command: execPath, args: [serveScript], env: { ELECTRON_RUN_AS_NODE: "1" } };
  return {
    run: {
      workDir, ensureDirectory, hostEnv, eventLog: createInMemoryEventLog({}), lifecycleOptions: {},
      runtime: { spawn: nodeSpawnPort, processes, fileLock, writer, commandShell: nodeCommandShell({ env: hostEnv }, { platform }) },
      agentRuntime: createAgentRuntimeBindings({ runtime: agentRuntime }),
      // An isolated CLAUDE_CONFIG_DIR loses the operator's Keychain login on macOS.
      executorOptions: { claudeConfigDirIsolationEnabled: false, mcpServerName: DESKTOP_MCP_SERVER_NAME },
    },
    mcp: {
      launch,
      prepare: async ({ agentId, allowed }, _optional = {}) => {
        if (agentRuntime.getAgentDef({ id: agentId })?.externalMcpInjection !== "env-passthrough") return;
        const home = hostEnv.HOME ?? hostEnv.USERPROFILE ?? homeDirectory();
        await installConnector({ agentId, allowed, files: { fileLock, writer }, spec: launch,
          ctx: { home, platform, serverName: DESKTOP_MCP_SERVER_NAME },
        });
      },
    },
  };
}

const SHUTDOWN_TIMEOUT_MS = 5_000;

/** The shell owns the timer used to bound listener and audit drain. */
export function bindDesktopShutdown(
  { setTimer, clearTimer }: { setTimer: typeof setTimeout; clearTimer: typeof clearTimeout },
  _optional: Pad = {},
): HostRequired["shutdown"] {
  return {
    deadline: (_required, _optional = {}) => {
      const controller = new AbortController();
      const timer = setTimer(() => controller.abort(), SHUTDOWN_TIMEOUT_MS);
      return { signal: controller.signal, dispose: (_required, _optional = {}) => clearTimer(timer) };
    },
  };
}

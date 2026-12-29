/**
 * Is the other end of a loopback connection a process started by this site's own agent runs?
 * Asked only when a local owner session is about to be minted without a credential. Every doubt
 * (no agent daemon, lookup failure, timeout, unsupported platform) answers "no", so a person can
 * never be locked out by this check.
 */
import { execFile } from "node:child_process";
import path from "node:path";
import { orFallback } from "@jini-ai/core/errors/idioms";
import { listProcessSnapshots } from "@jini-ai/platform/process";
import { agentDaemonPids } from "./daemon-supervisor.js";

const PROBE_TIMEOUT_MS = 3_000;
type Pair = { peerPort: number; localPort: number };

export interface AgentRunCallerPorts {
  env?: Readonly<Record<string, string | undefined>>;
  platform?: NodeJS.Platform;
  agentPids?: () => readonly number[];
  run?: (required: { command: string; args: string[] }) => Promise<string>;
  listProcesses?: () => Promise<readonly { pid: number; ppid: number }[]>;
}

function runProbe({ command, args }: { command: string; args: string[] }): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: PROBE_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (error, stdout) => { if (error) reject(error); else resolve(String(stdout)); });
  });
}

const endsAt = (address: string | undefined, port: number): boolean => !!address?.endsWith(`:${port}`);

/** `netstat -ano` rows are `TCP local foreign state pid`; the state word is localized, so unused. */
function netstatOwners({ stdout, peerPort, localPort }: Pair & { stdout: string }): number[] {
  return stdout.split("\n").map((line) => line.trim().split(/\s+/))
    .filter(([, local, foreign]) => endsAt(local, peerPort) && endsAt(foreign, localPort))
    .map((fields) => Number(fields.at(-1)));
}

/** `lsof -Fpn`: a `p<pid>` line, then `n<source>-><destination>` for each of its sockets. */
function lsofOwners({ stdout, peerPort, localPort }: Pair & { stdout: string }): number[] {
  const owners: number[] = [];
  let pid = 0;
  for (const line of stdout.split("\n")) {
    if (line.startsWith("p")) { pid = Number(line.slice(1)); continue; }
    const [source, destination] = line.slice(1).split("->");
    if (line.startsWith("n") && endsAt(source, peerPort) && endsAt(destination, localPort)) owners.push(pid);
  }
  return owners;
}

async function socketOwners(pair: Pair, { platform, run }: Required<Pick<AgentRunCallerPorts, "platform" | "run">>): Promise<number[]> {
  if (platform === "win32") {
    const command = path.win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "netstat.exe");
    return netstatOwners({ ...pair, stdout: await run({ command, args: ["-ano"] }) });
  }
  if (platform !== "darwin" && platform !== "linux") return [];
  // A packaged launch may not have /usr/sbin on PATH.
  const command = platform === "darwin" ? "/usr/sbin/lsof" : "lsof";
  return lsofOwners({ ...pair, stdout: await run({ command, args: ["-nPw", `-iTCP:${pair.peerPort}`, "-Fpn"] }) });
}

function descendsFrom({ pid, roots, parents }: { pid: number; roots: readonly number[]; parents: ReadonlyMap<number, number> }): boolean {
  const seen = new Set<number>();
  for (let at: number | undefined = pid; at !== undefined && at > 1 && !seen.has(at); at = parents.get(at)) {
    if (roots.includes(at)) return true;
    seen.add(at);
  }
  return false;
}

const NODE_PORTS: Required<AgentRunCallerPorts> = {
  env: process.env, platform: process.platform, agentPids: agentDaemonPids, run: runProbe,
  listProcesses: () => listProcessSnapshots({}, { commandLines: false, timeoutMs: PROBE_TIMEOUT_MS }),
};

/**
 * @param required.socket - the request's own socket; its ports name the client end exactly.
 * `TOVU_TEST_AGENT_OWNER_SIGNIN=1` is for automated tests only and is off by default.
 * @complexity One socket probe and one process listing, both bounded; O(processes) walk.
 */
export async function isSignInFromAgentRun(
  { socket }: { socket: { remotePort?: number | undefined; localPort?: number | undefined } },
  overrides: AgentRunCallerPorts = {},
): Promise<boolean> {
  const { env, platform, agentPids, run, listProcesses } = { ...NODE_PORTS, ...overrides };
  if (env.TOVU_TEST_AGENT_OWNER_SIGNIN === "1") return false;
  const roots = agentPids();
  const { remotePort: peerPort, localPort } = socket;
  if (!roots.length || !peerPort || !localPort) return false;
  return orFallback({ work: async () => {
    const owners = await socketOwners({ peerPort, localPort }, { platform, run });
    if (!owners.length) return false;
    const parents = new Map((await listProcesses()).map(({ pid, ppid }) => [pid, ppid]));
    return owners.some((pid) => descendsFrom({ pid, roots, parents }));
  }, fallback: false, step: "Check whether an agent run opened the sign-in" });
}

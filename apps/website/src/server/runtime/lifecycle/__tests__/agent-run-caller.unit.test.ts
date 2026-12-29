import assert from "node:assert/strict";
import test from "node:test";

import { isSignInFromAgentRun, type AgentRunCallerPorts } from "../agent-run-caller.js";

const socket = { remotePort: 51000, localPort: 3000 };
// Both ends of the connection, as lsof lists them: the server (pid 10) and the client (pid 30).
const lsof = "p10\nf5\nn127.0.0.1:3000->127.0.0.1:51000\np30\nf6\nn127.0.0.1:51000->127.0.0.1:3000\n";
const processes = [{ pid: 10, ppid: 1 }, { pid: 20, ppid: 10 }, { pid: 25, ppid: 20 }, { pid: 30, ppid: 25 }];
const ports = (overrides: AgentRunCallerPorts = {}): AgentRunCallerPorts => ({
  env: {}, platform: "darwin", agentPids: () => [20], run: async () => lsof,
  listProcesses: async () => processes, ...overrides,
});

test("a client descended from the agent daemon is an agent run", async () => {
  assert.equal(await isSignInFromAgentRun({ socket }, ports()), true);
});

test("a client outside the agent daemon's tree is not, even though the server is its ancestor", async () => {
  const outside = [{ pid: 10, ppid: 1 }, { pid: 20, ppid: 10 }, { pid: 30, ppid: 1 }];
  assert.equal(await isSignInFromAgentRun({ socket }, ports({ listProcesses: async () => outside })), false);
});

test("Windows netstat rows name the client process", async () => {
  const netstat = "  TCP    [::1]:3000     [::1]:51000    ESTABLISHED    10\r\n  TCP    [::1]:51000    [::1]:3000     ESTABLISHED    30\r\n";
  assert.equal(await isSignInFromAgentRun({ socket }, ports({ platform: "win32", run: async () => netstat })), true);
});

test("any doubt signs the caller in as before", async () => {
  const fail = async (): Promise<never> => { throw new Error("timed out"); };
  for (const overrides of [{ run: fail }, { listProcesses: fail }, { listProcesses: async () => [] },
    { platform: "freebsd" as const }, { agentPids: () => [] }]) {
    assert.equal(await isSignInFromAgentRun({ socket }, ports(overrides)), false);
  }
});

test("the test switch allows an agent run", async () => {
  assert.equal(await isSignInFromAgentRun({ socket }, ports({ env: { TOVU_TEST_AGENT_OWNER_SIGNIN: "1" } })), false);
});

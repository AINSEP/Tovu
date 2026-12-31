import assert from "node:assert/strict";
import { unlink } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const [scenario, target, command] = process.argv.slice(2);
assert.ok(target && isAbsolute(target));
assert.equal(command, "acp", "exercise the live OpenCode wire");
const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT ?? "{}");
const sessionId = "fixture-session";
const tool = { tool: "apply_patch", callID: "fixture-delete" };

async function listSiteTools() {
  const bridge = config.mcp?.jini;
  assert.equal(bridge?.type, "remote");
  const client = new Client({ name: "scripted-opencode", version: "1.0.0" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(bridge.url), { requestInit: { headers: bridge.headers } }));
    const { tools } = await client.listTools();
    assert.ok(tools.some(({ name }) => name === "site_guide"));
  } finally {
    await client.close();
  }
}

async function loadDeleteHook(directory: string) {
  assert.equal(config.plugin?.length, 1);
  if (scenario === "missing-hook") return undefined;
  const { default: setup } = await import(config.plugin[0]);
  const hooks = await setup({ directory });
  await hooks.config?.(config);
  return hooks["tool.execute.before"];
}

const send = (frame: Record<string, unknown>) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n");
let beforeTool: Awaited<ReturnType<typeof loadDeleteHook>>;
let directory: string;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") {
    send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  } else if (method === "session/new") {
    await listSiteTools();
    assert.equal(typeof params?.cwd, "string");
    directory = params.cwd;
    beforeTool = await loadDeleteHook(directory);
    send({ id, result: { sessionId } });
  } else if (method === "session/prompt") {
    assert.ok(beforeTool, "the engine must fail before sending a prompt when the hook did not load");
    let text = "OpenCode replied";
    if (scenario === "delete") {
      const args = { patchText: `*** Begin Patch\n*** Delete File: ${target}\n*** End Patch` };
      let refused = false;
      try {
        await beforeTool(tool, { args });
      } catch (error) {
        assert.match(String(error), /not approved|refused|cancel/i);
        text = "Delete refused";
        refused = true;
      }
      if (!refused) {
        // This is the fixture's only write. It models the native call after the real hook returns.
        await unlink(target);
        text = "File deleted";
      }
    }
    send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
    send({ id, result: { stopReason: "end_turn" } });
  } else {
    throw new Error(`Unexpected ACP method: ${method}`);
  }
}

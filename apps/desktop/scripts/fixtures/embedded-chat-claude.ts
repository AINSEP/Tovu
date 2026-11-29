// Deterministic CLI substitute for smoke-packaged-embedded-chat.ts. No model or login is used.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { stdin } from "node:process";
import { setTimeout as delay } from "node:timers/promises";

type BridgeEnv = { JINI_DAEMON_URL: string; JINI_DAEMON_TOKEN: string; JINI_RUN_ID: string };
type Delegated = { result: { status: string; output: { isError: boolean } } };

async function probe({ root, configPath }: { root: string; configPath: string }, _optional = {}): Promise<void> {
  const config = JSON.parse(await readFile(configPath, "utf8")) as { mcpServers: { jini: { env: BridgeEnv } } };
  const { JINI_DAEMON_URL: url, JINI_DAEMON_TOKEN: token, JINI_RUN_ID: runId } = config.mcpServers.jini.env;
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(runId, /^[a-z0-9-]+$/i);
  assert.ok(token);
  const request = async <T>({ route, body }: { route: string; body?: string }, _options = {}): Promise<T> => {
    const response = await fetch(url + route, {
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      method: body ? "POST" : "GET", body, signal: AbortSignal.timeout(5_000),
    });
    assert.equal(response.status, 200);
    return await response.json() as T;
  };
  const toolId = "desktop.list_sites";
  const search = await request<{ hits: { id: string }[] }>({ route: "/api/tools/search?q=desktop.list_sites" });
  assert.ok(search.hits.some(hit => hit.id === toolId));
  const describe = await request<{ id: string; inputSchema: { type: string } }>({ route: `/api/tools/${toolId}` });
  assert.equal(describe.id, toolId);
  assert.equal(describe.inputSchema.type, "object");
  const delegated = await request<Delegated>({ route: "/api/delegated-tool-calls",
    body: JSON.stringify({ runId, toolUseId: `smoke-${runId}`, toolId, input: {} }) });
  assert.equal(delegated.result.status, "completed");
  assert.equal(delegated.result.output.isError, false);
  const evidence = path.join(root, `${runId}.json`);
  await writeFile(`${evidence}.tmp`, JSON.stringify({ url, pid: process.pid }));
  await rename(`${evidence}.tmp`, evidence);
}

const [root = "", ...args] = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("2.1.309 (Claude Code)");
} else if (args.includes("--help")) {
  console.log("--mcp-config --strict-mcp-config --append-system-prompt --include-partial-messages --setting-sources");
} else if (args.includes("--mcp-config")) {
  try {
    // The runtime will keep stdin open for later turns. Wait for the first prompt, not EOF.
    await once(stdin, "data");
    stdin.resume();
    await probe({ root, configPath: args[args.indexOf("--mcp-config") + 1] ?? "" });
    await delay(90_000);
    process.exitCode = 1; // Quit should have cancelled this live process.
    stdin.pause();
  } catch {
    console.error("packaged embedded chat: CLI fixture failed");
    process.exitCode = 1;
    stdin.pause();
  }
}

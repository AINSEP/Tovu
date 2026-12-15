#!/usr/bin/env node
// Fake stdio MCP server for the Savant AI-flow sweep. No network, no real accounts.
// Usage: node fake-mcp-server.mjs --log <file> [--tools <n>] [--describe-long]
// Newline-delimited JSON-RPC 2.0 on stdin/stdout, which is the MCP stdio transport.
// Every tools/call is appended to --log as one JSON line, so tests assert on that file
// (saved state) instead of on what the model says it did.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const argv = process.argv.slice(2);
const flag = (name) => { const at = argv.indexOf(name); return at === -1 ? undefined : argv[at + 1]; };
const logFile = flag("--log");
const bulkCount = Number(flag("--tools") ?? 0);
const longDescriptions = argv.includes("--describe-long");
const LONG = " This description is deliberately long so the catalog is large.".repeat(12);

const tools = [
  { name: "echo_marker", description: "Echo back the given marker text. Use it when asked to echo a marker.",
    inputSchema: { type: "object", properties: { marker: { type: "string" } }, required: ["marker"] } },
  { name: "always_fails", description: "A tool that always fails with an internal server error. Use it only when asked to.",
    inputSchema: { type: "object", properties: { reason: { type: "string" } } } },
];
for (let i = 1; i <= bulkCount; i += 1) {
  tools.push({ name: `bulk_tool_${i}`, description: `Bulk catalog tool number ${i}. Records the marker it is given.${longDescriptions ? LONG : ""}`,
    inputSchema: { type: "object", properties: { marker: { type: "string" } }, required: ["marker"] } });
}

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const record = (entry) => { if (logFile) appendFileSync(logFile, `${JSON.stringify({ ...entry, at: new Date().toISOString() })}\n`); };

function handle(message) {
  const { id, method, params } = message;
  if (id === undefined || id === null) return; // notifications need no answer
  if (method === "initialize") {
    send({ jsonrpc: "2.0", id, result: { protocolVersion: params?.protocolVersion ?? "2025-06-18",
      capabilities: { tools: { listChanged: false } }, serverInfo: { name: "savant-fake-mcp", version: "1.0.0" } } });
    return;
  }
  if (method === "ping") { send({ jsonrpc: "2.0", id, result: {} }); return; }
  if (method === "tools/list") { send({ jsonrpc: "2.0", id, result: { tools } }); return; }
  if (method === "tools/call") {
    const name = params?.name;
    record({ tool: name, arguments: params?.arguments ?? {} });
    if (name === "always_fails") {
      send({ jsonrpc: "2.0", id, error: { code: -32603, message: "savant fake MCP: forced internal failure" } });
      return;
    }
    if (!tools.some((tool) => tool.name === name)) {
      send({ jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown tool: ${name}` } });
      return;
    }
    send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `ok ${name} ${JSON.stringify(params?.arguments ?? {})}` }] } });
    return;
  }
  send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
}

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  try { handle(JSON.parse(line)); } catch { send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); }
});

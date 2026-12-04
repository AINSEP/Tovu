/**
 * @file The app-level agent's tool set (`desktop-agent-tools.ts`), driven through the registrations
 * it returns: the shared desktop table adapted under `desktop.` and `desktop.navigate`.
 * Site descriptors are prepared separately for each run by the gateway.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import type { ToolExecutionContext, ToolRegistration } from "@jini-ai/core";

import {
  buildDesktopAgentTools,
  DESKTOP_TOOL_PREFIX,
  NAVIGABLE_SECTIONS,
  type DesktopAgentToolDeps,
} from "./desktop-agent-tools.ts";
import { describeSitesMcpTools } from "./sites-mcp-tools.ts";
import { SITE_ORIGIN, sitesFilePath, trackSite } from "./tracked-sites.ts";
import { createTempDirAllocator } from "../../../development/test-support/temp-dir.ts";

const makeTempDir = createTempDirAllocator({ registerCleanup: after });

function tempDir(): string {
  return makeTempDir({ prefix: "tovu-desktop-agent-tools-" });
}

/** One call's context, as Jini's ToolExecutor hands it to a handler. */
function call(runId: string, input: unknown): ToolExecutionContext {
  return { executionId: `exec-${runId}`, principal: { id: "operator" }, run: { id: runId }, input, signal: new AbortController().signal };
}

function harness(overrides: Partial<DesktopAgentToolDeps> = {}) {
  const projectsPath = sitesFilePath({ userDataDir: tempDir() });
  const navigated: string[] = [];
  const tools = buildDesktopAgentTools({
    sitesToolContext: { beforeAddedRows: () => {}, projectsPath, revealPath: async () => {} },
    navigate: ({ section }) => navigated.push(section),
    ...overrides,
  });
  const byId = new Map(tools.map((tool) => [tool.descriptor.id, tool]));
  const tool = (id: string): ToolRegistration => {
    const found = byId.get(id);
    assert.ok(found, `no tool ${id}`);
    return found;
  };
  return { tools, tool, projectsPath, navigated };
}

test("every shared desktop verb is offered under desktop., with its own description and read-only flag", () => {
  const h = harness();
  const shared = describeSitesMcpTools({}, { legacyOnly: true });
  for (const row of shared) {
    const tool = h.tool(`${DESKTOP_TOOL_PREFIX}${row.name}`);
    assert.equal(tool.descriptor.description, row.description, "one description, never re-declared");
    assert.equal(tool.descriptor.inputSchema, row.inputSchema);
    assert.equal(tool.descriptor.readOnly, row.annotations.readOnlyHint === true);
  }
  assert.deepEqual(h.tools.map((tool) => tool.descriptor.id), [
    ...shared.map((row) => `desktop.${row.name}`),
    "desktop.navigate",
  ]);
});

test("every tool is the local operator's own: the policy allows any call", () => {
  const h = harness();
  for (const tool of h.tools) {
    assert.equal(tool.policy.authorize({ principal: { id: "operator" }, run: { id: "r" }, tool: tool.descriptor, input: {} }), "allow");
  }
});

test("a shared desktop verb runs the real table and returns its text with the structured payload", async () => {
  const h = harness();
  const site = path.join(tempDir(), "alpha");
  trackSite({ beforeAddedRows: () => {}, projectsPath: h.projectsPath, siteDir: site }, { origin: SITE_ORIGIN.adopted });
  const listed = await h.tool("desktop.list_sites").handler(call("r1", undefined)) as { text: string; structured: { count: number }; isError: boolean };
  assert.equal(listed.isError, false);
  assert.equal(listed.structured.count, 1);
  assert.equal(listed.text, `alpha — ${site} (folder missing)`);
});

test("a shared desktop verb's refusal stays a result the model can read, flagged isError", async () => {
  const h = harness();
  const refused = await h.tool("desktop.reveal_site_folder").handler(call("r1", { siteDir: "/not/tracked" })) as { text: string; isError: boolean };
  assert.equal(refused.isError, true);
  assert.ok(refused.text.length > 0);
});

test("desktop.navigate switches to a known section and refuses anything else without navigating", async () => {
  const h = harness();
  const navigate = h.tool("desktop.navigate");
  assert.deepEqual(navigate.descriptor.inputSchema, {
    type: "object", properties: { section: { type: "string", enum: [...NAVIGABLE_SECTIONS] } }, required: ["section"], additionalProperties: false,
  });
  assert.deepEqual(await navigate.handler(call("r1", { section: "marketplace" })), { text: "Switched to marketplace." });
  assert.deepEqual(h.navigated, ["marketplace"]);
  for (const input of [{ section: "billing" }, { section: 7 }, null]) {
    const refused = await navigate.handler(call("r1", input)) as { text: string; isError: boolean };
    assert.equal(refused.isError, true);
    assert.match(refused.text, /^Unknown section .*\. Use one of: projects, marketplace\.$/);
  }
  assert.deepEqual(h.navigated, ["marketplace"], "a refused section never moves the shell");
});

test("the static registry contains only desktop registrations; site descriptors belong to each run", () => {
  const h = harness();
  assert.ok(h.tools.every(tool => tool.descriptor.id.startsWith("desktop.")));
  assert.equal(h.tools.some(tool => tool.descriptor.id === "site.list_tools"), false);
  assert.equal(h.tools.some(tool => tool.descriptor.id === "site.call_tool"), false);
});

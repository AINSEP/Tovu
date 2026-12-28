/** A8 seam proofs for the portable plugin host (moved to @jini-ai/agent-plugins/connect/plugin-host in A9): the required grant port runs after provisioning
 * and its failure warnings, with the failed servers skipped and the approved enable passed through;
 * an approved enable with failures refuses before any grant; and no portable A8 file has an import
 * edge into the A10 connect cycle, and none falls back to Tovu's projections (legacy fallback lives
 * only in the T shims at the old paths and the T binder). */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ToolInputError } from "@jini-ai/core";
import type { ProvisionAgentPluginMcpServersResult } from "@jini-ai/agent-plugins/connect";
import { createPluginHost, type PluginHostDeps } from "@jini-ai/agent-plugins/connect/plugin-host";

type Call = { readonly step: string; readonly detail?: unknown };

type Unprovisioned = readonly { serverKey: string; reason: string }[];
function hostWith({ calls, failed }: { calls: Call[]; failed: Unprovisioned }, { skipped = [] }: { skipped?: Unprovisioned } = {}) {
  const projections = {} as PluginHostDeps<never>["mcpPorts"]["projections"];
  const mcpPorts = { projections, classifyError: () => "other" as const };
  const mcp = { repo: { tag: "repo" }, applyAccess: async () => {}, notifyRosterChanged: async () => {} } as unknown as PluginHostDeps<never>["mcp"];
  const deps: PluginHostDeps<never> = {
    workspaceId: "ws", agentPluginLayout: { tag: "layout" } as never, clock: { now: () => new Date(0) } as never, namespace: "other-host",
    discoverPlugins: async () => [], getActivation: async () => null,
    lifecycle: {
      listInstalled: async () => [], preferInstalled: async ({ installed }) => installed, readIdentity: async () => { throw new Error("unused"); },
      isEnabled: async () => false, inactivePluginIds: async () => new Set(), assertWritable: async () => {}, setEnabled: async () => { throw new Error("unused"); }, uninstall: async () => undefined,
    },
    installedMcp: {} as never, classifyTrust: () => "auto-admit", declinedAccessActor: "other-host:declined",
    withLock: ({ run }) => run(), mcp, mcpPorts,
    grantSignedInDefaults: async (required, optional) => { calls.push({ step: "grant", detail: { required, optional } }); return []; },
    warn: message => calls.push({ step: "warn", detail: message }),
    messages: { provisioningFailed: ({ pluginId }) => `other-host: ${pluginId} failed`, approvedSnapshotMissing: () => "other-host: no key", approvedLoadFailed: ({ detail }) => `other-host: ${detail}`, combinedGrantRejected: ({ detail }) => `other-host grant: ${detail}`, sourceConfiguredSeparately: ({ connectionId }) => `other-host: ${connectionId} differs`, sseTransportUnsupported: () => "other-host: sse", headersUnsupported: () => "other-host: headers" },
  };
  const servers = { a: { type: "http", url: "https://a.example" }, b: { type: "http", url: "https://b.example" } };
  const host = createPluginHost({ deps }, {
    resolveMcpServers: async () => { calls.push({ step: "resolve" }); return servers as never; },
    provisionMcpServers: async (port) => { calls.push({ step: "provision", detail: port }); const result: ProvisionAgentPluginMcpServersResult = { provisioned: [], alreadyProvisioned: [], adopted: [], failed, skipped }; return result; },
  });
  return { capability: host.getHostCapability({ capability: "agent-plugin-lifecycle" })!, deps, servers, mcpPorts };
}

test("grant port runs after provisioning and its failure warnings, skipping exactly the failed servers", async () => {
  const calls: Call[] = [];
  const { capability, deps, servers, mcpPorts } = hostWith({ calls, failed: [{ serverKey: "b", reason: "boom" }] });
  await capability.provisionMcp({ pluginId: "p", principalId: "u" });
  assert.deepEqual(calls.map(call => call.step), ["resolve", "provision", "warn", "grant"]);
  // The host hands provisioning one request object (Jini plugin-host: `{ deps: mcp, workspaceId, pluginId, servers, principalId, classifyTrust, messages }`),
  // not the MCP port itself; the port rides in `deps`, and the rest is what this host configured.
  const provision = calls[1]!.detail as { deps: unknown; workspaceId: string; pluginId: string; servers: unknown; principalId: string; classifyTrust: unknown; messages: unknown };
  assert.equal(provision.deps, deps.mcp, "provisioning receives the host's same MCP port instance");
  assert.equal(provision.workspaceId, "ws");
  assert.equal(provision.pluginId, "p");
  assert.equal(provision.servers, servers, "provisioning gets the same resolved declaration object the grant later gets");
  assert.equal(provision.principalId, "u");
  assert.equal(provision.classifyTrust, deps.classifyTrust);
  assert.equal(provision.messages, deps.messages);
  const { required, optional } = calls[3]!.detail as { required: { deps: Record<string, unknown>; pluginId: string; servers: unknown }; optional: Record<string, unknown> };
  assert.equal(required.pluginId, "p");
  assert.equal(required.servers, servers, "the same resolved declaration object reaches the grant");
  assert.deepEqual(optional, { skipServerKeys: ["b"] }, "failed servers skipped; no approvedEnable for a background enable");
  assert.equal(required.deps.repo, deps.mcp.repo);
  assert.equal(required.deps.projections, mcpPorts.projections, "the host's one resolved projection pair");
  assert.equal(required.deps.agentPluginLayout, deps.agentPluginLayout);
});

test("a server provisioning skipped gets no grant", async () => {
  const calls: Call[] = [];
  const { capability } = hostWith({ calls, failed: [] }, { skipped: [{ serverKey: "a", reason: "unsupported" }] });
  await capability.provisionMcp({ pluginId: "p", principalId: "u" });
  const grant = calls.find(call => call.step === "grant")!.detail as { optional: Record<string, unknown> };
  assert.deepEqual(grant.optional, { skipServerKeys: ["a"] });
});

test("approved enable passes principal and approved snapshot key to the grant port", async () => {
  const calls: Call[] = [];
  const { capability } = hostWith({ calls, failed: [] });
  await capability.provisionMcp({ pluginId: "p", principalId: "u" }, { approvedEnable: true, approvedEnableKey: "key-1" });
  const grant = calls.find(call => call.step === "grant")!.detail as { optional: Record<string, unknown> };
  assert.deepEqual(grant.optional, { skipServerKeys: [], approvedEnable: { principalId: "u", accessKey: "key-1" } });
});

test("approved enable whose provisioning failed refuses with host copy before any grant", async () => {
  const calls: Call[] = [];
  const { capability } = hostWith({ calls, failed: [{ serverKey: "b", reason: "boom" }] });
  await assert.rejects(capability.provisionMcp({ pluginId: "p", principalId: "u" }, { approvedEnable: true, approvedEnableKey: "key-1" }),
    (error: unknown) => error instanceof ToolInputError && error.message === "other-host: p failed");
  assert.equal(calls.some(call => call.step === "grant"), false);
});

const here = path.dirname(fileURLToPath(import.meta.url));
/** A9: inspect published bodies and declarations through the public entry, without a workspace source tree. */
const connectDist = path.dirname(fileURLToPath(import.meta.resolve("@jini-ai/agent-plugins/connect")));
const MOVED = ["plugin-host/index", "ports", "federate-mcp", "enable-access", "apply-connect-defaults", "switch-on-saved-token", "connection-status"]
  .flatMap(name => [path.join(connectDist, `${name}.js`), path.join(connectDist, `${name}.d.ts`)]);
const packageDist = path.resolve(connectDist, "..");

function specifiersOf(file: string): string[] {
  const text = fs.readFileSync(file, "utf8");
  return [...text.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)["']([^"']+)["']/g)].map(match => match[1]!);
}

test("moved A8 bodies have no import edge back into Tovu (so none into the A10 connect cycle)", () => {
  for (const file of MOVED) {
    assert.ok(fs.existsSync(file), file);
    for (const specifier of specifiersOf(file)) {
      assert.equal(specifier.startsWith("#src/"), false, `${file} imports ${specifier}`);
      if (specifier.startsWith(".")) assert.ok(path.resolve(path.dirname(file), specifier).startsWith(packageDist), `${file} leaves the package: ${specifier}`);
    }
  }
});

test("moved plugin host and bodies import no Jini package other than core", () => {
  for (const file of MOVED) {
    const jini = specifiersOf(file).filter(specifier => specifier.startsWith("@jini-ai/"));
    assert.deepEqual(jini.filter(specifier => !specifier.startsWith("@jini-ai/core")), [], file);
  }
  for (const file of MOVED.slice(0, 2)) {
    const text = fs.readFileSync(file, "utf8");
    assert.equal(/contracts\/headless|@jini-ai\/plugins|@jini-ai\/platform|mcp-host-bindings|node:/.test(text), false, "no headless barrel, plugins/platform package, Tovu projection fallback or node built-in");
  }
});

test("moved A8 bodies take required projection ports: none imports Tovu's projection fallback", () => {
  for (const file of MOVED) assert.equal(/mcp-host-bindings/.test(specifiersOf(file).join("\n")), false, `${file} imports mcp-host-bindings`);
});

import { listTokenSignInPlugins } from "@jini-ai/agent-plugins/connect";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import {
  firstNewSiteAgentPluginTokenRefusal,
  listBundledAgentPluginServers,
  listNewSiteAgentPluginTokenSignInPlugins,
  NEW_SITE_AGENT_PLUGIN_TOKENS_SHAPE_ERROR,
  parseNewSiteAgentPluginTokens,
  resolveBundledAgentPlugin,
} from "../../new-site-agent-plugin-tokens.js";

/**
 * @file `new-site-agent-plugin-tokens.ts`: the create-time token rules the admin route and `tovu init` share —
 * shape, refusal messages, and reading the bundled plugins a new site will get.
 */

const MCP_SCHEMA = "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json";

let root: string;

function writePlugin(dirName: string, name: string, mcp: unknown): void {
  const dir = path.join(root, dirName);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({ name, version: "1.0.0" }));
  fs.writeFileSync(path.join(dir, "mcp.json"), JSON.stringify({ $schema: MCP_SCHEMA, ...(mcp as object) }));
}

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "new-site-agent-plugin-tokens-"));
  writePlugin("supabase", "supabase", {
    mcpServers: {
      supabase: {
        type: "streamable-http",
        url: "https://mcp.supabase.com/mcp",
        tokenAuth: { helpUrl: "https://supabase.com/dashboard/account/tokens", probeUrl: "https://api.supabase.com/v1/projects" },
      },
    },
  });
  writePlugin("plain", "plain", { mcpServers: { plain: { type: "streamable-http", url: "https://example.com/mcp" } } });
  // Retired ids are never seeded, so never offered.
  writePlugin("tovu-deploy-fly", "tovu-deploy-fly", {
    mcpServers: { fly: { type: "streamable-http", url: "https://fly.example/mcp", tokenAuth: { helpUrl: "https://fly.example/t", probeUrl: "https://fly.example/p" } } },
  });
  fs.mkdirSync(path.join(root, "no-manifest"));
});

after(() => fs.rmSync(root, { recursive: true, force: true }));

test("parse: absent is none; blanks are dropped; values are trimmed", () => {
  assert.deepEqual(parseNewSiteAgentPluginTokens({ raw: undefined }), { ok: true, tokens: {} });
  assert.deepEqual(parseNewSiteAgentPluginTokens({ raw: null }), { ok: true, tokens: {} });
  assert.deepEqual(parseNewSiteAgentPluginTokens({ raw: { supabase: "  sbp_x  ", other: "   " } }), { ok: true, tokens: { supabase: "sbp_x" } });
});

test("parse: a non-object, a bad plugin id, a non-string, an over-long token, or too many entries are refused", () => {
  const refused = { ok: false, error: NEW_SITE_AGENT_PLUGIN_TOKENS_SHAPE_ERROR };
  assert.deepEqual(parseNewSiteAgentPluginTokens({ raw: "sbp_x" }), refused);
  assert.deepEqual(parseNewSiteAgentPluginTokens({ raw: ["sbp_x"] }), refused);
  assert.deepEqual(parseNewSiteAgentPluginTokens({ raw: { "Not An Id": "x" } }), refused);
  assert.deepEqual(parseNewSiteAgentPluginTokens({ raw: { supabase: 5 } }), refused);
  assert.deepEqual(parseNewSiteAgentPluginTokens({ raw: { supabase: "x".repeat(4097) } }), refused);
  const nine = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`p${i}`, "x"]));
  assert.deepEqual(parseNewSiteAgentPluginTokens({ raw: nine }), refused);
});

test("refusals: invalid and unsupported stop the create with the plugin's name; ok and unavailable do not", async () => {
  assert.deepEqual((await firstNewSiteAgentPluginTokenRefusal({ tokens: { supabase: "fixture-token" }, check: async () => "invalid" })), {
    pluginId: "supabase", code: "AGENT_PLUGIN_TOKEN_INVALID",
    error: "That Supabase access token didn't work. Check it, or leave it empty and connect Supabase later from chat. No site was created.",
  });
  assert.equal((await firstNewSiteAgentPluginTokenRefusal({ tokens: { supabase: "fixture-token" }, check: async () => "unsupported" }))?.code, "AGENT_PLUGIN_TOKEN_UNSUPPORTED");
  assert.equal((await firstNewSiteAgentPluginTokenRefusal({ tokens: { supabase: "fixture-token" }, check: async () => "ok" })), null);
  assert.equal((await firstNewSiteAgentPluginTokenRefusal({ tokens: { supabase: "fixture-token" }, check: async () => "unavailable" })), null);
});

test("firstNewSiteAgentPluginTokenRefusal names the first refused plugin and never carries a token", async () => {
  const checked: { pluginId: string; token: string }[] = [];
  const refusal = await firstNewSiteAgentPluginTokenRefusal({ check: async ({ pluginId, token }) => {
    checked.push({ pluginId, token });
    return pluginId === "b" ? "invalid" : "ok";
  }, tokens: { a: "tok-a", b: "tok-b", c: "tok-c" } });
  assert.equal(refusal?.pluginId, "b");
  assert.deepEqual(checked, [{ pluginId: "a", token: "tok-a" }, { pluginId: "b", token: "tok-b" }], "checking stops at the first refusal");
  assert.ok(!JSON.stringify(refusal).includes("tok-b"));
  assert.equal(await firstNewSiteAgentPluginTokenRefusal({ check: async () => "ok", tokens: { a: "x" } }), null);
});

test('a permission refusal stops onboarding without calling the token invalid', async () => {
  const refusal = await firstNewSiteAgentPluginTokenRefusal({ check: async () => 'refused', tokens: { supabase: 'permission-limited-token' } });
  assert.equal(refusal?.code, 'AGENT_PLUGIN_TOKEN_REFUSED');
  assert.match(refusal!.error, /refused for this purpose/);
  assert.doesNotMatch(refusal!.error, /invalid|permission-limited-token/i);
});

test("bundled plugins: read by manifest name; retired and manifest-less dirs are skipped; an absent root is empty", async () => {
  const ids = (await listBundledAgentPluginServers({ bundledSourceRoot: root })).map((p) => p.pluginId).sort();
  assert.deepEqual(ids, ["plain", "supabase"]);
  assert.deepEqual(await listBundledAgentPluginServers({ bundledSourceRoot: path.join(root, "missing") }), []);
  assert.ok(await resolveBundledAgentPlugin({ bundledSourceRoot: root })("supabase"));
  assert.equal(await resolveBundledAgentPlugin({ bundledSourceRoot: root })("nope"), null);
});

test("the token sign-in list over bundled plugins offers only plugins that declare tokenAuth", async () => {
  const plugins = await listTokenSignInPlugins({ workspaceId: "new-site", listPlugins: () => listBundledAgentPluginServers({ bundledSourceRoot: root }) });
  assert.deepEqual(plugins, [{ pluginId: "supabase", displayName: "Supabase", helpUrl: "https://supabase.com/dashboard/account/tokens" }]);
});

test("a missing supplied bundled root never falls back to the shipped plugins", async () => {
  const paths = { bundledSourceRoot: path.join(root, "missing") };
  assert.deepEqual(await listNewSiteAgentPluginTokenSignInPlugins(paths), []);
  assert.equal(await resolveBundledAgentPlugin(paths)("supabase"), null);
});

test("the new-site sign-in list reads the given bundled root", async () => {
  assert.deepEqual(await listNewSiteAgentPluginTokenSignInPlugins({ bundledSourceRoot: root }), await listTokenSignInPlugins({ workspaceId: "new-site", listPlugins: () => listBundledAgentPluginServers({ bundledSourceRoot: root }) }));
});

test("a bundled dir whose manifest name is not a valid plugin id is skipped", async (t) => {
  const badRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bundled-bad-name-"));
  t.after(() => fs.rmSync(badRoot, { recursive: true, force: true }));
  fs.mkdirSync(path.join(badRoot, "bad"));
  fs.writeFileSync(path.join(badRoot, "bad", "plugin.json"), JSON.stringify({ name: "Not A Valid Id" }));
  fs.mkdirSync(path.join(badRoot, "numeric"));
  fs.writeFileSync(path.join(badRoot, "numeric", "plugin.json"), JSON.stringify({ name: 7 }));
  assert.deepEqual(await listBundledAgentPluginServers({ bundledSourceRoot: badRoot }), []);
});

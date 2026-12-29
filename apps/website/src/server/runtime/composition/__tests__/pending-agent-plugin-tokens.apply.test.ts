import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { InMemoryKeyring } from "#src/features/webhooks/keyring.env";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";

import { applyPendingAgentPluginTokens, listPendingAgentPluginTokenIds, PENDING_AGENT_PLUGIN_TOKENS_FILENAME, sealPendingAgentPluginTokensForNewSite } from "../pending-agent-plugin-tokens.js";
import { siteSecretSealer } from "../storage-secret.js";

/**
 * @file `applyPendingAgentPluginTokens`: the new site's first boot opens the tokens create-site
 * onboarding sealed for it, imports each, and deletes the file once every token was handled.
 * Most cases use a real AES-GCM sealer over an in-memory keyring. The onboarding round-trip also
 * exercises the production writer and boot key source with an isolated environment-provided key.
 */

const TOKEN = "sbp_pending_token_never_logged";
const aad = (pluginId: string) => `tovu:agent-plugin-pending-token:v1:${pluginId}`;

let siteDir: string;
let sealer: AesGcmSecretSealer;
let keyring: InMemoryKeyring;

beforeEach(() => {
  siteDir = fs.mkdtempSync(path.join(os.tmpdir(), "pending-tokens-"));
  keyring = new InMemoryKeyring();
  sealer = new AesGcmSecretSealer({ keyring });
});

afterEach(() => fs.rmSync(siteDir, { recursive: true, force: true }));

const target = () => path.join(siteDir, PENDING_AGENT_PLUGIN_TOKENS_FILENAME);

async function writePending(tokens: Record<string, string>, sealWith = sealer): Promise<void> {
  const key = await keyring.activeKey();
  const sealed: Record<string, unknown> = {};
  for (const [pluginId, token] of Object.entries(tokens)) sealed[pluginId] = await sealWith.seal({ plaintext: token, key, aad: aad(pluginId) });
  fs.writeFileSync(target(), JSON.stringify({ version: 1, tokens: sealed }));
}

function recorder() {
  const logs = { info: [] as string[], warn: [] as string[] };
  return { logs, log: { info: (m: string) => void logs.info.push(m), warn: (m: string) => void logs.warn.push(m) } };
}

test("no pending file: nothing is imported and nothing is logged", async () => {
  const { logs, log } = recorder();
  const calls: string[] = [];
  await applyPendingAgentPluginTokens({ siteDir, sealer, importToken: async ({ pluginId: id }) => (calls.push(id), "saved"), log });
  assert.deepEqual(calls, []);
  assert.deepEqual(logs, { info: [], warn: [] });
});

test("every token imported: each is opened with its plugin id, logged without the token, and the file is deleted", async () => {
  await writePending({ supabase: TOKEN, other: "tok-other" });
  const { logs, log } = recorder();
  const calls: Array<[string, string]> = [];
  await applyPendingAgentPluginTokens(
    { siteDir, sealer, importToken: async ({ pluginId: id, token }) => (calls.push([id, token]), id === "other" ? "already-connected" : "saved"),
    log },
  );
  assert.deepEqual(calls.sort(), [["other", "tok-other"], ["supabase", TOKEN]]);
  assert.equal(fs.existsSync(target()), false, "a fully handled file is deleted");
  assert.deepEqual(logs.info, ["[agent-plugins] connected 'supabase' with the access token given when this site was created."]);
  assert.deepEqual(logs.warn, []);
});

test("an operator-off plugin: the token is saved, the log says it stays off, and the file is deleted", async () => {
  await writePending({ supabase: TOKEN });
  const { logs, log } = recorder();
  await applyPendingAgentPluginTokens({ siteDir, sealer, importToken: async () => "saved-left-off", log });
  assert.equal(fs.existsSync(target()), false);
  assert.match(logs.info[0] ?? "", /stays off because an operator turned it off/);
});

test("an import that throws keeps only that token for the next boot, still sealed and 0600", async () => {
  await writePending({ supabase: TOKEN, other: "tok-other" });
  const { logs, log } = recorder();
  await applyPendingAgentPluginTokens(
    {
      siteDir,
      sealer,
      importToken: async ({ pluginId: id }) => {
        if (id === "supabase") throw new Error("store unavailable");
        return "saved";
      },
      log,
    },
  );
  const raw = fs.readFileSync(target(), "utf8");
  assert.ok(!raw.includes(TOKEN), "the kept token stays sealed");
  const kept = JSON.parse(raw) as { version: number; tokens: Record<string, unknown> };
  assert.equal(kept.version, 1);
  assert.deepEqual(Object.keys(kept.tokens), ["supabase"]);
  assert.equal(fs.statSync(target()).mode & 0o777, 0o600);
  assert.equal(logs.warn.length, 1);
  assert.match(logs.warn[0] ?? "", /could not connect 'supabase' .*\(will retry next start\)\./);
  assert.equal(logs.warn[0]!.includes("store unavailable"), false);
  assert.ok(!logs.warn.join("").includes(TOKEN));

  // The next boot retries the kept token and then deletes the file.
  const calls: string[] = [];
  await applyPendingAgentPluginTokens({ siteDir, sealer, importToken: async ({ pluginId: id }) => (calls.push(id), "saved"), log: recorder().log });
  assert.deepEqual(calls, ["supabase"]);
  assert.equal(fs.existsSync(target()), false);
});

test("a token that will not open with this site's key is dropped with a warning, never imported", async () => {
  await writePending({ supabase: TOKEN }, new AesGcmSecretSealer({ keyring: new InMemoryKeyring() }));
  const { logs, log } = recorder();
  const calls: string[] = [];
  await applyPendingAgentPluginTokens({ siteDir, sealer, importToken: async ({ pluginId: id }) => (calls.push(id), "saved"), log });
  assert.deepEqual(calls, []);
  assert.equal(fs.existsSync(target()), false, "no later boot could open it either");
  assert.equal(logs.warn.length, 1);
  assert.match(logs.warn[0] ?? "", /for 'supabase' .* does not open with this site's key; it was dropped/);
});

test("a token sealed for one plugin id does not open as another's", async () => {
  const key = await keyring.activeKey();
  const sealed = await sealer.seal({ plaintext: TOKEN, key, aad: aad("supabase") });
  fs.writeFileSync(target(), JSON.stringify({ version: 1, tokens: { other: sealed } }));
  const calls: string[] = [];
  const { logs, log } = recorder();
  await applyPendingAgentPluginTokens({ siteDir, sealer, importToken: async ({ pluginId: id }) => (calls.push(id), "saved"), log });
  assert.deepEqual(calls, []);
  assert.match(logs.warn[0] ?? "", /for 'other' .* dropped/);
});

test("a file that is not valid JSON is removed with a warning", async () => {
  fs.writeFileSync(target(), "{not json");
  const { logs, log } = recorder();
  await applyPendingAgentPluginTokens({ siteDir, sealer, importToken: async () => "saved", log });
  assert.equal(fs.existsSync(target()), false);
  assert.equal(logs.warn.length, 1);
  assert.match(logs.warn[0] ?? "", /is not valid JSON; removing it/);
});

test("a JSON file without a pending token map is removed with a warning", async () => {
  fs.writeFileSync(target(), JSON.stringify({ version: 1, tokens: [] }));
  const { logs, log } = recorder();
  await applyPendingAgentPluginTokens({ siteDir, sealer, importToken: async () => {
    assert.fail("a file with the wrong shape cannot supply pending tokens");
  }, log });
  assert.equal(fs.existsSync(target()), false);
  assert.equal(logs.warn.length, 1);
  assert.match(logs.warn[0] ?? "", /does not contain a pending token map; removing it/);
});

test("a file that cannot be read is kept for the next start, with a warning that says so", async () => {
  // A directory at the file's path makes the real read fail with something other than "not found".
  fs.mkdirSync(target());
  const { logs, log } = recorder();
  await applyPendingAgentPluginTokens({ siteDir, sealer, importToken: async () => "saved", log });
  assert.equal(fs.existsSync(target()), true);
  assert.equal(logs.warn.length, 1);
  assert.match(logs.warn[0] ?? "", /could not read .* \(EISDIR\); it was kept/);
});

test("listPendingAgentPluginTokenIds: the plugin ids in the file, without opening a token; none for a missing or unreadable file", async () => {
  assert.deepEqual([...listPendingAgentPluginTokenIds({ siteDir })], []);
  await writePending({ supabase: TOKEN, other: "tok-other" });
  assert.deepEqual([...listPendingAgentPluginTokenIds({ siteDir })].sort(), ["other", "supabase"]);
  fs.writeFileSync(target(), "{not json");
  assert.deepEqual([...listPendingAgentPluginTokenIds({ siteDir })], []);
});

test("production onboarding writer round-trips multiple tokens through a freshly constructed boot sealer", async (t) => {
  const keys = ["TOVU_RUNTIME_MODE", "TOVU_SITE_KEY"];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  // Production's real env source is isolated; no ~/.tovu key is read or created.
  process.env.TOVU_RUNTIME_MODE = "production";
  process.env.TOVU_SITE_KEY = "8c".repeat(32);
  await sealPendingAgentPluginTokensForNewSite({ siteDir, siteKeyId: "round-trip-site", tokens: { supabase: TOKEN, other: "distinct-other-site-key" } });
  const raw = fs.readFileSync(target(), "utf8");
  assert.ok(!raw.includes(TOKEN) && !raw.includes("distinct-other-site-key"));
  assert.equal(fs.statSync(target()).mode & 0o777, 0o600);
  const bootSealer = siteSecretSealer({ siteDir }, { env: process.env, siteKeyId: "round-trip-site" }).sealer;
  const calls: Array<[string, string]> = [];
  const { logs, log } = recorder();
  await applyPendingAgentPluginTokens({ siteDir, sealer: bootSealer, importToken: async ({ pluginId: id, token }) => { calls.push([id, token]); return "saved"; }, log });
  assert.deepEqual(calls.sort(), [["other", "distinct-other-site-key"], ["supabase", TOKEN]]);
  assert.deepEqual(logs.warn, []);
  assert.equal(fs.existsSync(target()), false);
});

test('L058a mixed batch drops unopened tokens, retains failed imports, and handles both saved outcomes', async () => {
  await writePending({ bad: 'bad', retry: 'retry', saved: 'saved', off: 'off', connected: 'connected' });
  const file = JSON.parse(fs.readFileSync(target(), 'utf8')) as { tokens: Record<string, unknown> };
  file.tokens.bad = {};
  fs.writeFileSync(target(), JSON.stringify(file));
  const calls: string[] = [];
  const { logs, log } = recorder();
  await applyPendingAgentPluginTokens({ siteDir, sealer, importToken: async ({ pluginId: id }) => {
    calls.push(id);
    if (id === 'retry') throw 'retry later';
    if (id === 'off') return 'saved-left-off';
    if (id === 'connected') return 'already-connected';
    return 'saved';
  }, log });
  assert.deepEqual(calls, ['retry', 'saved', 'off', 'connected']);
  assert.deepEqual(Object.keys((JSON.parse(fs.readFileSync(target(), 'utf8')) as { tokens: object }).tokens), ['retry']);
  assert.equal(logs.info.length, 2);
  assert.equal(logs.warn.length, 2);
  assert.match(logs.warn[1]!, /will retry next start/);
  assert.equal(logs.warn[1]!.includes("retry later"), false);
});

test('L058a importer errors never expose tokens and retain the import for retry', async () => {
  const token = ['fixture', 'credential', 'value'].join('-');
  await writePending({ plugin: token });
  const { logs, log } = recorder();
  await applyPendingAgentPluginTokens({ siteDir, sealer, importToken: async () => { throw new Error(token); }, log });
  assert.equal(JSON.stringify(logs).includes(token), false);
  assert.match(logs.warn[0]!, /will retry next start/);
  assert.deepEqual(Object.keys((JSON.parse(fs.readFileSync(target(), 'utf8')) as { tokens: object }).tokens), ['plugin']);
});

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { COMMAND_SURFACE_GUIDANCE } from "@jini-ai/mcp";
import { PERMANENT_DELETE_GUIDANCE } from "#src/contracts/headless/index";
import { bundledAgentPluginsDir } from "#src/platform/site-dir/product-root";
import { askChoiceAgentToolCatalog } from "#src/assistant/ask-choice-tool";
import { externalMcpReauthAgentToolCatalog } from "#src/assistant/external-mcp-reauth-tool";
import { CREDENTIAL_PASTE_MODEL_NOTE } from "#src/assistant/credential-guidance";
import { customCredentialsAgentToolCatalog } from "#src/features/custom-credentials/agent-tools";
import { credentialSaveCatalog } from "#src/features/custom-credentials/credential-save-tool";
import { FS_ROOT_DESCRIPTORS } from "#src/features/fs-files/layout";
import { SYSTEM_PREAMBLE } from "#src/server/runtime/composition/modules/assistant-byok-preflight";
import { TOOLS_FIRST_RULE } from "@tovu/contracts/assistant-native-fallbacks";
import { BASH_GUIDANCE_BLOCK, BASH_PROHIBITION_BLOCK, buildBaseSystemOverlay } from "../assistant-system-overlay.js";

/**
 * @file Where every rule of the old 16 KB overlay went (overlay-playbook plan, step 5). SAFETY rules
 * stay in every prompt, routing rules live in the how-tovu-works playbook or on the tool that owns
 * them, and deleted rules appear nowhere. Rows are keyed by the plan's inventory ids.
 */

const playbook = readFileSync(path.join(bundledAgentPluginsDir({}, { env: {} }), "how-tovu-works", "skills", "how-tovu-works", "SKILL.md"), "utf8");
const locked = buildBaseSystemOverlay({ bashProhibitionEnabled: false });
const prohibited = buildBaseSystemOverlay({ bashProhibitionEnabled: true });
const native = buildBaseSystemOverlay({ bashProhibitionEnabled: false }, { nativeToolAccess: true, messageRelayEnabled: true });
const variants = { locked, prohibited, native };
const toolText = (catalog: readonly { name: string; description: string; inputSchema?: unknown }[], id: string) => {
  const tool = catalog.find(entry => entry.name === id);
  assert.ok(tool, `${id} exists`);
  return `${tool.description}\n${JSON.stringify(tool.inputSchema ?? {})}`;
};

const SAFETY: ReadonlyArray<readonly [id: string, rule: RegExp | string]> = [
  ["C1", /live administrator's request through Tovu's own admin chat assistant/],
  ["A4", /Respect the caller's permissions and the unavailable facts tools report/],
  ["C8", /error text, failing output and confirmations for destructive actions keep their full content/],
  ["C9", /audited tool catalog/],
  ["C10", COMMAND_SURFACE_GUIDANCE],
  // Why: Jini's COMMAND_SURFACE_GUIDANCE (C10) owns "Never invent a tool" since 0.7.12; C11 rides on it.
  ["C11", /Never invent a tool\./],
  ["C12", /Search the catalog before reaching for Bash, curl, direct file read\/edit\/write, or direct SQLite/],
  ["C13", /Never authenticate as an administrator yourself/],
  ["C6", /Publish only what the owner named; publish everything pending only when they ask for everything/],
  ["C7", /Overwrite live conflicts only on an explicit request/],
  ["D4a", /Never search \/, ~ or \$HOME/],
  ["D4b", /file searches stay inside this site's folder/],
  ["D7", /Never use Bash, shell commands or scripts to inspect attachments or saved tool results/],
  ["D9", /never use shell sleep between polls/],
  ["E3", PERMANENT_DELETE_GUIDANCE],
  ["E4a", /Never ask the human to type or paste a key, token, password or connection string/],
  ["E4c", /actually failed authentication/],
  ["E4e", /retry the original request exactly once/],
  ["E4f", /Never infer a new paste from \[token removed\]/],
];

test("every SAFETY rule stays in every daemon overlay variant", () => {
  for (const [name, overlay] of Object.entries(variants)) for (const [id, rule] of SAFETY) {
    if (typeof rule === "string") assert.ok(overlay.includes(rule), `${id} in ${name}`);
    else assert.match(overlay, rule, `${id} in ${name}`);
  }
});

test("each Bash slot keeps its own block, and the prohibition block is byte-identical", () => {
  assert.equal(createHash("sha256").update(BASH_PROHIBITION_BLOCK).digest("hex"), "97674984686c57e553194f6e1a1ac4c64a892e61901ff9b04de97424258d82f8");
  assert.ok(prohibited.includes(BASH_PROHIBITION_BLOCK));
  assert.ok(locked.includes(BASH_GUIDANCE_BLOCK));
  assert.ok(native.includes(TOOLS_FIRST_RULE));
  for (const tool of ["media_import_local_file", "media_import_from_url"]) assert.ok(TOOLS_FIRST_RULE.includes(tool), `A8 ${tool}`);
  assert.match(locked, /describe the missing tool/, "E5");
  assert.match(native, /Report a Tool gap for Bash\/direct file edits only/, "E5n");
  assert.match(native, /check_messages/, "D1 stays until Jini ships it on the tool");
});

const reauth = externalMcpReauthAgentToolCatalog[0]!;
const credentialSave = toolText(credentialSaveCatalog, "credential_save");
const ROUTES: ReadonlyArray<readonly [id: string, destination: string, rule: RegExp]> = [
  ["A1", playbook, /site_guide\(\{"operation":"overview"\}\)/],
  ["A5", playbook, /bring up.*`page\.navigate`/],
  ["A6", playbook, /after and expanded state/],
  ["A7", playbook, /never call cards "boxes"/],
  ["A9", FS_ROOT_DESCRIPTORS.find(root => root.id === "custom")!.description, /chat composer's folder button/],
  ["A11", playbook, /report the widths used/],
  ["A12", playbook, /Promote the chat attachment to Media/],
  ["A14", playbook, /how to undo it/],
  ["C3", playbook, /Link `publicUrl` first/],
  ["C6", playbook, /`publish_content_status` for readiness/],
  ["C6b", playbook, /then `publish_content_publish` with only `items:\["page:<id>"\]`/],
  ["C14", playbook, /`items: \[\.\.\.\]`/],
  ["D3", playbook, /chrome-devtools: call list_pages or new_page first/],
  ["D6", playbook, /`chat_list_pending_attachments`/],
  ["E4d", playbook, /`credential_save` in the same turn/],
  ["E4b-token", credentialSave, /agent-plugin-token for an installed plugin personal access token fallback after agent_plugin_connect could not start/],
  ["E4b-token-target", credentialSave, /\{kind:"agent-plugin-token",target:"<plugin id>"\}/],
  ["E4b-target", credentialSave, /Set target to the provider id/],
  ["E4b-api", credentialSave, /API creation takes no target/],
  ["E4f", CREDENTIAL_PASTE_MODEL_NOTE, /rotate it/],
  ["E4g", credentialSave, /exactly one credential card is already pending, use it/],
  ["F1", playbook, /`assistant_render_ui`/],
  ["F2b", toolText(askChoiceAgentToolCatalog, "assistant_ask_choice"), /Do not describe the options in prose/],
  ["F3", toolText(customCredentialsAgentToolCatalog, "custom_credential_make_request"), /never infer Basic/],
  ["F4", `${reauth.description}\n${JSON.stringify(reauth.inputSchema)}`, /between 'mcp__' and the following '__'/],
];

test("every moved routing rule is present at its new destination", () => {
  for (const [id, destination, rule] of ROUTES) assert.match(destination, rule, id);
});

const DELETED: ReadonlyArray<readonly [id: string, rule: RegExp]> = [
  ["F2a", /especially before any action that writes/],
  ["A2", /delegated executor in your tool list/],
  ["A3", /Load Tovu plugin guidance with load_agent_plugin/],
  ["A10", /Save requested site work using the site/],
  ["B1", /An empty HTML read can be a rich-text page/],
  ["B3", /Load latest discards unsaved edits/],
  ["B5", /jiniConsent/],
  ["D5", /Prefer the tools over searching files/],
  ["F3", /authDiagnostic/],
  ["F4", /external_mcp_reauth_prompt/],
  ["C11-dup", /Only call tools that exist in your tool list/],
];

test("every deleted or moved-out rule is absent from every prompt", () => {
  for (const [name, overlay] of Object.entries({ ...variants, byok: SYSTEM_PREAMBLE })) for (const [id, rule] of DELETED) {
    assert.doesNotMatch(overlay, rule, `${id} in ${name}`);
  }
});

test("the never-invent-a-tool rule appears exactly once in every prompt (Jini owns it)", () => {
  for (const [name, overlay] of Object.entries({ ...variants, byok: SYSTEM_PREAMBLE })) {
    assert.equal(overlay.split("Never invent a tool").length - 1, 1, `C11 once in ${name}`);
  }
});

test("the overlay fits its budget: locked at most 5,000 characters, native at most 6,200", () => {
  assert.ok(locked.length <= 5_000, `locked is ${locked.length}`);
  assert.ok(prohibited.length <= 5_000 + BASH_PROHIBITION_BLOCK.length - BASH_GUIDANCE_BLOCK.length, `prohibited is ${prohibited.length}`);
  assert.ok(native.length <= 6_200, `native is ${native.length}`);
});

test("the playbook keeps the two-readings ask rule without a delete-confirm clause, inside 6,144 bytes", () => {
  assert.match(playbook, /Ask only when two readings lead to different lasting effects/);
  // Permanent-delete confirmation is a SAFETY rule that already sits in every overlay (E3).
  assert.doesNotMatch(playbook, /only permanent deletes confirm/);
  assert.ok(Buffer.byteLength(playbook) <= 6_144, `the playbook is ${Buffer.byteLength(playbook)} bytes`);
});


test("both chat runtimes require a write receipt before reporting a plugin note saved", () => {
  for (const prompt of [locked, native, SYSTEM_PREAMBLE]) {
    assert.match(prompt, /call agent_plugin_write_note/);
    assert.match(prompt, /saved only when the write returns saved:true/);
    assert.match(prompt, /Loading plugin guidance never saves a note/);
  }
});

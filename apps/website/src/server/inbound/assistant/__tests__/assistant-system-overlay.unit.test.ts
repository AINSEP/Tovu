import { COMMAND_SURFACE_GUIDANCE } from "@jini-ai/mcp";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { bundledAgentPluginsDir } from "#src/platform/site-dir/product-root";
import { postAgentToolCatalog } from '#src/features/post/post-catalog-host';
import { pagesAgentToolCatalog } from "#src/features/pages/tool-host";
import { askChoiceAgentToolCatalog } from "#src/assistant/ask-choice-tool";
import { SYSTEM_PREAMBLE } from '#src/server/runtime/composition/modules/assistant-byok-preflight';
import { assistantCliPermissions, TOOLS_FIRST_RULE, ASSISTANT_DISALLOWED_TOOLS, resolveAssistantDisallowedTools } from "@tovu/contracts/assistant-native-fallbacks";

import {
  ASSISTANT_SETTING_SOURCES,
  BASH_GUIDANCE_BLOCK,
  BASH_PROHIBITION_BLOCK,
  buildBaseSystemOverlay,
  buildBashProhibitionBlock,
  resolveAssistantRunSettings,
  resolveBashProhibitionEnabled,
  buildAssistantSubagentsOverlay,
} from "../assistant-system-overlay.js";

/** Routing rules moved out of the overlay into the how-tovu-works playbook (overlay-playbook plan). */
const playbook = readFileSync(path.join(bundledAgentPluginsDir({}, { env: {} }), "how-tovu-works", "skills", "how-tovu-works", "SKILL.md"), "utf8");

test("relay guidance is included verbatim only when enabled for the run", () => {
  const sentence = "When `check_messages` is available, call it between steps, after long operations, and before your final answer; process user messages bearing the exact nonce supplied in the MCP server instructions in sequence, deduplicate by message ID, and continue tools and background work unless the user explicitly requests cancellation.";
  assert.ok(buildBaseSystemOverlay({ bashProhibitionEnabled: false }, { messageRelayEnabled: true }).includes(sentence));
  assert.equal(buildBaseSystemOverlay({ bashProhibitionEnabled: false }).includes(sentence), false);
  assert.equal(buildBaseSystemOverlay({ bashProhibitionEnabled: true }, { messageRelayEnabled: false }).includes(sentence), false);
});

test("resolveBashProhibitionEnabled defaults to false with no env var set", () => {
  assert.equal(resolveBashProhibitionEnabled({}), false);
});

test("resolveBashProhibitionEnabled is false for anything other than the exact sentinel '1'", () => {
  assert.equal(resolveBashProhibitionEnabled({ TOVU_AGENT_FORBID_BASH: "true" }), false);
  assert.equal(resolveBashProhibitionEnabled({ TOVU_AGENT_FORBID_BASH: "0" }), false);
  assert.equal(resolveBashProhibitionEnabled({ TOVU_AGENT_FORBID_BASH: "" }), false);
});

test("resolveBashProhibitionEnabled reads the '1' sentinel exactly", () => {
  assert.equal(resolveBashProhibitionEnabled({ TOVU_AGENT_FORBID_BASH: "1" }), true);
});

test("buildBashProhibitionBlock({ enabled: false }) is BASH_GUIDANCE_BLOCK verbatim, unmodified", () => {
  assert.equal(buildBashProhibitionBlock({ enabled: false }), BASH_GUIDANCE_BLOCK);
});

test("buildBashProhibitionBlock({ enabled: true }) is BASH_PROHIBITION_BLOCK verbatim, unmodified", () => {
  assert.equal(buildBashProhibitionBlock({ enabled: true }), BASH_PROHIBITION_BLOCK);
});

// Regression: a same-day change dropped the original HEAD steering text entirely when the
// prohibition flag was off, leaving a downloaded Tovu with LESS Bash guidance than it had
// yesterday. The owner approved restoring it verbatim as the flag-off default — this is the core
// defect this file exists to fix.
test("default (flag off): the base overlay carries the original steering text, not the prohibition", () => {
  const overlay = buildBaseSystemOverlay({ bashProhibitionEnabled: false });
  assert.equal(overlay.includes(BASH_GUIDANCE_BLOCK), true);
  assert.equal(overlay.includes("ABSOLUTE PROHIBITION"), false);
  assert.equal(overlay.includes("THE BASH TOOL IS FORBIDDEN"), false);
});

test("flag on: the base overlay contains the prohibition block verbatim, not the steering text", () => {
  const overlay = buildBaseSystemOverlay({ bashProhibitionEnabled: true });
  assert.equal(overlay.includes("ABSOLUTE PROHIBITION"), true);
  assert.equal(overlay.includes(BASH_PROHIBITION_BLOCK), true);
  assert.equal(overlay.includes(BASH_GUIDANCE_BLOCK), false);
});

test("the rest of the base overlay is identical whether the flag is on or off", () => {
  // Splitting each overlay on its own variant of the Bash slot isolates exactly the one piece
  // allowed to differ; every other character — tool-catalog protocol, ask-choice guidance,
  // credential-auth-diagnostic instructions, etc — must be byte-for-byte the same either way.
  const overlayOff = buildBaseSystemOverlay({ bashProhibitionEnabled: false });
  const overlayOn = buildBaseSystemOverlay({ bashProhibitionEnabled: true });
  assert.equal(
    overlayOn.replace(BASH_PROHIBITION_BLOCK, ""),
    overlayOff.replace(BASH_GUIDANCE_BLOCK, ""),
  );
});

test("search-first applies when no visible tool fits or before a native fallback", () => {
  for (const prohibited of [false, true]) for (const nativeToolAccess of [false, true]) {
    const overlay = buildBaseSystemOverlay({ bashProhibitionEnabled: prohibited }, { nativeToolAccess });
    assert.match(overlay, /Search the catalog before reaching for Bash/);
    assert.equal(overlay.split(COMMAND_SURFACE_GUIDANCE).length, 2);
    assert.equal(overlay.includes("describe the missing tool and the inputs it would take"), !nativeToolAccess);
    assert.equal(overlay.includes("assistant_ask_choice"), true);
  }
});

// Bug (open-bugs 2026-12-10, "Assistant overlay tells the AI to ask before writes"): the overlay
// told the model to ask "especially before any action that writes…", contradicting
// assistant_ask_choice's own "Do not use it to reconfirm ordinary writes" and the owner rule that
// only permanent deletes confirm.
test("no overlay variant tells the model to confirm ordinary writes before acting", () => {
  for (const prohibited of [false, true]) for (const nativeToolAccess of [false, true]) {
    const overlay = buildBaseSystemOverlay({ bashProhibitionEnabled: prohibited }, { nativeToolAccess, messageRelayEnabled: true });
    assert.doesNotMatch(overlay, /especially before any action that writes/);
    assert.doesNotMatch(overlay, /confirm(ation)? before (any )?(write|writing|overwrit|chang)/i);
  }
  assert.doesNotMatch(SYSTEM_PREAMBLE, /especially before any action that writes/);
  const askChoice = askChoiceAgentToolCatalog.find(tool => tool.name === "assistant_ask_choice")!;
  assert.match(askChoice.description, /Do not use it to reconfirm ordinary writes/);
});

test("publish this page resolves the current entry and sends only its exact page key", () => {
  const row = playbook.split("\n").find(line => line.startsWith("| Publish this page |"));
  assert.ok(row, "the playbook routes publish-this-page");
  // Readiness is checked first, then the key is selected, then it is the only thing sent.
  const order = ["publish_content_status", "content_post_search", "content_read.content_post", "publish_content_publish", 'items:["page:<id>"]'].map(part => row.indexOf(part));
  assert.ok(order.every(index => index >= 0), `every step is named (${order.join(",")})`);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "readiness precedes key selection precedes the publish call");
  assert.match(row, /the page's actual entry ID/);
  assert.match(row, /then `publish_content_publish` with only `items:\["page:<id>"\]`/);
  assert.match(row, /the chosen saved `peerId`/);
  assert.match(row, /Report only verified live URLs/);
  // The whole-site and overwrite guards cannot be taken back, so they stay in every overlay.
  for (const nativeToolAccess of [false, true]) {
    const overlay = buildBaseSystemOverlay({ bashProhibitionEnabled: false }, { nativeToolAccess });
    assert.match(overlay, /Publish only what the owner named; publish everything pending only when they ask for everything/);
    assert.match(overlay, /Overwrite live conflicts only on an explicit request/);
  }
});

test("native file fallbacks and Tool gap reports require a search and retry with named queries", () => {
  assert.match(TOOLS_FIRST_RULE, /Before any shell command or direct file read\/edit\/write of site files \(themes, content, config\), call search_tools describing the job/);
  assert.match(TOOLS_FIRST_RULE, /retry with different phrasing or a higher limit/);
  assert.match(TOOLS_FIRST_RULE, /Only if those searches find no suitable Tovu tool may you use native fallbacks/);
  assert.match(TOOLS_FIRST_RULE, /Only after those searches, report the fallback/);
  assert.ok(TOOLS_FIRST_RULE.includes("`Tool gap: <what you needed> — no Tovu tool for it.`"));
  assert.match(TOOLS_FIRST_RULE, /Include the queries you searched in <what you needed>/);
  assert.ok(buildBaseSystemOverlay({ bashProhibitionEnabled: false }, { nativeToolAccess: true }).includes(TOOLS_FIRST_RULE));
});

test("native fallback guidance maps shell intents to existing tools and states the PDF limit", () => {
  const overlay = buildBaseSystemOverlay({ bashProhibitionEnabled: false }, { nativeToolAccess: true });
  assert.match(overlay, /theme list\/read\/search → theme_list_files \/ theme_read_file \(find, startLine, lineCount\)/);
  assert.match(overlay, /site\/handoff\/plugin text → fs_list_files \/ fs_read_file/);
  assert.match(overlay, /page HTML\/localhost routes → fetch_published_page \(site path, never curl\)/);
  assert.match(overlay, /picked-folder copies → files_copy/);
  assert.match(overlay, /images → media_view_image/);
  assert.match(overlay, /media_import_local_file \/ media_import_from_url/);
  assert.match(overlay, /documents → library_list \/ library_read \(text only; PDFs are download-only, so PDF inspection is a Tool gap\)/);
});

test("native fallback guidance stops after one denial and confines genuine shell gaps for every CLI", () => {
  const overlay = buildBaseSystemOverlay({ bashProhibitionEnabled: false }, { nativeToolAccess: true });
  assert.match(overlay, /After ONE "Operation not permitted" or permission refusal, do not retry the same kind of command/);
  assert.match(overlay, /even with another shell, flags or path spelling/);
  assert.match(overlay, /Switch to the mapped tool; otherwise stop and tell the owner in one line: `Tool gap:/);
  assert.match(overlay, /Native fallback gaps are recorded automatically; tool_gaps_list reads that audit/);
  assert.match(overlay, /Shell is only for genuine tool gaps: literal paths inside granted roots, no paths computed at run time/);
  assert.match(overlay, /no CLI spill-file reads/);
  assert.match(overlay, /Applies to every agent CLI/);
});

test("the playbook prefers Tovu visual tools and requires fresh Chrome DevTools page ids", () => {
  assert.match(playbook, /`web_screenshot_page` \(own pages: `sitePath`\)/);
  assert.match(playbook, /chrome-devtools: call list_pages or new_page first; use only a pageId from this run; on "No page found", list again/);
});

test("every overlay forbids system-wide searches; the playbook names where file searches may run", () => {
  for (const prohibited of [false, true]) for (const nativeToolAccess of [false, true]) {
    assert.match(buildBaseSystemOverlay({ bashProhibitionEnabled: prohibited }, { nativeToolAccess }), /Never search \/, ~ or \$HOME/);
  }
  for (const folder of ["themes/", "plugins/", "agent-plugins/", "skills/"]) assert.ok(playbook.includes(folder), `names ${folder}`);
  assert.match(playbook, /skip uploads\/, out\/, node_modules/);
});

// FABRICATED-STAT FIX (2026-09-08): the overlay used to assert "the right tool is in the default
// top 10 98% of the time and in the top 20 100% of the time". Verified fabricated: the eval it
// claimed as its source (`tool-search-heldout-v2.eval.ts`) declares `CUTOFFS = [1, 3, 5, 10] as
// const` — no top-20 cutoff exists in that file. `git log -S` on the exact phrase traces it to
// `d6ac6975` (2026-08-08), which added it as brand-new text (to this file's pre-extraction home,
// `agent-daemon-server.ts`) with no cited measurement — not carried through from a real eval run.
// Full trail: `ADS-memory/reports/2026-09-08-byok-fabricated-stat.md`.
//
// The fix does NOT replace the false number with a true-today one — see that report for why: a
// retrieval percentage is a property of the current catalog, the catalog is actively changing in
// this same repo, and nothing in this file re-measures the number it would assert. The second
// assertion below guards that reasoning directly, failing the moment anyone adds ANY percentage
// back to this text, not just the specific old one. It also removes a standing internal
// contradiction: a "100% of the time" guarantee sat a few sentences before this same overlay's own
// "if it still does not exist, SAY SO" guidance — both cannot be true at once.
// Deliberately NOT a full-string pin (superseded an earlier version of this test that was one):
// pinning the entire sentence recreates the same trap in the test layer that this fix removes
// from the prompt text — a maintainer reworking the retry guidance would have to fight a
// brittle test unrelated to the property that actually matters. These assert the specific,
// load-bearing phrases the behavior depends on instead.
test("neither overlay names a coverage percentage — a hardcoded retrieval number here is the exact shape of the defect this fixes, regardless of whether the number happens to be true today", () => {
  for (const overlay of [buildBaseSystemOverlay({ bashProhibitionEnabled: false }), buildBaseSystemOverlay({ bashProhibitionEnabled: true })]) {
    assert.doesNotMatch(overlay, /\d+%/);
  }
});

// Finding 2 (SEC-assistant-env-isolation-2026-09-07): ASSISTANT_DISALLOWED_TOOLS is the actual,
// enforced gate (agent-daemon-server.ts forwards it to AgentExecutorRunInput.disallowedTools) —
// these pin its exact contents against silent drift, since a caller reads this array by reference.
test("ASSISTANT_DISALLOWED_TOOLS names exactly the host-CLI-builtin tools the security report flagged as dangerous and unused", () => {
  assert.deepEqual(
    ASSISTANT_DISALLOWED_TOOLS.filter((rule) => !rule.includes("(")).sort(),
    [
      "Agent",
      "Bash",
      "BashOutput",
      "CronCreate",
      "CronDelete",
      "CronList",
      "Edit",
      "EnterWorktree",
      "ExitWorktree",
      "KillShell",
      "MultiEdit",
      "NotebookEdit",
      "RemoteTrigger",
      "Task",
      "Workflow",
      "Write",
    ].sort(),
  );
});

test("one full-access grant controls native tools on every CLI while preserving Read path denies", () => {
  for (const agentId of ["claude", "codex"]) for (const nativeToolAccess of [false, true]) {
    const tools = resolveAssistantDisallowedTools({ agentId, subagentsEnabled: nativeToolAccess, nativeToolAccess });
    for (const tool of ["Bash", "Edit", "Write", "Agent", "Task", "Workflow"]) assert.equal(tools.includes(tool), !nativeToolAccess);
    for (const tool of ASSISTANT_DISALLOWED_TOOLS.filter(tool => tool.startsWith("Read("))) assert.ok(tools.includes(tool));
  }
});

test("delegation guidance follows the subagent capability without claiming full CLI access", () => {
  const overlay = buildAssistantSubagentsOverlay({ capabilities: assistantCliPermissions({ enabled: true, capabilities: { userMcp: true } }).capabilities });
  for (const phrase of ["Native agents/subagents/Task are available", "not Tovu catalog tools"]) assert.ok(overlay.includes(phrase), phrase);
  assert.doesNotMatch(overlay, /Full CLI access is ON|haiku|sonnet|Avoid fork|Disabled native capabilities/);
});

test("enabled subagents require budget handoffs and immediate successors with a no-progress limit", () => {
  for (const enabled of [false, true]) {
    const capabilities = assistantCliPermissions({ enabled, capabilities: { subagents: true, shell: false } }).capabilities;
    const overlay = buildAssistantSubagentsOverlay({ capabilities });
    assert.match(overlay, /Every subagent brief must require writing a handoff \(done \/ remaining \/ files\) before stopping/);
    assert.match(overlay, /before the 250k context warning or any lower cap/);
    assert.match(overlay, /stops at its context budget or any cap with work remaining, IMMEDIATELY start a fresh subagent from its notes and handoff/);
    assert.match(overlay, /Do not ask the owner or end the turn while delegated work is unfinished/);
    assert.match(overlay, /If the same task stops twice without progress, report to the owner instead of restarting/);
  }
});

test("disabled subagents omit budget, handoff and successor instructions", () => {
  for (const enabled of [false, true]) {
    const capabilities = assistantCliPermissions({ enabled, capabilities: { subagents: false } }).capabilities;
    const overlay = buildAssistantSubagentsOverlay({ capabilities });
    assert.match(overlay, /Native agents\/subagents\/Task are unavailable/);
    assert.doesNotMatch(overlay, /Every subagent brief|250k|handoff|IMMEDIATELY start|delegated work is unfinished|stops twice without progress/);
  }
});

test("shell OFF with subagents ON names the disabled capabilities without denying delegation", () => {
  const capabilities = assistantCliPermissions({ enabled: true, capabilities: { shell: false, userMcp: false, workflows: false } }).capabilities;
  const overlay = buildAssistantSubagentsOverlay({ capabilities });
  assert.match(overlay, /Native agents\/subagents\/Task are available/);
  assert.match(overlay, /Disabled native capabilities for this chat: Bash\/shell, Your MCP servers, Workflows\./);
  assert.doesNotMatch(overlay, /Full CLI access is ON/);
});

test("disabled subagents do not claim independently enabled workflows are unavailable", () => {
  const capabilities = assistantCliPermissions({ enabled: true, capabilities: { subagents: false, userMcp: true } }).capabilities;
  const overlay = buildAssistantSubagentsOverlay({ capabilities });
  assert.match(overlay, /Native agents\/subagents\/Task are unavailable/);
  assert.match(overlay, /Disabled native capabilities for this chat: Subagents\/Task\./);
  assert.doesNotMatch(overlay, /workflows are unavailable/i);
});

// FAQ claim (public docs): "In Local CLI mode, Claude Code can read files and search the web, but
// can't run commands or edit files." MultiEdit and NotebookEdit both write files to disk exactly
// like Edit/Write (NotebookEdit edits .ipynb cell contents in place); BashOutput and KillShell are
// the read/kill halves of a Bash-started background process and belong in the same
// shell/background-process category this list already partly covers via Cron*/EnterWorktree/
// ExitWorktree/RemoteTrigger/Workflow. None of the four were on the list, so the FAQ's "can't edit
// files" claim was false for any Claude Code build that ships them as host-CLI builtins.
test("ASSISTANT_DISALLOWED_TOOLS also blocks the other host-CLI write and background-shell builtins: MultiEdit, NotebookEdit, BashOutput, KillShell", () => {
  for (const tool of ["MultiEdit", "NotebookEdit", "BashOutput", "KillShell"]) {
    assert.equal(ASSISTANT_DISALLOWED_TOOLS.includes(tool), true, `${tool} must be on ASSISTANT_DISALLOWED_TOOLS`);
  }
});

// Owner rule: the agent must never read the site key. The CLI runs under bypassPermissions with a
// production cwd that contains sites/.tovu, so its built-in Read/Grep/Glob would otherwise walk
// straight past the fs-files denylist. Grep and Glob honour Read() deny rules; `//` is an absolute
// pattern, so `//**/.tovu/**` covers the folder at any depth, cwd or home alike.
test("ASSISTANT_DISALLOWED_TOOLS denies Read on the .tovu folder at any depth, in home, on legacy key filenames, and on /proc", () => {
  assert.deepEqual(
    ASSISTANT_DISALLOWED_TOOLS.filter((rule) => rule.includes("(")).sort(),
    [
      "Read(//**/.tovu/**)",
      "Read(~/.tovu/**)",
      "Read(//**/*-key*.hex)",
      "Read(//proc/**)",
    ].sort(),
  );
});

test("ASSISTANT_DISALLOWED_TOOLS does not name a tool the assistant has real observed use of (Read, ToolSearch, or Tovu's own catalog names)", () => {
  for (const usedTool of ["Read", "ToolSearch", "search_tools", "describe_tool", "execute_delegated_tool"]) {
    assert.equal(ASSISTANT_DISALLOWED_TOOLS.includes(usedTool), false, `${usedTool} has real observed use in chat.db and must not be restricted`);
  }
});

// Owner call 2026-09-28: assistant runs load none of the CLI's own settings layers, so the operator's
// personal ~/.claude hooks, plugins and defaults (and the repo's own .claude hooks) never reach them.
test("ASSISTANT_SETTING_SOURCES is empty: an assistant run loads no user, project or local CLI settings", () => {
  assert.deepEqual([...ASSISTANT_SETTING_SOURCES], []);
});

// With every settings layer off, the owner's search guard (~/.claude/hooks/no-system-search) is
// handed back through `--settings` with its exact user-settings entry, alongside auto-memory off.
test("resolveAssistantRunSettings: auto-memory is disabled alongside the no-system-search hook, same matcher and timeout", () => {
  const hook = "/home/op/.claude/hooks/no-system-search";
  const settings = resolveAssistantRunSettings({ homeDir: "/home/op", fileExists: (p) => p === hook });
  assert.deepEqual(JSON.parse(settings), {
    autoMemoryEnabled: false,
    hooks: { PreToolUse: [{ matcher: "Bash|Glob|Grep", hooks: [{ type: "command", command: hook, timeout: 5 }] }] },
  });
});

test("resolveAssistantRunSettings: absent hook still disables auto-memory without adding hooks", () => {
  assert.equal(resolveAssistantRunSettings({ homeDir: "/home/op", fileExists: () => false }), '{"autoMemoryEnabled":false}');
});

test("published content guidance prioritizes the live URL and requires explicit overwrite", () => {
  assert.match(playbook, /Link `publicUrl` first, `adminUrl` second/);
  assert.match(buildBaseSystemOverlay({ bashProhibitionEnabled: false }), /Overwrite live conflicts only on an explicit request/);
});

// The overlap and open-editor rules live on the page and post writers (next test), not in the prompts.
test("W3–4 neither prompt promises an unconditional editor refresh", () => {
  for (const overlay of [SYSTEM_PREAMBLE, buildBaseSystemOverlay({ bashProhibitionEnabled: false }), buildBaseSystemOverlay({ bashProhibitionEnabled: false }, { nativeToolAccess: true })]) {
    assert.doesNotMatch(overlay, /automatically picks up successful assistant edits/, "refresh is never promised unconditionally");
  }
});

test("W3–4 page readers and writers preserve format and stop on overlapping edits", () => {
  const reader = pagesAgentToolCatalog.find(tool => tool.name === 'pages_read_html');
  assert.ok(reader, "the HTML reader remains advertised");
  // Jini 0.7.4x states this on the sectioned description's Returns line.
  assert.match(reader.description, /\nReturns: [^\n]*An empty HTML result may mean this is a rich-text page\. Check the page’s format before writing\.\n/, "empty HTML does not authorize format conversion");
  const writers = [...postAgentToolCatalog, ...pagesAgentToolCatalog].filter(tool =>
    ['content_post_update', 'pages_write_html', 'pages_write_region', 'pages_move_region'].includes(tool.name));
  assert.equal(writers.length, 4, "all four content writers carry the conflict protocol");
  for (const tool of writers) {
    assert.match(tool.description, /retry only if the affected content is unchanged/, `${tool.name} preserves concurrent edits`);
    assert.match(tool.description, /Load latest discards unsaved edits/, `${tool.name} explains the editor choice`);
    assert.doesNotMatch(tool.description, /reapply your change/, `${tool.name} never directs a blind retry`);
  }
});

test("default prompt describes the enforced host tool grant", () => {
  assert.equal(ASSISTANT_DISALLOWED_TOOLS.includes("Bash"), true);
  const overlay = buildBaseSystemOverlay({ bashProhibitionEnabled: false });
  assert.equal(overlay.includes("Bash is unavailable because it is disabled for this assistant."), true);
  assert.equal(overlay.includes("Bash and file access remain available"), false);
  assert.equal(overlay.includes("Read remains available for reading Tovu's own source"), true);
});

test("the playbook tells the model to batch the same operation on several items into one items call", () => {
  assert.match(playbook, /Same operation on several items: one call with `items: \[\.\.\.\]`/);
});

test("BASH_GUIDANCE_BLOCK: the live grant disallows Bash, so the default block is the 'unavailable' text", () => {
  assert.ok(ASSISTANT_DISALLOWED_TOOLS.includes("Bash"));
  assert.equal(BASH_GUIDANCE_BLOCK,
    "Bash is unavailable because it is disabled for this assistant. " +
    "Read remains available for reading Tovu's own source to answer a code-level question, and for supplied attachment or CLI saved-result paths. " +
    "Never read config files to infer state a registered tool would report directly; use search_tools instead. ");
  assert.ok(BASH_GUIDANCE_BLOCK.startsWith("Bash is unavailable because it is disabled for this assistant. "));
});

test("built-in CLI and provider prompts name the four approval categories", () => {
  const cli = buildBaseSystemOverlay({ bashProhibitionEnabled: false });
  for (const prompt of [cli, SYSTEM_PREAMBLE]) {
    assert.match(prompt, /Cards are for spending money, posting outside this site, sending, and deleting\. Publishing here needs no card\./, "approval categories");
    assert.match(prompt, /Reuse existing content/, "content reuse guidance");
  }
});

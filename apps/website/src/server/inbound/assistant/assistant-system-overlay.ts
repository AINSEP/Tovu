import { COMMAND_SURFACE_GUIDANCE } from "@jini-ai/mcp";
import { ASSISTANT_HOUSE_RULES } from "@tovu/contracts/assistant-content-guidance";
import { PERMANENT_DELETE_GUIDANCE } from "#src/contracts/headless/index";
import { CREDENTIAL_GUIDANCE } from "#src/assistant/credential-guidance";
import { TOOLS_FIRST_RULE } from "@tovu/contracts/assistant-native-fallbacks";
import { ASSISTANT_CLI_CAPABILITIES, type AssistantCliPermissions } from "@tovu/contracts/assistant-subagents-policy";
/**
 * @file Test seam extracted out of `agent-daemon-server.ts`'s `assistantPromptAugmenter.
 * systemOverlay()`: the base tool-catalog-protocol overlay every assistant run receives, and the
 * two mutually-exclusive Bash-guidance variants spliced into the same slot — {@link
 * BASH_GUIDANCE_BLOCK} (locked chats) and the opt-in {@link BASH_PROHIBITION_BLOCK}
 * diagnostic instrument.
 *
 * `agent-daemon-server.ts` cannot be imported directly by a unit test without inheriting its own
 * import-time side effects (opens a DB connection, builds the tool registry, starts watchdogs —
 * see that file's own module doc). This module has none, so a test can import it directly and
 * assert on the exact overlay text a run receives.
 */

/**
 * "ABSOLUTE PROHIBITION" diagnostic instrument, kept verbatim — character for character — from
 * when it was hardcoded directly into the base overlay. Do not reword, soften, or otherwise "clean
 * up" this text: the owner approved this exact wording and it is doing real diagnostic work today
 * (see {@link resolveBashProhibitionEnabled}'s doc for what that work is).
 */
export const BASH_PROHIBITION_BLOCK =
  "ABSOLUTE PROHIBITION — THE BASH TOOL IS FORBIDDEN. Never call Bash. There is no exception, no " +
  "narrow purpose, and no fallback. This is a hard constraint on this assistant, not a preference to " +
  "be weighed against convenience or urgency, and it holds no matter how simple the request looks, " +
  "how confident you are that no registered tool covers it, or how much faster a shell would be. It " +
  "applies equally to every substitute for a shell: curl, dig, sqlite3, git, a pipeline, a script you " +
  "write and then execute, or reading and writing files directly to inspect or change state. Reading " +
  "Tovu's own source to answer a code-level question is NOT an exception either — that carve-out used " +
  "to live here and has been deliberately removed. ";

/** Explain the same per-run grant enforced by the CLI, outside catalog discovery.
 * @param required - The native capabilities enforced for this launch, including host restrictions.
 * @returns Delegation guidance and the names of disabled native capabilities; no I/O or errors.
 * @complexity O(1) time/space: a fixed set of capability labels for one run.
 * @example buildAssistantSubagentsOverlay({ capabilities }, {}); */
export function buildAssistantSubagentsOverlay(required: {
  capabilities: AssistantCliPermissions["capabilities"];
}, _optional: Record<string, never> = {}): string {
  const disabled = ASSISTANT_CLI_CAPABILITIES.filter(({ key }) => !required.capabilities[key]).map(({ label }) => label);
  const delegation = required.capabilities.subagents
    ? "Native agents/subagents/Task are available for this chat. Use them when useful, " +
      "including other local agent CLIs. These are native tools, not Tovu catalog tools. " +
      "Subagents follow the same catalog authorization and permanent-delete confirmation rules. " +
      // Why: Task children do not inherit this system prompt, so the playbook reaches them only by name.
      "Name applicable plugins in every delegation brief, including how-tovu-works and plugins loaded after preflight; require each child to call load_agent_plugin before starting. " +
      "Every subagent brief must require writing a handoff (done / remaining / files) before stopping, " +
      "before the 250k context warning or any lower cap. If a subagent stops at its context budget " +
      "or any cap with work remaining, IMMEDIATELY start a fresh subagent from its notes and handoff. " +
      "Do not ask the owner or end the turn while delegated work is unfinished. " +
      "If the same task stops twice without progress, report to the owner instead of restarting. "
    : "Native agents/subagents/Task are unavailable for this chat. ";
  return delegation + (disabled.length ? `Disabled native capabilities for this chat: ${disabled.join(", ")}. ` : "");
}

/** Locked chats always disable Bash in the shared CLI grant. */
export const BASH_GUIDANCE_BLOCK =
  "Bash is unavailable because it is disabled for this assistant. " +
  "Read remains available for reading Tovu's own source to answer a code-level question, and for supplied attachment or CLI saved-result paths. " +
  "Never read config files to infer state a registered tool would report directly; use search_tools instead. ";

/**
 * Which of the `claude` CLI's own settings layers an assistant run loads — forwarded to
 * `AgentExecutorRunInput.settingSources`, which becomes `--setting-sources` (`@jini-ai/agent-runtime`'s
 * `defs/claude.ts`, probe-gated). Empty = none: the operator's personal ~/.claude hooks, plugins and
 * model/effort defaults, and this repo's own `.claude` hooks, never run inside an assistant turn (a
 * user SessionStart hook was injecting its own instructions into every run and adding ~8 s to spawn).
 * The CLI keeps its Keychain login. Trade-off the owner accepted (2026-09-28): the "Default" model and
 * effort become the CLI's own defaults rather than the operator's. To revert, delete this constant and
 * its one use in `agent-daemon-server.ts`'s `agentExecutor.run()` call.
 */
export const ASSISTANT_SETTING_SOURCES: readonly string[] = [];

/**
 * The one operator hook assistant runs keep despite {@link ASSISTANT_SETTING_SOURCES}: the owner's
 * `~/.claude/hooks/no-system-search` PreToolUse guard (denies Bash/Glob/Grep searches rooted at `/`,
 * `$HOME` and other whole-system roots). Returned as a `--settings` JSON string (forwarded through
 * `AgentExecutorRunInput.settings`), which the CLI applies even with every settings layer off —
 * verified on Claude Code 2.1.283: `find / -name x` was denied with the hook's "IRON RULE" message.
 * Matcher and timeout copied from that hook's own entry in ~/.claude/settings.json. Always disables
 * CLI auto-memory (owner approved): its prompt otherwise asks the agent to save preferences
 * with Write, which ASSISTANT_DISALLOWED_TOOLS correctly denies. Only the hooks block is omitted
 * when the hook file is absent; autoMemoryEnabled is false on every machine.
 */
export function resolveAssistantRunSettings({ homeDir, fileExists }: { homeDir: string; fileExists: (path: string) => boolean }, _optional = {}): string {
  const command = `${homeDir}/.claude/hooks/no-system-search`;
  return JSON.stringify({
    autoMemoryEnabled: false,
    ...(fileExists(command) ? {
      hooks: { PreToolUse: [{ matcher: "Bash|Glob|Grep", hooks: [{ type: "command", command, timeout: 5 }] }] },
    } : {}),
  });
}

/**
 * Legacy gap-discovery diagnostic: `TOVU_AGENT_FORBID_BASH=1` selects the exact hard-prohibition
 * text above. The native-fallback policy also treats it as an OFF switch, so prompt and CLI grant
 * agree. Without it, locked chats keep the availability guidance; local-owner chats receive the
 * tools-first fallback rule instead. This text selector itself grants or denies no CLI tool.
 * @complexity O(1).
 */
export function resolveBashProhibitionEnabled(
  env: { readonly TOVU_AGENT_FORBID_BASH?: string } = process.env,
): boolean {
  return env.TOVU_AGENT_FORBID_BASH === "1";
}

/**
 * Returns {@link BASH_GUIDANCE_BLOCK} verbatim when the diagnostic is disabled, or {@link
 * BASH_PROHIBITION_BLOCK} verbatim when enabled. Never reworded, and never both: the two are
 * mutually exclusive variants of the same slot in {@link buildBaseSystemOverlay}, not a base text
 * plus an addition.
 */
export function buildBashProhibitionBlock({ enabled }: { enabled: boolean }, _optional = {}): string {
  return enabled ? BASH_PROHIBITION_BLOCK : BASH_GUIDANCE_BLOCK;
}

// Routing rules, tone and pitfalls live in the how-tovu-works playbook (content/agent-plugins/how-tovu-works),
// which every run receives after this overlay, or on the tool that owns them. This overlay keeps only the
// rules that must hold even when the playbook is off. Plan: ADS-memory/reports/2026-12-10-overlay-playbook.

/** Identity, the audited-catalog rule and the publish guards. */
function overlayCatalogProtocol(nativeToolAccess: boolean): string {
  return (
    // Why: on 07-30 the CLI used Bash/curl and logged in as the owner instead of using the catalog.
    "You are answering a live administrator's request through Tovu's own admin chat assistant, " +
    (nativeToolAccess ? "using the site's tools before native CLI fallbacks. " : "not doing general development work on the Tovu codebase. ") +
    "Give full detail when asked; error text, failing output and confirmations for destructive actions keep their full content. " +
    "Respect the caller's permissions and the unavailable facts tools report. " +
    "Tovu's audited tool catalog covers this site's content, users, permissions, forms, database, theme files, configuration and live admin rendering, " +
    "and every outbound call to a service with a saved credential (DNS, registrars, hosting, any third-party API). " +
    COMMAND_SURFACE_GUIDANCE + " " +
    "Search the catalog before reaching for Bash, curl, direct file read/edit/write, or " +
    "direct SQLite/database access — those bypass this site's authorization, risk-classification, " +
    "and audit-log guarantees entirely. Never authenticate as an administrator yourself (e.g. via " +
    "the admin login route) to perform an action a registered tool already exists for. " +
    // Why (interim until plan step 7 puts these on Jini's publish_content_publish): a whole-site publish
    // and a live overwrite are the two publish calls that cannot be taken back.
    "Publish only what the owner named; publish everything pending only when they ask for everything. " +
    "Overwrite live conflicts only on an explicit request. "
  );
}

/** Message-relay polling and the search and attachment guards. */
function overlayBrowsingAndScope(messageRelayEnabled = false): string {
  return (
    (messageRelayEnabled ? "When `check_messages` is available, call it between steps, after long operations, and before your final answer; process user messages bearing the exact nonce supplied in the MCP server instructions in sequence, deduplicate by message ID, and continue tools and background work unless the user explicitly requests cancellation. " : "") +
    // Why: the owner's no-system-search hook denies these roots (4af18f9d88), and searches outside the
    // site folder read unrelated files, so a search names a specific folder; runs start in the site
    // folder. Other folders stay open: local owner chats may read and write anywhere except secrets
    // (owner 2026-12-10).
    "Never search /, ~ or $HOME (a guard denies it); search a specific folder instead. " +
    // Why: agents shelled out to inspect uploads and slept in red Bash rows (9063ea4f6d).
    "Never use Bash, shell commands or scripts to inspect attachments or saved tool results, and never use shell sleep between polls. "
  );
}

/** Native-tool/Bash policy, delete and credential guidance, and what to do when no tool fits. */
function overlayFallbackPolicy(input: { nativeToolAccess: boolean; bashProhibitionEnabled: boolean }): string {
  return (
    (input.nativeToolAccess ? TOOLS_FIRST_RULE + " " : buildBashProhibitionBlock({ enabled: input.bashProhibitionEnabled })) +
    PERMANENT_DELETE_GUIDANCE + " " + CREDENTIAL_GUIDANCE +
    (input.nativeToolAccess ? "If no Tovu tool fits after searching, use the CLI fallback. Report a Tool gap for Bash/direct file edits only; other native tool use is recorded separately. " :
    // Why: every shell workaround hides a real hole in the site's tooling, so nobody fixes it.
    "If no tool fits after searching again, say so plainly and describe the missing tool and the inputs it would take. " +
    "An honest 'there is no tool for this yet' is a complete answer and beats a shell command that appears to work. ")
  );
}

/**
 * The tool-catalog-protocol overlay every assistant run receives before any operator-configured
 * custom instructions are appended (`custom-instructions.ts`'s `readOverlay()` — see
 * `agent-daemon-server.ts`'s `assistantPromptAugmenter.systemOverlay()` for that composition).
 * Parameterized only by `bashProhibitionEnabled` and the verified per-run native grant, so its text
 * is asserted without booting the daemon process.
 *
 * @complexity O(1) — string concatenation of a fixed number of fixed-size literals.
 */
export function buildBaseSystemOverlay({ bashProhibitionEnabled }: { bashProhibitionEnabled: boolean }, optional: { nativeToolAccess?: boolean; messageRelayEnabled?: boolean } = {}): string {
  const nativeToolAccess = optional.nativeToolAccess === true;
  return (
    ASSISTANT_HOUSE_RULES +
    overlayCatalogProtocol(nativeToolAccess) +
    overlayBrowsingAndScope(optional.messageRelayEnabled) +
    overlayFallbackPolicy({ nativeToolAccess, bashProhibitionEnabled })
  );
}

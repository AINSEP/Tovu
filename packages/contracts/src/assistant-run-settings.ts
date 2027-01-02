/** @file The CLI settings every owner chat run starts with, shared by the site daemon and the desktop host. */

/**
 * Which of the `claude` CLI's own settings layers an assistant run loads — forwarded to
 * `AgentExecutorRunInput.settingSources`, which becomes `--setting-sources` (`@jini-ai/agent-runtime`'s
 * `defs/claude.ts`, probe-gated). Empty = none: the operator's personal ~/.claude hooks, plugins and
 * model/effort defaults, and this repo's own `.claude` hooks, never run inside an assistant turn (a
 * user SessionStart hook was injecting its own instructions into every run and adding ~8 s to spawn).
 * The CLI keeps its Keychain login. Trade-off the owner accepted (2026-09-28): the "Default" model and
 * effort become the CLI's own defaults rather than the operator's. To revert, delete this constant and
 * its one use in {@link assistantRunSettingFields}.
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
 * The settings-layer fields of one run's options, from the run's own "Your skills and settings" switch.
 * The host supplies its home folder and file check, so both hosts assemble the same fields.
 * @complexity O(1) plus one file check.
 */
export function assistantRunSettingFields(
  { userSettings, homeDir, fileExists }: { userSettings: boolean; homeDir: string; fileExists: (path: string) => boolean },
  { resolveSettings = resolveAssistantRunSettings }: { resolveSettings?: typeof resolveAssistantRunSettings } = {},
): { settingSources?: readonly string[]; settings: string } {
  return {
    // Site chat excludes personal hooks and permissions even when personal configuration is on.
    // Keep the locked settings policy when the owner switches personal configuration off.
    // See ASSISTANT_SETTING_SOURCES for why these layers are excluded in locked runs.
    ...(userSettings ? {} : { settingSources: ASSISTANT_SETTING_SOURCES }),
    // Site runs retain the host's auto-memory/no-system-search policy rather than user hooks; Full CLI cannot omit it.
    settings: resolveSettings({ homeDir, fileExists }),
  };
}

/** Names a run's login-shell environment never carries: this app's own variables and site keys. */
export const RUN_ENVIRONMENT_EXCLUSIONS = {
  excludedPrefixes: ["TOVU_", "JINI_"], excludedKeys: ["DATABASE_URL"], excludedSuffixes: ["_ROOT_KEY"],
};

import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { optionalString, requireInputRecord, type ToolRegistration } from "@jini-ai/core";
import { orFallbackSync } from "@jini-ai/core/errors/idioms";
import { isHostedAssistantRuntime } from "@tovu/contracts/assistant-native-fallbacks";
import { readFsFile } from "../../platform/fs/read-only-files.js";
import { resolveHostSignals } from "./host-signals.js";
import type { IdentifiedAgentPluginSearchCandidate } from "@jini-ai/agent-plugins/lifecycle/host-tools";
import { localCliSkillSources, type LocalCliSkillSource } from "#plugin-adapters/local-cli-skills";

/**
 * @file Skills installed for the owner's other agent CLIs, offered as read-only guidance through the
 * existing `search_agent_plugin_local` / `load_agent_plugin` pair, on a local Tovu only (a hosted
 * runtime sees none). Sources: Codex and Claude Code plugin caches (newest version of each plugin)
 * and `~/.claude/skills`. Loading one reads its text and authorizes nothing: the plugin's own tools
 * and MCP servers stay unavailable. Ids are `<source>:<plugin>:<skill>`, so the source is visible in
 * every search result and load answer. Jini's search tool has no extra-source port, so the candidates
 * ride its `list` option (`tool-registrations.ts`) and the load tool is wrapped, not edited.
 */

export interface LocalCliSkillOptions { readonly homeDir?: string; readonly env?: NodeJS.ProcessEnv }
interface LocalCliSkill { readonly id: string; readonly source: LocalCliSkillSource; readonly plugin: string; readonly skill: string; readonly dir: string; readonly version?: string }

const USER_SKILLS_PLUGIN = "user-skills";
const GUIDANCE_NOTE = (source: LocalCliSkillSource) => `Read-only guidance from a skill installed for the ${source.name} CLI on this computer. It does not authorize that plugin's tools or MCP servers here: use only the Tovu tools you already have.`;

function isLocal({ env }: { env: NodeJS.ProcessEnv }): boolean {
  return !isHostedAssistantRuntime({ env }, { hostSignals: resolveHostSignals({ env }) });
}

function subdirs({ dir }: { dir: string }): string[] {
  return orFallbackSync({ work: () => readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort(),
    fallback: [], step: "List a local CLI skills folder" });
}

/** Numeric-aware: 0.10.0 sorts after 0.9.0. */
function compareVersions(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true });
}

function skillsIn({ dir, source, plugin, version }: { dir: string; source: LocalCliSkillSource; plugin: string; version?: string }): LocalCliSkill[] {
  return subdirs({ dir }).map(skill => ({ id: `${source.id}:${plugin}:${skill}`, source, plugin, skill, dir: join(dir, skill), ...(version ? { version } : {}) }));
}

/** A cache may contain multiple installed versions of the same plugin. Use its newest one. */
function cachedCliSkills({ homeDir, source }: { homeDir: string; source: LocalCliSkillSource }): LocalCliSkill[] {
  const found: LocalCliSkill[] = [];
  const cache = join(homeDir, source.homeDirectory, "plugins", "cache");
  for (const marketplace of subdirs({ dir: cache })) for (const plugin of subdirs({ dir: join(cache, marketplace) })) {
    const newest = subdirs({ dir: join(cache, marketplace, plugin) }).sort(compareVersions).at(-1);
    if (newest) found.push(...skillsIn({ dir: join(cache, marketplace, plugin, newest, "skills"), source, plugin, version: newest }));
  }
  return found;
}

/** Every skill on this computer, last of two same-id skills winning when cached versions match. @complexity O(directories read).
 * The cache's scan comes first. Explicitly installed user skills still take precedence. */
function scanLocalCliSkills({ homeDir }: { homeDir: string }): LocalCliSkill[] {
  const found = localCliSkillSources.flatMap(source => cachedCliSkills({ homeDir, source }));
  found.push(...localCliSkillSources.flatMap(source => source.userSkillsDirectory
    ? skillsIn({ dir: join(homeDir, source.homeDirectory, source.userSkillsDirectory), source, plugin: USER_SKILLS_PLUGIN })
    : []));
  const byId = new Map<string, LocalCliSkill>();
  for (const skill of found) {
    const previous = byId.get(skill.id);
    // The public id omits the marketplace, so directory order cannot decide between cached versions.
    if (previous?.version && skill.version && compareVersions(previous.version, skill.version) > 0) continue;
    byId.set(skill.id, skill);
  }
  return [...byId.values()];
}

/** `description:` from SKILL.md frontmatter, folding the `>`/`|` block forms and quotes. */
function frontmatterDescription({ text }: { text: string }): string {
  const lines = (/^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "").split(/\r?\n/);
  const at = lines.findIndex(line => line.startsWith("description:"));
  if (at < 0) return "";
  const first = lines[at]?.replace(/^description:\s*/, "") ?? "";
  const block = /^[>|][+-]?$/.test(first.trim());
  const rest: string[] = [];
  for (const line of lines.slice(at + 1)) { if (!/^\s+\S/.test(line)) break; rest.push(line.trim()); }
  return (block || first === "" ? rest.join(" ") : first).replace(/^(["'])(.*)\1$/, "$2").replace(/\s+/g, " ").trim();
}

function readSkillText({ skill, file = "SKILL.md" }: { skill: LocalCliSkill; file?: string }): string {
  return readFsFile({ rootPath: skill.dir, relativePath: file }).content;
}

/** Search candidates for `search_agent_plugin_local`; none on a hosted runtime. */
export function localCliSkillCandidates({ homeDir = homedir(), env = process.env }: LocalCliSkillOptions = {}): IdentifiedAgentPluginSearchCandidate[] {
  if (!isLocal({ env })) return [];
  return scanLocalCliSkills({ homeDir }).map(entry => {
    // Unreadable skills stay listed by name.
    const summary = orFallbackSync({ work: () => frontmatterDescription({ text: readSkillText({ skill: entry }) }), fallback: "", step: "Read a local CLI skill summary" });
    const label = `${entry.source.name} skill`;
    // The match list keeps only the first 240 bytes of the description, so the source leads.
    return { pluginId: entry.id, id: entry.id, displayName: entry.skill, summary, version: entry.version,
      description: `${label} (local, read-only guidance; its tools are not authorized): ${summary}`.trim(),
      keywords: [entry.source.id, entry.plugin, entry.skill], provides: [], enabled: true,
      skills: [{ name: entry.skill, summary }], mcpServerIds: [] } as IdentifiedAgentPluginSearchCandidate;
  });
}

function isLocalSkillId({ id }: { id: string }, _options = {}): boolean {
  const [sourceId, plugin, skill, ...extra] = id.split(":");
  return Boolean(plugin && skill && extra.length === 0 && localCliSkillSources.some(source => source.id === sourceId));
}

/**
 * Wraps `load_agent_plugin`: a local-CLI skill id is answered here; any other id goes to Jini's handler.
 * `file` reads a supporting file inside that skill's folder (the guarded reader refuses anything outside).
 */
export function withLocalCliSkillLoad(registration: ToolRegistration, { homeDir = homedir(), env = process.env }: LocalCliSkillOptions = {}): ToolRegistration {
  return { ...registration, handler: async (ctx, optional) => {
    const input = ctx.input && typeof ctx.input === "object" ? requireInputRecord({ input: ctx.input }) : {};
    const pluginId = optionalString({ input, key: "pluginId" });
    if (!pluginId || !isLocalSkillId({ id: pluginId }) || !isLocal({ env })) return registration.handler(ctx, optional);
    const entry = scanLocalCliSkills({ homeDir }).find(skill => skill.id === pluginId);
    if (!entry) return { pluginId, status: "missing", guidance: "", note: "No skill with this id is installed for a local agent CLI on this computer. Find ids with search_agent_plugin_local." };
    const file = optionalString({ input, key: "file" });
    const guidance = orFallbackSync<string | undefined>({ work: () => readSkillText({ skill: entry, ...(file ? { file } : {}) }), fallback: undefined, step: "Read a local CLI skill file" });
    if (guidance === undefined) return { pluginId, status: "unavailable", guidance: "", note: "That file is not inside this skill's folder, is not plain text, or does not exist." };
    return { pluginId, status: "loaded", guidance, source: entry.source.id, readOnly: true, note: GUIDANCE_NOTE(entry.source) };
  } };
}

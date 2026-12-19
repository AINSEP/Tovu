/** The how-tovu-works playbook that the host puts in every assistant run's system prompt.
 * It is shared by the daemon (system overlay) and BYOK (system prompt). Plugin activation and
 * trust stay with the resolver the caller passes in, so this leaf never reads plugin files itself.
 * Later swap: Jini's `alwaysLoaded` flag replaces this host injection (overlay-playbook PLAN step 9). */
import { orFallback } from "@jini-ai/core/errors/idioms";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import type { AgentPluginWorkspaceLayout } from "@jini-ai/core/contracts/headless/plugin-host";

export const PLUGIN_NOTE_SAVE_GUIDANCE =
  "For a plugin note, call agent_plugin_write_note. Report it saved only when the write returns saved:true. Loading plugin guidance never saves a note.";

export const PLAYBOOK_PLUGIN_ID = "how-tovu-works";
/** Same cap as Jini's automatic guidance (MAX_AUTOMATIC_GUIDANCE_BYTES, not exported by Jini); a larger
 * body would crowd small models and argv budgets. */
export const PLAYBOOK_MAX_BYTES = 8192;
/** Used when the plugin is off for the workspace, unreadable, or over the cap. A trusted off plugin
 * can still be read through load_agent_plugin. */
export const PLAYBOOK_POINTER = 'Read the how-tovu-works skill before acting: load_agent_plugin({"pluginId":"how-tovu-works"})';

type PlaybookLayout = Pick<AgentPluginWorkspaceLayout, "packages" | "root">;
type ResolvePlaybook = (required: { pluginRefIds: readonly string[]; workspaceLayout: PlaybookLayout }, optional: { deliveryMode: "inject" })
  => Promise<{ ok: true; promptPrefix: string } | { ok: false }>;

/** Read the playbook through the trusted resolver. Per-chat plugin mode is deliberately not an
 * input: the playbook replaces text that was always in the prompt, so only workspace-disable hides it.
 * @returns The resolved guidance, or {@link PLAYBOOK_POINTER} when it is off, missing, unreadable or over the cap.
 * @complexity One resolver call; O(body bytes).
 * @example const playbook = await readPlaybook({ workspaceLayout, resolve: resolveAgentPluginRefs });
 */
export async function readPlaybook({ workspaceLayout, resolve }: { workspaceLayout: PlaybookLayout; resolve: ResolvePlaybook }, _optional = {}): Promise<string> {
  return playbookOrPointer(async () => {
    const result = await resolve({ pluginRefIds: [PLAYBOOK_PLUGIN_ID], workspaceLayout }, { deliveryMode: "inject" });
    if (!result.ok || !result.promptPrefix) throw new Error("The how-tovu-works plugin is off for this workspace or has no guidance.");
    // Why: Jini appends the owner's "User notes", so an owner edit alone can push the playbook over the cap.
    const bytes = Buffer.byteLength(result.promptPrefix);
    if (bytes > PLAYBOOK_MAX_BYTES) throw new Error(`The how-tovu-works guidance is ${bytes} bytes, over the ${PLAYBOOK_MAX_BYTES}-byte cap.`);
    return result.promptPrefix;
  });
}

/** The one fallback for every playbook read (site resolver, daemon RPC, BYOK): any failure gives
 * {@link PLAYBOOK_POINTER} and a redacted warning, so a run never fails on the playbook. */
export function playbookOrPointer(work: () => Promise<string>, _optional = {}): Promise<string> {
  return orFallback({ work, fallback: PLAYBOOK_POINTER, step: "Read the how-tovu-works playbook" }, { observe: warnPlaybookFallback });
}

/** Logs why a run got the pointer instead of the playbook (redacted error details). */
export function warnPlaybookFallback({ error }: { error: unknown }, _optional = {}): void {
  console.warn("[assistant] the how-tovu-works playbook could not be read; the run gets the load pointer instead", describeErrorForLog({ err: error }));
}

/** Drop the playbook from explicit pins and automatic ranking: the host already put it in the
 * system prompt, and a second copy in the user prompt would double its tokens. O(n). */
export function omitPlaybook<Item extends string | { readonly pluginId: string }>({ items }: { items: readonly Item[] }, _optional = {}): Item[] {
  return items.filter(item => (typeof item === "string" ? item : item.pluginId) !== PLAYBOOK_PLUGIN_ID);
}

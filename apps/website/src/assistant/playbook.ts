/** The how-tovu-works playbook that the host puts in every assistant run's system prompt.
 * It is shared by the daemon (system overlay) and BYOK (system prompt). Plugin activation and
 * trust stay with the resolver the caller passes in, so this leaf never reads plugin files itself.
 * Later swap: Jini's `alwaysLoaded` flag replaces this host injection (overlay-playbook PLAN step 9). */
import { orFallback } from "@jini-ai/core/errors/idioms";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";

export const PLAYBOOK_PLUGIN_ID = "how-tovu-works";
/** Same cap as Jini's automatic guidance; a larger body would crowd small models and argv budgets. */
export const PLAYBOOK_MAX_BYTES = 8192;
/** Used when the plugin is off for the workspace, unreadable, or over the cap. A trusted off plugin
 * can still be read through load_agent_plugin. */
export const PLAYBOOK_POINTER = 'Read the how-tovu-works skill before acting: load_agent_plugin({"pluginId":"how-tovu-works"})';

type ResolvePlaybook<Layout> = (required: { pluginRefIds: readonly string[]; workspaceLayout: Layout }, optional: { deliveryMode: "inject" })
  => Promise<{ ok: true; promptPrefix: string } | { ok: false }>;

/** Read the playbook through the trusted resolver. Per-chat plugin mode is deliberately not an
 * input: the playbook replaces text that was always in the prompt, so only workspace-disable hides it.
 * @returns The resolved guidance, or {@link PLAYBOOK_POINTER} when it is off, missing, unreadable or over the cap.
 * @complexity One resolver call; O(body bytes).
 * @example const playbook = await readPlaybook({ workspaceLayout, resolve: resolveAgentPluginRefs });
 */
export async function readPlaybook<Layout>({ workspaceLayout, resolve }: { workspaceLayout: Layout; resolve: ResolvePlaybook<Layout> }, _optional = {}): Promise<string> {
  const result = await orFallback({ work: () => resolve({ pluginRefIds: [PLAYBOOK_PLUGIN_ID], workspaceLayout }, { deliveryMode: "inject" }),
    fallback: { ok: false } as const, step: "Read the how-tovu-works playbook" }, { observe: warnPlaybookFallback });
  return result.ok && result.promptPrefix && Buffer.byteLength(result.promptPrefix) <= PLAYBOOK_MAX_BYTES ? result.promptPrefix : PLAYBOOK_POINTER;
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

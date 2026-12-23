/**
 * @file Records an assistant's Trash move as the assistant's. Every assistant delete door stamps
 * `pluginId: "assistant"` on its actor, but the Trash row's `actor_kind`/`actor_id` are written only
 * from the typed `recorded` actor, so without this they stay NULL.
 */
import type { TrashPort } from "@jini-ai/cms/trash";

const ASSISTANT_ACTOR_PLUGIN_ID = "assistant";

/**
 * The Trash service with assistant moves attributed. Any other actor passes through untouched: a
 * principal id alone does not say which channel acted, so no kind is guessed for it.
 *
 * @param required.trash - The composed Trash service.
 * @returns The same service; `trash()` adds `recorded: {kind: "agent", id}` for an assistant actor.
 * @complexity O(1) on top of the wrapped move.
 */
export function attributeAssistantTrash<T extends TrashPort>({ trash }: { trash: T }, _optional: Record<string, never> = {}): T {
  const move: TrashPort["trash"] = (required, optional) => {
    const { actor } = required;
    if (actor.pluginId !== ASSISTANT_ACTOR_PLUGIN_ID || actor.recorded) return trash.trash(required, optional);
    return trash.trash({ ...required, actor: { ...actor, recorded: { kind: "agent", id: actor.principalId } } }, optional);
  };
  return { ...trash, trash: move };
}

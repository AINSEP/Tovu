import { useAdminPanelCommands } from "@/lib/admin-detail-panel.hooks";
import { useMemo } from "react";
import { mintEditorRevision } from "@/lib/admin-live-content";
import { redactAdminContext } from "@/lib/admin-context-redaction";
import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";
import { describeApiError } from "@/lib/admin-http/request";
import { t as translate } from "@jini-ai/admin/screens/plugins/plugins-memory-i18n";
import { useAgentPluginMemory } from "@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-memory.hooks";
import { defaultAgentPluginMemoryPort } from "./agent-plugin-memory-dependencies.hooks";

/**
 * @file The host binding of `useAgentPluginMemory` (the hook itself lives in `@jini-ai/admin`): the
 * real memory client, the admin locale's translator and this host's API-error describer.
 */

export function useWiredAgentPluginMemory({ pluginId }: { pluginId: string }, _optional = {}) {
  const locale = useAdminLocale();
  const controller = useAgentPluginMemory({ pluginId, port: defaultAgentPluginMemoryPort, t: key => translate({ locale: locale, key: key }), describeApiError });
  useMemoryContext({ pluginId, controller });
  return controller;
}

/** The opened plugin's listing is the complete authority. Never read arbitrary paths,
 * editor drafts, or a cached listing belonging to the previous plugin. */
function useMemoryContext({ pluginId, controller }: { pluginId: string; controller: ReturnType<typeof useAgentPluginMemory> }) {
  const { listing, entryPath, text } = controller;
  const { revision, selected, dirty } = useMemo(() => {
    const note = listing?.pluginId === pluginId ? listing.notes.find(file => file.relativePath === entryPath) : undefined;
    return { revision: mintEditorRevision({}), selected: note, dirty: text !== (note?.text ?? "") };
  }, [pluginId, listing, entryPath, text]);
  useAdminPanelCommands({ kind: "memory", read: input => {
    if (!listing || listing.pluginId !== pluginId) return { status: "unavailable", message: "Wait for the selected plugin’s memory to load." };
    if ((input.id !== undefined && input.id !== pluginId) || (input.expectedRevision !== undefined && input.expectedRevision !== revision)) {
      return { status: "stale", message: "The plugin or selected note changed. Read the current selection again." };
    }
    const safePath = (file: { relativePath: string }) => redactAdminContext({ text: file.relativePath });
    const section = input.section ?? "notes";
    const context = { id: redactAdminContext({ text: pluginId }), revision, selectedPath: selected ? safePath(selected) : null,
      dirty, notes: listing.notes.map(safePath), learned: listing.learned.map(safePath) };
    if (section !== "notes" && section !== "learned") return { status: "invalid", message: "Choose notes or learned." };
    const path = input.path ?? (section === "notes" ? entryPath : undefined);
    const file = listing[section].find(item => item.relativePath === path);
    if (!file) return { ...context, status: "missing", message: "Choose a saved file from this plugin’s notes or learned list." };
    const offset = input.offset ?? 0;
    if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0) {
      return { status: "invalid", message: "Use a nonnegative offset from the previous memory read." };
    }
    const safe = redactAdminContext({ text: file.text });
    const end = offset + 8000;
    return { ...context, status: "ok", section, path: safePath(file), text: safe.slice(offset, end), nextOffset: end < safe.length ? end : null };
  } });
}

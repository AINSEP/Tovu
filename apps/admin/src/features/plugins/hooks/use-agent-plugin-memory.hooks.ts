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

type MemoryController = ReturnType<typeof useAgentPluginMemory>;
type MemoryListing = NonNullable<MemoryController["listing"]>;
type MemoryReadInput = Parameters<Extract<Parameters<typeof useAdminPanelCommands>[0], { kind: "memory" }>["read"]>[0];
type MemoryFile = { relativePath: string };

/** The selected note of the opened plugin's own listing, and whether the editor differs from it. */
function memorySelection({ pluginId, listing, entryPath, text }: { pluginId: string; listing: MemoryController["listing"]; entryPath: MemoryController["entryPath"]; text: string }) {
  const note = listing?.pluginId === pluginId ? listing.notes.find(file => file.relativePath === entryPath) : undefined;
  return { revision: mintEditorRevision({}), selected: note, dirty: text !== (note?.text ?? "") };
}

const safePath = (file: MemoryFile) => redactAdminContext({ text: file.relativePath });

/** A nonnegative safe-integer offset, or `undefined` for anything else. */
function readOffset({ offset }: { offset: unknown }): number | undefined {
  return typeof offset === "number" && Number.isSafeInteger(offset) && offset >= 0 ? offset : undefined;
}

/** One bounded, redacted page of a saved note or learned file. */
function memoryPage({ file, offset }: { file: { relativePath: string; text: string }; offset: number }) {
  const safe = redactAdminContext({ text: file.text });
  const end = offset + 8000;
  return { path: safePath(file), text: safe.slice(offset, end), nextOffset: end < safe.length ? end : null };
}

function isStaleMemoryRead({ input, pluginId, revision }: { input: MemoryReadInput; pluginId: string; revision: string }): boolean {
  return (input.id !== undefined && input.id !== pluginId) || (input.expectedRevision !== undefined && input.expectedRevision !== revision);
}

/** Redacted paths of the opened plugin's files, its revision and the editor's selection state. */
function memoryReadContext({ pluginId, listing, revision, selected, dirty }: {
  pluginId: string; listing: MemoryListing; revision: string; selected: MemoryFile | undefined; dirty: boolean;
}) {
  return { id: redactAdminContext({ text: pluginId }), revision, selectedPath: selected ? safePath(selected) : null,
    dirty, notes: listing.notes.map(safePath), learned: listing.learned.map(safePath) };
}

/** An explicit path, else the open note when reading notes. */
function requestedMemoryPath({ input, section, entryPath }: { input: MemoryReadInput; section: "notes" | "learned"; entryPath: MemoryController["entryPath"] }) {
  return input.path ?? (section === "notes" ? entryPath : undefined);
}

/** The memory read command over the opened plugin's listing only. */
function readMemoryContext({ input, pluginId, listing, entryPath, revision, selected, dirty }: {
  input: MemoryReadInput; pluginId: string; listing: MemoryListing; entryPath: MemoryController["entryPath"];
  revision: string; selected: MemoryFile | undefined; dirty: boolean;
}) {
  if (isStaleMemoryRead({ input, pluginId, revision })) {
    return { status: "stale", message: "The plugin or selected note changed. Read the current selection again." } as const;
  }
  const section = input.section ?? "notes";
  const context = memoryReadContext({ pluginId, listing, revision, selected, dirty });
  if (section !== "notes" && section !== "learned") return { status: "invalid", message: "Choose notes or learned." } as const;
  const path = requestedMemoryPath({ input, section, entryPath });
  const file = listing[section].find(item => item.relativePath === path);
  if (!file) return { ...context, status: "missing", message: "Choose a saved file from this plugin’s notes or learned list." } as const;
  const offset = readOffset({ offset: input.offset ?? 0 });
  if (offset === undefined) {
    return { status: "invalid", message: "Use a nonnegative offset from the previous memory read." } as const;
  }
  return { ...context, status: "ok", section, ...memoryPage({ file, offset }) } as const;
}

/** The opened plugin's listing is the complete authority. Never read arbitrary paths,
 * editor drafts, or a cached listing belonging to the previous plugin. */
function useMemoryContext({ pluginId, controller }: { pluginId: string; controller: MemoryController }) {
  const { listing, entryPath, text } = controller;
  const { revision, selected, dirty } = useMemo(() => memorySelection({ pluginId, listing, entryPath, text }), [pluginId, listing, entryPath, text]);
  useAdminPanelCommands({ kind: "memory", read: input => {
    if (!listing || listing.pluginId !== pluginId) return { status: "unavailable", message: "Wait for the selected plugin’s memory to load." };
    return readMemoryContext({ input, pluginId, listing, entryPath, revision, selected, dirty });
  } });
}

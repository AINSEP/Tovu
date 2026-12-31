import { getChangeSetsAgentToolCatalog as getPackageCatalog } from "@jini-ai/cms/change-sets/agent-tools";
import { contributeChangeSetsTools as contributeWithPorts } from "@jini-ai/cms/change-sets/tool-registrations";

const listPurpose = "List recent recorded changes in this workspace.";
const revertPurpose = "Undo a recorded change in this workspace.";

const descriptions = {
  change_sets_list: {
    purpose: listPurpose,
    description: [
      listPurpose,
      "Use when: You need to find a recorded change before deciding whether to undo it.",
      "Don't use when: You are looking for deleted items in the Trash. Use trash_list_items.",
      "Arguments: Request the number of recent changes to see. Results are ordered newest first.",
      "Returns: The recorded changes and their ids. Pass the matching id to change_sets_revert.",
      "Side effects: Reads the change history without modifying content.",
      "Fails when: The limit is invalid or you lack access to the change history.",
    ].join("\n"),
  },
  change_sets_revert: {
    purpose: revertPurpose,
    description: [
      revertPurpose,
      "Use when: The change history contains the action the user wants undone. Supported records include post and page edits or deletions, and menu link updates recorded during content publishing.",
      "Don't use when: You need to recover a deleted item whose change is not recorded here. Use trash_restore_item.",
      "Arguments: Pass the change id returned by change_sets_list.",
      "Returns: The outcome of attempting to undo the selected change.",
      "Side effects: Reverses the recorded change when its current version still matches.",
      "Fails when: A newer save blocks undo, the change cannot be found or undone, or access is denied. On a conflict keep the newer version.",
    ].join("\n"),
  },
} as const;

/** The package supplies the schemas. Describe the change types supported by this host's registry. */
export function getChangeSetsAgentToolCatalog() {
  return getPackageCatalog().map(entry => ({
    ...entry,
    ...descriptions[entry.name as keyof typeof descriptions],
  }));
}
export function contributeChangeSetsTools() {
  const contribution = contributeWithPorts();
  const catalog = getChangeSetsAgentToolCatalog();
  return {
    ...contribution,
    build: (...args: Parameters<typeof contribution.build>) => contribution.build(...args).map(registration => {
      const entry = catalog.find(tool => tool.name === registration.descriptor.id);
      if (!entry) return registration;
      const { description, purpose } = entry;
      return { ...registration, descriptor: { ...registration.descriptor, description, purpose } };
    }),
  };
}

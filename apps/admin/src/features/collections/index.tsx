import "../../styles/native-domain-dialogs.css";
import { CollectionEntries as CollectionEntriesView } from "@jini-ai/admin/screens/collections/CollectionEntries";
import { Collections as CollectionsView, type CollectionsProps as CollectionsViewProps } from "@jini-ai/admin/screens/collections/Collections";
import { contentTypeMenuItems } from "@jini-ai/admin/screens/collections/rules";
import { ServerLabel } from "@/components/status-labels";
import { PublishSectionButton } from "../publish-content/publish-section-button-binding";
import { collectionsHostKit } from "./collections-host-ports";
import { useWiredCollectionEntries } from "./hooks/use-collection-entries.hooks";
import { useWiredCollections } from "./hooks/use-collections.hooks";
import { useWiredEditFieldsDialog } from "./hooks/use-edit-fields-dialog.hooks";
import { useWiredLifecycleConfirmDialog } from "./hooks/use-lifecycle-confirm-dialog.hooks";
import { useWiredNewContentTypeDialog } from "./hooks/use-new-content-type-dialog.hooks";

interface CollectionEntriesProps {
  contentTypeKey: string;
  useCollectionEntriesHook?: typeof useWiredCollectionEntries;
}

interface CollectionsProps {
  useCollectionsHook?: typeof useWiredCollections;
  dialogHooks?: {
    useNewContentTypeDialogHook?: typeof useWiredNewContentTypeDialog;
    useEditFieldsDialogHook?: typeof useWiredEditFieldsDialog;
    useLifecycleConfirmDialogHook?: typeof useWiredLifecycleConfirmDialog;
  };
}

const buildContentTypeMenu: CollectionsViewProps["contentTypeMenuItems"] = (required, optional = {}) =>
  contentTypeMenuItems({ ...required, kit: collectionsHostKit }, optional);

// The two list routes share this lazy entry and its native-dialog stylesheet.
export function Collections({ useCollectionsHook = useWiredCollections, dialogHooks }: CollectionsProps = {}) {
  return (
    <CollectionsView
      useCollectionsHook={useCollectionsHook}
      useNewContentTypeDialogHook={dialogHooks?.useNewContentTypeDialogHook ?? useWiredNewContentTypeDialog}
      useEditFieldsDialogHook={dialogHooks?.useEditFieldsDialogHook ?? useWiredEditFieldsDialog}
      useLifecycleConfirmDialogHook={dialogHooks?.useLifecycleConfirmDialogHook ?? useWiredLifecycleConfirmDialog}
      StatusLabel={ServerLabel}
      publishButton={<PublishSectionButton section="collections" />}
      contentTypeMenuItems={buildContentTypeMenu}
    />
  );
}

export function CollectionEntries({ contentTypeKey, useCollectionEntriesHook = useWiredCollectionEntries }: CollectionEntriesProps) {
  return (
    <CollectionEntriesView
      contentTypeKey={contentTypeKey}
      useCollectionEntriesHook={useCollectionEntriesHook}
      StatusLabel={ServerLabel}
      publishButton={<PublishSectionButton section="collections" />}
    />
  );
}

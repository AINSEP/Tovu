import { Database as JiniDatabase, type DatabaseProps as JiniDatabaseProps } from "@jini-ai/admin/screens/database/Database";
import { ServerLabel } from "@/components/status-labels";

/**
 * @file Host binding for the `/admin/database` screen: the markup, tab handling and drift banner
 * live in `@jini-ai/admin/screens/database/Database`; this file only hands it this app's
 * collaborators — the wired section hooks (live ports, locale, error wording) and the admin locale
 * hook, all injected as REQUIRED props by `database-panel.tsx`, plus the `ServerLabel` status label.
 */

type DatabaseProps = Omit<JiniDatabaseProps, "ServerLabel">;

export function Database(props: DatabaseProps) {
  return (
    <JiniDatabase
      tabId={props.tabId}
      ServerLabel={ServerLabel}
      useAdminLocaleHook={props.useAdminLocaleHook}
      useTimelineSectionHook={props.useTimelineSectionHook}
      useMigrateForwardSectionHook={props.useMigrateForwardSectionHook}
      useSchemaStateSectionHook={props.useSchemaStateSectionHook}
    />
  );
}

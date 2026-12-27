import type { UseAdminLocaleHook } from "@jini-ai/admin/react/kit";
import { Database } from "./Database";
import { useWiredMigrateForwardSection } from "./hooks/migrate-forward-section-dependencies.hooks";
import { useWiredSchemaStateSection } from "./hooks/schema-state-section-dependencies.hooks";
import { useWiredTimelineSection } from "./hooks/timeline-section-dependencies.hooks";

/**
 * The `/admin/database` page: the screen with this app's live section hooks bound. Bound here so they
 * load when the page is opened, not with `panels.tsx` at admin start.
 */
export function DatabasePanel({ tabId, useAdminLocaleHook }: { tabId: string | null; useAdminLocaleHook: UseAdminLocaleHook }) {
  return (
    <Database tabId={tabId} useAdminLocaleHook={() => useAdminLocaleHook({}, {})} useTimelineSectionHook={useWiredTimelineSection}
      useMigrateForwardSectionHook={useWiredMigrateForwardSection} useSchemaStateSectionHook={useWiredSchemaStateSection} />
  );
}

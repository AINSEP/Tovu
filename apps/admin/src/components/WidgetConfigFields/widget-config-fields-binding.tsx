import { useFetchedOptions, useRecentEntriesConfig, useSocialLinksConfig } from "@jini-ai/admin/shell/components/WidgetConfigFields/WidgetConfigFields.hooks";
import { useHostAdminLocale } from "../../hooks/admin-locale-dependencies.hooks";
import { WidgetConfigFields, type WidgetConfigFieldsProps } from "./WidgetConfigFields";

export const widgetConfigFieldsHooks = {
  useAdminLocaleHook: useHostAdminLocale,
  useFetchedOptions,
  useRecentEntriesConfigHook: useRecentEntriesConfig,
  useSocialLinksConfigHook: useSocialLinksConfig,
} satisfies Pick<WidgetConfigFieldsProps, "useAdminLocaleHook" | "useFetchedOptions" | "useRecentEntriesConfigHook" | "useSocialLinksConfigHook">;

// Jini's picker kit accepts field inputs only. Bind hooks once so locale updates retain drafts.
export function BoundWidgetConfigFields(props: Omit<WidgetConfigFieldsProps, keyof typeof widgetConfigFieldsHooks>,
  _optional: Record<string, never> = {},
) {
  return <WidgetConfigFields {...props} {...widgetConfigFieldsHooks} />;
}

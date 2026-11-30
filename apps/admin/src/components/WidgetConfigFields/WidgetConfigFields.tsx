import type { ComponentProps } from "react";
import type { UseAdminLocaleHook } from "@jini-ai/admin/react/kit";
import { WidgetConfigFields as CmsWidgetConfigFields } from "@jini-ai/cms/react/widgets/WidgetConfigFields/WidgetConfigFields";
import { MediaContentEditor } from "./MediaContentEditor";
import { isUserCollection } from "@jini-ai/admin/screens/collections/rules";
import {
  COLLECTION_DISPLAYABLE_FIELD_KINDS,
  humanizeFieldName,
} from "@jini-ai/admin/shell/components/WidgetConfigFields/WidgetConfigFields.hooks";
import type { useFetchedOptions, useRecentEntriesConfig, useSocialLinksConfig } from "@jini-ai/admin/shell/components/WidgetConfigFields/WidgetConfigFields.hooks";
import { defaultWidgetConfigFieldsPort } from "./widget-config-fields-dependencies.hooks";
import { asciiSlug } from "@jini-ai/admin/shell/lib/ascii-slug";
import { t as sharedComponentsT } from "@jini-ai/admin/shell/components/shared-components-i18n";

const port = {
  listCollections: () => defaultWidgetConfigFieldsPort.listContentTypes().then((r) => r.items.filter((ct) => isUserCollection({ key: ct.key }))),
  listMenus: () => defaultWidgetConfigFieldsPort.listMenus().then((r) => r.menus),
  listForms: () => defaultWidgetConfigFieldsPort.listForms().then((r) => r.data),
};
const rules = { COLLECTION_DISPLAYABLE_FIELD_KINDS, humanizeFieldName, asciiSlug };

export type WidgetConfigFieldsProps =
  Pick<ComponentProps<typeof CmsWidgetConfigFields>, "widgetType" | "config" | "onChange" | "agentHandle"> & {
    t?: ComponentProps<typeof CmsWidgetConfigFields>["t"];
    useAdminLocaleHook: UseAdminLocaleHook;
    useFetchedOptions: typeof useFetchedOptions;
    useRecentEntriesConfigHook: typeof useRecentEntriesConfig;
    useSocialLinksConfigHook: typeof useSocialLinksConfig;
  };

export function WidgetConfigFields({ useAdminLocaleHook, useFetchedOptions: useOptions,
  useRecentEntriesConfigHook, useSocialLinksConfigHook, t, ...props }: WidgetConfigFieldsProps,
  _optional: Record<string, never> = {},
) {
  const locale = useAdminLocaleHook({}, {});
  return <CmsWidgetConfigFields {...props} t={t ?? (key => sharedComponentsT({ locale, key }))}
    MediaContentEditor={MediaContentEditor} port={port} rules={rules}
    useFetchedOptionsHook={useOptions} useRecentEntriesConfigHook={useRecentEntriesConfigHook}
    useSocialLinksConfigHook={useSocialLinksConfigHook} />;
}

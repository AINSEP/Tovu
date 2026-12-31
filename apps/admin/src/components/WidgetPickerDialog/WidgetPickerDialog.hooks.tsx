import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useFetchQuery } from "@jini-ai/ui/fetch-query";
import {
  useWidgetPickerDialog as useJiniWidgetPickerDialog,
  useWidgetAddControl as useJiniWidgetAddControl,
} from "@jini-ai/cms/react/widgets/WidgetPickerDialog/WidgetPickerDialog.hooks";
import { widgetTypeLabel } from "@jini-ai/admin/widgets";
import { describeWidgetError as describeApiError } from "../../lib/widget-request-error";
import { DEFAULT_LOCALE } from "../../hooks/admin-locale-dependencies.hooks";
import { useAdminLocale } from "../../hooks/use-admin-locale.hooks";
import { t as translateWidgets } from "../../features/widgets/widgets-i18n";
import { t as sharedComponentsT } from "@jini-ai/admin/shell/components/shared-components-i18n";
import { defaultWidgetConfig, WIDGET_TYPE_OPTIONS } from "../WidgetConfigFields/widget-config-host-policy";
import { defaultWidgetPickerPort } from "./widget-picker-dependencies.hooks";
import type { WidgetPickerPort } from "@jini-ai/admin/shell/components/WidgetPickerDialog/widget-picker-port.hooks";
import type { WidgetAddControlProps, WidgetPickerDialogProps } from "./WidgetPickerDialog";

/** React's own hooks, injected into the cms picker hooks (they take them as required props). */
const REACT_HOOKS = { useQueryFetchCallback: useCallback, useEffect, useId, useRef, useState };

/** One picker binding: production uses the operator locale; tests inject their own locale hook. */
export function useWidgetPickerDialog(props: WidgetPickerDialogProps,
  { port = defaultWidgetPickerPort, useAdminLocaleHook = useAdminLocale }: {
    port?: WidgetPickerPort; useAdminLocaleHook?: typeof useAdminLocale;
  } = {},
) {
  return useJiniWidgetPickerDialog({ props, deps: { port, useAdminLocaleHook, useFetchQuery, ...REACT_HOOKS, describeApiError, sharedComponentsT, defaultWidgetConfig, WIDGET_TYPE_OPTIONS, widgetTypeLabel, translateWidgets } }, {});
}

export function useWidgetAddControl(props: WidgetAddControlProps,
  deps: { port?: WidgetPickerPort; locale?: string } = {},
) {
  const control = useJiniWidgetAddControl({ props, deps: { port: deps.port ?? defaultWidgetPickerPort, useAdminLocaleHook: () => deps.locale ?? DEFAULT_LOCALE, sharedComponentsT, describeApiError, useState } }, {});
  return withPlacementAdvice(control);
}

export function useWiredWidgetAddControl(props: WidgetAddControlProps) {
  const control = useJiniWidgetAddControl({ props, deps: { port: defaultWidgetPickerPort, useAdminLocaleHook: useAdminLocale, sharedComponentsT, describeApiError, useState } }, {});
  return withPlacementAdvice(control);
}

// A newly created widget already has tailored recovery instructions. Only an existing widget needs this line.
// A translated message stays as it is: this advice has no translations.
function withPlacementAdvice(control: ReturnType<typeof useJiniWidgetAddControl>) {
  if (control.error !== "failed to place widget") return control;
  return { ...control, error: "The editor could not insert the widget here. Choose another position." };
}

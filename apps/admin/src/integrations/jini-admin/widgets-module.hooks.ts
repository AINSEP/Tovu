import type { LazyTabView } from '@jini-ai/admin/core/react';
import { widgetsModuleUi } from './detail-controllers.hooks';
import type { HostModulePage } from './module-context';
import { createElement, useMemo, type ReactElement, type ComponentProps } from 'react';
import { widgets, useWidgetsOptions, type WidgetsReactOptions, type WidgetsSlots } from '@jini-ai/admin/widgets/react';
import type { AdminWidgetType as HostWidgetType } from '@jini-ai/admin/screens/widgets/api/widgets-api.types';
import type { UseAdminLocaleHook } from '@jini-ai/admin/react/kit';
import { WidgetConfigFields } from '../../components/WidgetConfigFields/WidgetConfigFields';
import { WIDGET_TYPE_OPTIONS, defaultWidgetConfig } from '../../components/WidgetConfigFields/widget-config-host-policy';
import { WidgetAddControl } from '../../components/WidgetPickerDialog/WidgetPickerDialog';
import { serverLabel } from '@jini-ai/admin/shell/lib/status-labels';
import { PublishSectionButton } from '../../features/publish-content/publish-section-button-binding';
import { slugRedirectPath } from '@jini-ai/admin/shell/lib/slug-redirect-path';
import { createWidgetsTranslator } from './widgets-ports';

/** Config fields use the shared-components dictionary in the module's locale. */
export function WidgetsConfigFieldsSlot(
  { useWidgetsOptionsHook = useWidgetsOptions, t: _screenTranslator, ...props }: ComponentProps<WidgetsSlots['ConfigFields']> & {
    useWidgetsOptionsHook?: () => Pick<ReturnType<typeof useWidgetsOptions>, 'locale'>;
  }, _optional: Record<string, never> = {},
): ReactElement {
  const { locale } = useWidgetsOptionsHook();
  return createElement(WidgetConfigFields, { ...props, widgetType: props.widgetType as HostWidgetType,
    useAdminLocaleHook: () => locale });
}

const widgetsHostDefaults: Pick<WidgetsReactOptions, 'slots' | 'widgetTypes' | 'defaultConfig'> = {
  slots: { ConfigFields: WidgetsConfigFieldsSlot, AddControl: WidgetAddControl },
  widgetTypes: WIDGET_TYPE_OPTIONS,
  // Jini's type vocabulary is open; the host owns the closed v1 config dispatcher/catalog.
  defaultConfig: type => defaultWidgetConfig({ widgetType: type as HostWidgetType }),
};

/** Compose live locale and retained host slots with stable lazy pages and controller identity.
 * @returns Widgets bindings; disposing the enclosing admin scope retires its API scope. O(1).
 */
export function createHostWidgetsModule({ useAdminLocaleHook }: { useAdminLocaleHook: UseAdminLocaleHook }, _optional: Record<string, never> = {}): ReturnType<typeof widgets<HostModulePage, LazyTabView>> {
  const feature = widgets({ ...widgetsHostDefaults, ui: widgetsModuleUi });
  const ScopeProvider = feature.react.Provider;
  // Locale refresh must not replace the factory/pages and discard an unsaved config or placement.
  function Provider({ admin, children }: Parameters<typeof ScopeProvider>[0]) {
    const locale = useAdminLocaleHook({}, {});
    const options = useMemo<WidgetsReactOptions>(() => ({ ...widgetsHostDefaults, locale,
      t: createWidgetsTranslator({ locale }), statusLabel: value => serverLabel({ value, locale }),
      slugRedirectPath: (base, requestedId, item) => slugRedirectPath({ base, requestedId, item }),
      headerActions: createElement(PublishSectionButton, { section: 'widgets' }),
    }), [locale]);
    return createElement(ScopeProvider, { admin, options, children });
  }
  return { ...feature, react: { ...feature.react, Provider } };
}

/** Retain each screen's own translated notice while the scope or lazy page is loading. */
export function WidgetsModuleLoading({ pageId, useAdminLocaleHook }: { pageId: 'library' | 'editor' | 'regions' | 'region'; useAdminLocaleHook: UseAdminLocaleHook }, _optional: Record<string, never> = {}): ReactElement {
  const locale = useAdminLocaleHook({}, {});
  const keys = { library: 'Loading widgets…', editor: 'Loading widget…', regions: 'Loading regions…', region: 'Loading region…' };
  return createElement('div', { className: 'notice' }, createWidgetsTranslator({ locale })(keys[pageId]));
}

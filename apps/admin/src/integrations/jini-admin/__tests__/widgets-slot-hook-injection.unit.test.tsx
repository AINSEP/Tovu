import { isValidElement, type ComponentProps } from 'react';
import { expect, expectTypeOf, it, vi } from 'vitest';
import type { useWidgetsOptions } from '@jini-ai/admin/widgets/react';
import { useFetchedOptions, useRecentEntriesConfig, useSocialLinksConfig } from '@jini-ai/admin/shell/components/WidgetConfigFields/WidgetConfigFields.hooks';
import { useHostAdminLocale } from '../../../hooks/admin-locale-dependencies.hooks';
import { WidgetConfigFields } from '../../../components/WidgetConfigFields/WidgetConfigFields';
import { WidgetsConfigFieldsSlot } from '../widgets-module.hooks';

it('WidgetsConfigFieldsSlot requires its options hook as a prop', () => {
  expectTypeOf<Pick<Parameters<typeof WidgetsConfigFieldsSlot>[0], 'useWidgetsOptionsHook'>>().toEqualTypeOf<{ useWidgetsOptionsHook: typeof useWidgetsOptions }>();
});

it('WidgetsConfigFieldsSlot uses its injected locale for shared copy and forwards the config inputs', () => {
  const useWidgetsOptionsHook = vi.fn<typeof useWidgetsOptions>(() => ({
    locale: 'es', t: key => key, widgetTypes: [], defaultConfig: () => ({}),
    slots: { ConfigFields: () => null, AddControl: () => null },
  }));
  const config = { body: 'unsaved text' };
  const onChange = vi.fn();
  const element = WidgetsConfigFieldsSlot({ widgetType: 'text', config, onChange, agentHandle: 'widget-text', t: key => key, useWidgetsOptionsHook });
  expect(element.type).toBe(WidgetConfigFields);
  if (!isValidElement<ComponentProps<typeof WidgetConfigFields>>(element)) throw new Error('Widgets config slot did not return the host field element');
  expect(element.props.t?.('Text')).toBe('Texto');
  expect(element.props.config).toBe(config);
  expect(element.props.onChange).toBe(onChange);
  expect(element.props.agentHandle).toBe('widget-text');
  expect(element.props.useAdminLocaleHook).toBe(useHostAdminLocale);
  expect(element.props.useFetchedOptions).toBe(useFetchedOptions);
  expect(element.props.useRecentEntriesConfigHook).toBe(useRecentEntriesConfig);
  expect(element.props.useSocialLinksConfigHook).toBe(useSocialLinksConfig);
  expect(element.props).not.toHaveProperty('useWidgetsOptionsHook');
  expect(useWidgetsOptionsHook).toHaveBeenCalledExactlyOnceWith({}, {});
});

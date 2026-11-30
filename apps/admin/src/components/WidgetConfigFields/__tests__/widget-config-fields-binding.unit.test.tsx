import { expect, it, vi } from 'vitest';
import { WidgetAddControl, WidgetPickerDialog, WidgetSelectionDialog } from '../../WidgetPickerDialog/WidgetPickerDialog';
import { BoundWidgetConfigFields, widgetConfigFieldsHooks } from '../widget-config-fields-binding';
import { WidgetConfigFields } from '../WidgetConfigFields';
import { useHostAdminLocale } from '../../../hooks/admin-locale-dependencies.hooks';
import { useFetchedOptions, useRecentEntriesConfig, useSocialLinksConfig } from '@jini-ai/admin/shell/components/WidgetConfigFields/WidgetConfigFields.hooks';

it('binds published hooks without consuming them and preserves field inputs and translator', () => {
  const config = { body: 'draft' };
  const onChange = vi.fn();
  const t = vi.fn((key: string) => key);
  const element = BoundWidgetConfigFields({ widgetType: 'text', config, onChange, agentHandle: 'picker', t });
  expect(element.type).toBe(WidgetConfigFields);
  expect(widgetConfigFieldsHooks).toEqual({ useAdminLocaleHook: useHostAdminLocale, useFetchedOptions,
    useRecentEntriesConfigHook: useRecentEntriesConfig, useSocialLinksConfigHook: useSocialLinksConfig });
  expect(element.props).toEqual({ ...widgetConfigFieldsHooks, widgetType: 'text', config, onChange, agentHandle: 'picker', t });
  expect(element.props.config).toBe(config);
  expect(element.props.onChange).toBe(onChange);
  expect(element.props.t).toBe(t);
});

it('supplies one stable bound fields component to all three widget picker entries', () => {
  const dialogProps = { widgetType: 'text' as const, onUseExisting: vi.fn(), onCreateNew: vi.fn(), onCancel: vi.fn() };
  const addProps = { triggerLabel: 'Add widget', onResolved: vi.fn() };
  const dialog = WidgetPickerDialog(dialogProps);
  const add = WidgetAddControl(addProps);
  const selection = WidgetSelectionDialog({ ...addProps, onCancel: vi.fn() });
  expect(dialog.props.kit.WidgetConfigFields).toBe(BoundWidgetConfigFields);
  expect(add.props.kit.WidgetConfigFields).toBe(BoundWidgetConfigFields);
  expect(selection.props.kit.WidgetConfigFields).toBe(BoundWidgetConfigFields);
  expect(WidgetPickerDialog(dialogProps).props.kit).toBe(dialog.props.kit);
});

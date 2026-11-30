import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState, type ComponentProps } from 'react';
import { afterEach, expect, expectTypeOf, it, vi } from 'vitest';
import type { UseAdminLocaleHook } from '@jini-ai/admin/react/kit';
import { WidgetConfigFields as CmsWidgetConfigFields } from '@jini-ai/cms/react/widgets/WidgetConfigFields/WidgetConfigFields';
import {
  useFetchedOptions, useRecentEntriesConfig, useSocialLinksConfig,
} from '@jini-ai/admin/shell/components/WidgetConfigFields/WidgetConfigFields.hooks';
import { WidgetConfigFields } from '../WidgetConfigFields';

afterEach(cleanup);

const hooks = {
  useAdminLocaleHook: vi.fn<UseAdminLocaleHook>(() => 'en'),
  useFetchedOptions,
  useRecentEntriesConfigHook: useRecentEntriesConfig,
  useSocialLinksConfigHook: useSocialLinksConfig,
};

it('requires every custom hook as a prop', () => {
  expectTypeOf<Pick<ComponentProps<typeof WidgetConfigFields>, keyof typeof hooks>>()
    .toEqualTypeOf<{
      useAdminLocaleHook: UseAdminLocaleHook;
      useFetchedOptions: typeof useFetchedOptions;
      useRecentEntriesConfigHook: typeof useRecentEntriesConfig;
      useSocialLinksConfigHook: typeof useSocialLinksConfig;
    }>();
});

it('uses the injected locale and forwards config, handle and hook identities to CMS fields', () => {
  const useAdminLocaleHook = vi.fn<UseAdminLocaleHook>(() => 'es');
  const config = { body: 'draft' };
  const onChange = vi.fn();
  const element = WidgetConfigFields({ ...hooks, useAdminLocaleHook,
    widgetType: 'text', config, onChange, agentHandle: 'footer-note' });
  expect(element.type).toBe(CmsWidgetConfigFields);
  expect(element.props.config).toBe(config);
  expect(element.props.onChange).toBe(onChange);
  expect(element.props.agentHandle).toBe('footer-note');
  expect(element.props.t('Text')).toBe('Texto');
  expect(element.props.useFetchedOptionsHook).toBe(useFetchedOptions);
  expect(element.props.useRecentEntriesConfigHook).toBe(useRecentEntriesConfig);
  expect(element.props.useSocialLinksConfigHook).toBe(useSocialLinksConfig);
  expect(element.props).not.toHaveProperty('useAdminLocaleHook');
  expect(element.props).not.toHaveProperty('useFetchedOptions');
  expect(useAdminLocaleHook).toHaveBeenCalledExactlyOnceWith({}, {});
});

it('refreshes injected locale without replacing the field or losing an edited draft', () => {
  let locale = 'en';
  const useAdminLocaleHook: UseAdminLocaleHook = () => locale;
  function Draft() {
    const [config, onChange] = useState<Record<string, unknown>>({ body: 'saved' });
    return <WidgetConfigFields {...hooks} useAdminLocaleHook={useAdminLocaleHook}
      widgetType="text" config={config} onChange={onChange} />;
  }
  const view = render(<Draft />);
  const body = screen.getByLabelText('Text');
  fireEvent.change(body, { target: { value: 'unsaved footer' } });
  locale = 'es';
  view.rerender(<Draft />);
  expect(screen.getByLabelText('Texto')).toBe(body);
  expect(body).toHaveValue('unsaved footer');
});

it('keeps an explicit translator ahead of the injected locale fallback', () => {
  const t = vi.fn((key: string) => `caller: ${key}`);
  const element = WidgetConfigFields({ ...hooks, useAdminLocaleHook: () => 'es',
    widgetType: 'text', config: {}, onChange: vi.fn(), t });
  expect(element.props.t).toBe(t);
  expect(element.props.t('Text')).toBe('caller: Text');
});

it('uses the injected social-links hook and its real editing actions', () => {
  const useSocialLinksConfigHook = vi.fn(useSocialLinksConfig);
  const config = { links: [] };
  const onChange = vi.fn();
  render(<WidgetConfigFields {...hooks} useSocialLinksConfigHook={useSocialLinksConfigHook}
    widgetType="social-links" config={config} onChange={onChange} />);
  expect(useSocialLinksConfigHook).toHaveBeenCalledWith({ config, onChange });
  fireEvent.click(screen.getByRole('button', { name: 'Add link' }));
  expect(onChange).toHaveBeenCalledWith({ links: [{ platform: '', url: '' }] });
});

it('uses the injected recent-entries hook and fetched-options hook', () => {
  const useRecentEntriesConfigHook = vi.fn(useRecentEntriesConfig);
  const useOptions: typeof useFetchedOptions = () => ({ items: null, error: null });
  const config = {};
  const onChange = vi.fn();
  render(<WidgetConfigFields {...hooks} useRecentEntriesConfigHook={useRecentEntriesConfigHook}
    useFetchedOptions={useOptions} widgetType="recent-entries" config={config} onChange={onChange} />);
  expect(useRecentEntriesConfigHook).toHaveBeenCalledWith({ config, onChange });
  expect(screen.getByLabelText('Max items')).toBeInTheDocument();
  expect(screen.getByLabelText('Collection')).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Sort'), { target: { value: 'newest' } });
  expect(onChange).toHaveBeenCalledWith({ sort: 'newest' });
});

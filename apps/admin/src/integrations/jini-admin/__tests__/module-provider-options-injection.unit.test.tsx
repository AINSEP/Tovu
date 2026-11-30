import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, expectTypeOf, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { UseAdminLocaleHook } from '@jini-ai/admin/react/kit';
import { RedirectsModuleProvider } from '../redirects-module.hooks';
import { FormsModuleProvider } from '../forms-module.hooks';
import { WidgetsModuleProvider } from '../widgets-module.hooks';
import { createHostAdminScope } from '../modules.hooks';

afterEach(cleanup);

it('options-consuming module providers require their locale hook as a prop', () => {
  expectTypeOf<Pick<Parameters<typeof RedirectsModuleProvider>[0], 'useAdminLocaleHook'>>().toEqualTypeOf<{ useAdminLocaleHook: UseAdminLocaleHook }>();
  expectTypeOf<Pick<Parameters<typeof FormsModuleProvider>[0], 'useAdminLocaleHook'>>().toEqualTypeOf<{ useAdminLocaleHook: UseAdminLocaleHook }>();
  expectTypeOf<Pick<Parameters<typeof WidgetsModuleProvider>[0], 'useAdminLocaleHook'>>().toEqualTypeOf<{ useAdminLocaleHook: UseAdminLocaleHook }>();
});

// These injected scopes expose live options without mounting a page or contacting any API.
const RedirectsScope: Parameters<typeof RedirectsModuleProvider>[0]['ScopeProvider'] = ({ options, children }) => <><output>{options?.locale}</output>{children}</>;
const FormsScope: Parameters<typeof FormsModuleProvider>[0]['ScopeProvider'] = ({ options, children }) => <><output>{options?.locale}</output>{children}</>;
const WidgetsScope: Parameters<typeof WidgetsModuleProvider>[0]['ScopeProvider'] = ({ options, children }) => <><output>{options?.locale}</output>{children}</>;
type LocaleProps = { admin: ReturnType<typeof createHostAdminScope>['admin']; useAdminLocaleHook: UseAdminLocaleHook; children: ReactNode };
const providers = [
  { name: 'RedirectsModuleProvider', node: (props: LocaleProps) => <RedirectsModuleProvider {...props} ScopeProvider={RedirectsScope} /> },
  { name: 'FormsModuleProvider', node: (props: LocaleProps) => <FormsModuleProvider {...props} ScopeProvider={FormsScope} /> },
  { name: 'WidgetsModuleProvider', node: (props: LocaleProps) => <WidgetsModuleProvider {...props} ScopeProvider={WidgetsScope} /> },
];

it.each(providers)('$name follows its injected locale and retains the mounted draft', ({ node }) => {
  let locale = 'en';
  const useAdminLocaleHook = vi.fn<UseAdminLocaleHook>(() => locale);
  const runtime = createHostAdminScope({ permissions: [], useAdminLocaleHook });
  try {
    const props = { admin: runtime.admin, useAdminLocaleHook, children: <input aria-label="draft" defaultValue="saved" /> };
    const view = render(node(props));
    const input = screen.getByRole('textbox', { name: 'draft' });
    fireEvent.change(input, { target: { value: 'unsaved' } });
    expect(screen.getByRole('status')).toHaveTextContent('en');
    locale = 'es';
    view.rerender(node(props));
    expect(screen.getByRole('status')).toHaveTextContent('es');
    expect(screen.getByRole('textbox', { name: 'draft' })).toBe(input);
    expect(input).toHaveValue('unsaved');
    expect(useAdminLocaleHook).toHaveBeenCalledWith({}, {});
  } finally { runtime.admin.dispose(); runtime.overlays.dispose(); }
});

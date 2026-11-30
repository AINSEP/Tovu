import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, expectTypeOf, it, vi } from 'vitest';
import type { UseAdminLocaleHook } from '@jini-ai/admin/react/kit';
import { CommentsModuleProvider } from '../comments-module.hooks';
import { SeoModuleProvider } from '../seo-module.hooks';
import { SecurityModuleProvider } from '../security-module.hooks';
import { createHostAdminScope } from '../modules.hooks';

afterEach(cleanup);

it('locale-consuming module providers require their locale hook as a prop', () => {
  expectTypeOf<Pick<Parameters<typeof CommentsModuleProvider>[0], 'useAdminLocaleHook'>>().toEqualTypeOf<{ useAdminLocaleHook: UseAdminLocaleHook }>();
  expectTypeOf<Pick<Parameters<typeof SeoModuleProvider>[0], 'useAdminLocaleHook'>>().toEqualTypeOf<{ useAdminLocaleHook: UseAdminLocaleHook }>();
  expectTypeOf<Pick<Parameters<typeof SecurityModuleProvider>[0], 'useAdminLocaleHook'>>().toEqualTypeOf<{ useAdminLocaleHook: UseAdminLocaleHook }>();
});

it('CommentsModuleProvider follows its injected locale and retains the mounted draft', () => {
  let locale = 'en';
  const useAdminLocaleHook = vi.fn<UseAdminLocaleHook>(() => locale);
  const ScopeProvider: Parameters<typeof CommentsModuleProvider>[0]['ScopeProvider'] = ({ t, children }) => <><output>{t?.('Comments')}</output>{children}</>;
  const runtime = createHostAdminScope({ permissions: [], useAdminLocaleHook });
  try {
    const node = () => <CommentsModuleProvider admin={runtime.admin} ScopeProvider={ScopeProvider} useAdminLocaleHook={useAdminLocaleHook}><input aria-label="draft" defaultValue="saved" /></CommentsModuleProvider>;
    const view = render(node());
    const input = screen.getByRole('textbox', { name: 'draft' });
    fireEvent.change(input, { target: { value: 'unsaved' } });
    expect(screen.getByRole('status')).toHaveTextContent('Comments');
    locale = 'es';
    view.rerender(node());
    expect(screen.getByRole('status')).toHaveTextContent('Comentarios');
    expect(screen.getByRole('textbox', { name: 'draft' })).toBe(input);
    expect(input).toHaveValue('unsaved');
    expect(useAdminLocaleHook).toHaveBeenCalledWith({}, {});
  } finally { runtime.admin.dispose(); runtime.overlays.dispose(); }
});

it('SeoModuleProvider follows its injected locale and retains the mounted draft', () => {
  let locale = 'en';
  const useAdminLocaleHook = vi.fn<UseAdminLocaleHook>(() => locale);
  const ScopeProvider: Parameters<typeof SeoModuleProvider>[0]['ScopeProvider'] = ({ options, children }) => <><output>{options?.t?.('Save settings')}</output>{children}</>;
  const runtime = createHostAdminScope({ permissions: [], useAdminLocaleHook });
  try {
    const node = () => <SeoModuleProvider admin={runtime.admin} ScopeProvider={ScopeProvider} useAdminLocaleHook={useAdminLocaleHook}><input aria-label="draft" defaultValue="saved" /></SeoModuleProvider>;
    const view = render(node());
    const input = screen.getByRole('textbox', { name: 'draft' });
    fireEvent.change(input, { target: { value: 'unsaved SEO' } });
    expect(screen.getByRole('status')).toHaveTextContent('Save settings');
    locale = 'es';
    view.rerender(node());
    expect(screen.getByRole('status')).toHaveTextContent('Guardar configuración');
    expect(screen.getByRole('textbox', { name: 'draft' })).toBe(input);
    expect(input).toHaveValue('unsaved SEO');
    expect(useAdminLocaleHook).toHaveBeenCalledWith({}, {});
  } finally { runtime.admin.dispose(); runtime.overlays.dispose(); }
});

it('SecurityModuleProvider follows its injected locale and retains the owner controls and draft', () => {
  let locale = 'en';
  const useAdminLocaleHook = vi.fn<UseAdminLocaleHook>(() => locale);
  const ownerPorts: Parameters<typeof SecurityModuleProvider>[0]['ownerPorts'] = {
    mfa: { status: vi.fn(), enroll: vi.fn(), confirm: vi.fn(), remove: vi.fn() },
    recovery: { status: vi.fn(), issue: vi.fn(), reset: vi.fn(), recover: vi.fn() },
    passkeys: { status: vi.fn(), enroll: vi.fn(), confirm: vi.fn(), remove: vi.fn() },
  };
  const ScopeProvider = vi.fn<Parameters<typeof SecurityModuleProvider>[0]['ScopeProvider']>(({ t, children }) => <><output>{t?.('rootKey')}</output>{children}</>);
  const runtime = createHostAdminScope({ permissions: [], useAdminLocaleHook });
  try {
    const node = () => <SecurityModuleProvider admin={runtime.admin} ScopeProvider={ScopeProvider} ownerPorts={ownerPorts} useAdminLocaleHook={useAdminLocaleHook}><input aria-label="draft" defaultValue="saved" /></SecurityModuleProvider>;
    const view = render(node());
    const input = screen.getByRole('textbox', { name: 'draft' });
    fireEvent.change(input, { target: { value: 'unsaved credential' } });
    expect(screen.getByRole('status')).toHaveTextContent('Site key');
    expect(ScopeProvider.mock.lastCall?.[0].ownerControls).toEqual(expect.objectContaining({ props: { locale: 'en', ports: ownerPorts } }));
    locale = 'es';
    view.rerender(node());
    expect(screen.getByRole('status')).toHaveTextContent('Clave del sitio');
    expect(ScopeProvider.mock.lastCall?.[0].ownerControls).toEqual(expect.objectContaining({ props: { locale: 'es', ports: ownerPorts } }));
    expect(screen.getByRole('textbox', { name: 'draft' })).toBe(input);
    expect(input).toHaveValue('unsaved credential');
    expect(useAdminLocaleHook).toHaveBeenCalledWith({}, {});
  } finally { runtime.admin.dispose(); runtime.overlays.dispose(); }
});

it.each(['comments', 'seo', 'security', 'redirects', 'forms', 'widgets'] as const)('%s factory binds the locale component without consuming its hook at construction', (name) => {
  let locale = 'en';
  const useAdminLocaleHook = vi.fn<UseAdminLocaleHook>(() => locale);
  const runtime = createHostAdminScope({ permissions: [], useAdminLocaleHook });
  try {
    const Provider = runtime.bindings[name]?.Provider;
    if (!Provider) throw new Error(`Host test scope is missing its ${name} Provider`);
    expect(useAdminLocaleHook).not.toHaveBeenCalled();
    const view = render(<Provider admin={runtime.admin}><input aria-label="draft" defaultValue="saved" /></Provider>);
    const input = screen.getByRole('textbox', { name: 'draft' });
    fireEvent.change(input, { target: { value: 'factory draft' } });
    locale = 'es';
    view.rerender(<Provider admin={runtime.admin}><input aria-label="draft" defaultValue="saved" /></Provider>);
    expect(runtime.bindings[name]?.Provider).toBe(Provider);
    expect(screen.getByRole('textbox', { name: 'draft' })).toBe(input);
    expect(input).toHaveValue('factory draft');
    expect(useAdminLocaleHook).toHaveBeenCalledWith({}, {});
  } finally { runtime.admin.dispose(); runtime.overlays.dispose(); }
});

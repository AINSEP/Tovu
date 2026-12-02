import { act, cleanup, render, renderHook, screen } from "@/__tests__/fetch-query-render";
import { lazy, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAdmin } from '@jini-ai/admin/core/module';
import { defineAdminModule, type ModulePageProps } from '@jini-ai/core/contracts/admin-module';
import type { LazyTabView } from '@jini-ai/admin/core/react';
import { createOverlayController } from '@jini-ai/admin/react/overlays';
import type { UseAdminLocaleHook } from "@jini-ai/admin/react/kit";
import { bindModuleLoading, createHostAdminScope, mediaPublishContribution, useAdminModules, useModulePanel, useModuleProviderContent } from '../modules.hooks';
import { AdminModulesContext, useHostMediaPicker } from '../module-context';
import { PublishSectionButton } from '../../../features/publish-content/publish-section-button-binding';

/**
 * The host bridge between Tovu's panel routes and Jini admin modules. `media-swap.unit.test.tsx`
 * drives the real media page through it end to end; this file pins the bridge's own branches:
 * the grant-change guard, scope disposal, the unavailable-page error, the loading states, and the
 * tab-path fallback a future module (one without a host mount override) takes.
 */

afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });

const useAdminLocaleHook: UseAdminLocaleHook = () => 'en';

type Runtime = NonNullable<ReturnType<typeof useAdminModules>>;

/** Another real module the host does not ship: proves the generic path. */
function reportsRuntime(): Runtime {
  const reports = defineAdminModule({ id: 'reports', pages: { overview: { path: '/reports', label: 'Reports', tabs: { daily: { label: 'Daily' }, weekly: { label: 'Weekly' } } } } });
  const admin = createAdmin({ modules: [reports], ports: {} });
  function Page(props: ModulePageProps<LazyTabView> & { params?: Readonly<Record<string, unknown>> }) {
    const { requestedTab, onTabChange, description } = props;
    return <div><p>{`${description.id} tab=${requestedTab ?? 'none'}`}</p><p>{`params=${'params' in props ? JSON.stringify(props.params) : 'absent'}`}</p><button type="button" onClick={() => onTabChange?.({ tab: 'weekly' })}>Weekly</button></div>;
  }
  const binding = {
    Provider: ({ children }: { children: ReactNode }) => <section aria-label="reports provider">{children}</section>,
    pages: { overview: { Page: lazy(async () => ({ default: Page })), tabs: {} } },
  };
  return { permissionKey: '[]', admin, bindings: { reports: binding } as unknown as Runtime['bindings'], picker: null as unknown as Runtime['picker'], overlays: createOverlayController({}) };
}

function withRuntime(runtime: Runtime | null) {
  return ({ children }: { children: ReactNode }) => <AdminModulesContext.Provider value={runtime}>{children}</AdminModulesContext.Provider>;
}

describe('createHostAdminScope', () => {
  it('describes the media library page, exposes the picker and keys the scope by its grants', () => {
    const scope = createHostAdminScope({ permissions: ['media.read'], useAdminLocaleHook });
    expect(scope.permissionKey).toBe('["media.read"]');
    expect(scope.admin.describe().pages.map((page) => [page.id, page.path])).toEqual([['media.library', '/media'], ['comments.queue', '/comments'], ['redirects.list', '/redirects'], ['seo.settings', '/seo'], ['widgets.library', '/widgets'], ['widgets.editor', '/widgets/:widgetId'], ['widgets.regions', '/widgets/regions'], ['widgets.region', '/widgets/regions/:regionKey'], ['forms.list', '/forms'], ['forms.editor', '/forms/:formId'], ['security.secrets', '/secrets']]);
    expect(typeof scope.picker.pick).toBe('function');
    expect(Object.keys(scope.bindings)).toEqual(['media', 'comments', 'redirects', 'seo', 'widgets', 'forms', 'security']);
    expect(Object.keys(scope.bindings.media!.pages)).toEqual(['library']);
    expect(Object.keys(scope.bindings.comments!.pages)).toEqual(['queue']);
    expect(Object.keys(scope.bindings.redirects!.pages)).toEqual(['list']);
    expect(Object.keys(scope.bindings.seo!.pages)).toEqual(['settings']);
    expect(Object.keys(scope.bindings.seo!.pages.settings!.tabs)).toEqual(['defaults', 'sitemap', 'entries']);
    expect(Object.keys(scope.bindings.widgets!.pages)).toEqual(['library', 'editor', 'regions', 'region']);
    expect(Object.keys(scope.bindings.forms!.pages)).toEqual(['list', 'editor']);
    expect(Object.keys(scope.bindings.forms!.pages.editor!.tabs)).toEqual(['fields', 'submissions']);
    scope.admin.dispose(); scope.overlays.dispose();
  });
});

describe('useAdminModules', () => {
  it('builds a scope after mount, hides it while grants change, and disposes the replaced scope', async () => {
    let permissions: readonly string[] = ['media.read'];
    const { result, rerender, unmount } = renderHook(() => useAdminModules({ permissions, useAdminLocaleHook }));
    const first = result.current!;
    expect(first.permissionKey).toBe('["media.read"]');
    const firstAdminDispose = vi.spyOn(first.admin, 'dispose');
    const firstOverlaysDispose = vi.spyOn(first.overlays, 'dispose');

    // Same grants in a new array: same key, same scope, nothing disposed.
    permissions = ['media.read'];
    rerender();
    expect(result.current).toBe(first);
    expect(firstAdminDispose).not.toHaveBeenCalled();

    permissions = ['media.read', 'media.providers'];
    rerender();
    const second = result.current!;
    expect(second).not.toBe(first);
    expect(second.permissionKey).toBe('["media.read","media.providers"]');
    expect(firstAdminDispose).toHaveBeenCalledOnce();
    expect(firstOverlaysDispose).toHaveBeenCalledOnce();

    const secondDispose = vi.spyOn(second.admin, 'dispose');
    unmount();
    expect(secondDispose).toHaveBeenCalledOnce();
  });

  it('never returns a scope built for different grants than the current render', () => {
    let permissions: readonly string[] = [];
    const seen: (string | null)[] = [];
    const { rerender } = renderHook(() => { const runtime = useAdminModules({ permissions, useAdminLocaleHook }); seen.push(runtime?.permissionKey ?? null); });
    permissions = ['*'];
    rerender();
    // Each non-null scope seen matches the grants of the render that returned it.
    expect(seen[0]).toBeNull();
    expect(seen).toContain('[]');
    const firstStar = seen.indexOf('["*"]');
    expect(firstStar).toBeGreaterThan(seen.indexOf('[]'));
    const between = seen.slice(seen.lastIndexOf('[]') + 1, firstStar);
    expect(between.length).toBeGreaterThan(0);
    expect(between.every((key) => key === null)).toBe(true);
  });
});

describe('useHostMediaPicker', () => {
  it('is null outside an admin scope and the scope picker inside one', () => {
    expect(renderHook(() => useHostMediaPicker()).result.current).toBeNull();
    const scope = createHostAdminScope({ permissions: ['*'], useAdminLocaleHook });
    const { result } = renderHook(() => useHostMediaPicker(), { wrapper: withRuntime(scope) });
    expect(result.current).toBe(scope.picker);
    scope.admin.dispose(); scope.overlays.dispose();
  });
});

describe('useModulePanel', () => {
  const route = (query = '') => ({ view: null, params: {}, query: new URLSearchParams(query) });

  it('renders a loading status before the scope exists', () => {
    const { result } = renderHook(() => useModulePanel({ moduleId: 'media', pageId: 'library', route: route() }));
    render(<>{result.current.content}</>);
    expect(screen.getByRole('status')).toHaveTextContent('Loading admin modules…');
  });

  it.each([
    ['an unknown module', 'billing', 'overview'],
    ['an unknown page of a bound module', 'reports', 'missing'],
  ])('throws for %s', (_label, moduleId, pageId) => {
    expect(() => renderHook(() => useModulePanel({ moduleId, pageId, route: route() }), { wrapper: withRuntime(reportsRuntime()) }))
      .toThrow(`Admin module page unavailable: ${moduleId}.${pageId} has no bound page or is not described by the host admin scope; check the module and page ids`);
  });

  it('throws when a binding exists but the scope does not describe the page', () => {
    const runtime = reportsRuntime();
    const hidden = { ...runtime, admin: createAdmin({ modules: [], ports: {} }) };
    expect(() => renderHook(() => useModulePanel({ moduleId: 'reports', pageId: 'overview', route: route() }), { wrapper: withRuntime(hidden) }))
      .toThrow('Admin module page unavailable: reports.overview has no bound page or is not described by the host admin scope; check the module and page ids');
  });

  it('mounts the page inside its provider and contributions, passing the requested tab', async () => {
    const runtime = reportsRuntime();
    const { result } = renderHook(() => useModulePanel({ moduleId: 'reports', pageId: 'overview', route: route('tab=daily'), contributions: <button type="button">Extra</button> }), { wrapper: withRuntime(runtime) });
    render(<>{result.current.content}</>);
    const page = await screen.findByText('reports.overview tab=daily');
    const provider = screen.getByRole('region', { name: 'reports provider' });
    expect(provider).toContainElement(page);
    expect(provider).toContainElement(screen.getByRole('button', { name: 'Extra' }));
  });

  it('shows the media loading fallback while the page module loads, and no requested tab when absent', async () => {
    const runtime = reportsRuntime();
    const { result } = renderHook(() => useModulePanel({ moduleId: 'reports', pageId: 'overview', route: route() }), { wrapper: withRuntime(runtime) });
    render(<>{result.current.content}</>);
    expect(screen.getByRole('status')).toHaveTextContent('Loading media…');
    expect(await screen.findByText('reports.overview tab=none')).toBeInTheDocument();
  });

  it('renders the caller loading content before the scope exists', () => {
    const { result } = renderHook(() => useModulePanel({ moduleId: 'reports', pageId: 'overview', route: route() }, { loadingContent: <p role="status">Loading reports…</p> }));
    render(<>{result.current.content}</>);
    expect(screen.getByRole('status')).toHaveTextContent('Loading reports…');
  });

  it('renders the caller loading content while the page module loads', async () => {
    const { result } = renderHook(() => useModulePanel({ moduleId: 'reports', pageId: 'overview', route: route() }, { loadingContent: <p role="status">Loading reports…</p> }), { wrapper: withRuntime(reportsRuntime()) });
    render(<>{result.current.content}</>);
    expect(screen.getByRole('status')).toHaveTextContent('Loading reports…');
    expect(await screen.findByText('reports.overview tab=none')).toBeInTheDocument();
  });

  it('passes route params to the page when given', async () => {
    const { result } = renderHook(() => useModulePanel({ moduleId: 'reports', pageId: 'overview', route: route(), params: { reportId: 'r1' } }), { wrapper: withRuntime(reportsRuntime()) });
    render(<>{result.current.content}</>);
    expect(await screen.findByText('params={"reportId":"r1"}')).toBeInTheDocument();
  });

  it('omits the params prop entirely when none are given', async () => {
    const { result } = renderHook(() => useModulePanel({ moduleId: 'reports', pageId: 'overview', route: route() }), { wrapper: withRuntime(reportsRuntime()) });
    render(<>{result.current.content}</>);
    expect(await screen.findByText('params=absent')).toBeInTheDocument();
  });

  it('navigates a tab change to the module page path, keeping other query values and history length', async () => {
    window.history.replaceState(null, '', '/admin/reports?tab=daily&from=nav');
    const runtime = reportsRuntime();
    const { result } = renderHook(() => useModulePanel({ moduleId: 'reports', pageId: 'overview', route: route('tab=daily&from=nav') }), { wrapper: withRuntime(runtime) });
    render(<>{result.current.content}</>);
    const weekly = await screen.findByRole('button', { name: 'Weekly' });
    const length = window.history.length;
    act(() => weekly.click());
    expect(window.location.pathname).toBe('/admin/reports');
    expect(new URLSearchParams(window.location.search).get('tab')).toBe('weekly');
    expect(new URLSearchParams(window.location.search).get('from')).toBe('nav');
    expect(window.history.length).toBe(length);
  });
});

describe('useModuleProviderContent', () => {
  it('provides the scope and mounts its overlay host only when a scope exists', async () => {
    const scope = createHostAdminScope({ permissions: ['*'], useAdminLocaleHook });
    function Probe() { return <p>{useHostMediaPicker() === scope.picker ? 'picker from scope' : 'no picker'}</p>; }
    const withScope = renderHook(() => useModuleProviderContent({ runtime: scope, children: <Probe /> }));
    const { container, unmount } = render(<>{withScope.result.current}</>);
    expect(screen.getByText('picker from scope')).toBeInTheDocument();
    act(() => { void scope.overlays.open({ render: () => <p>overlay body</p> }); });
    const host = container.querySelector('[data-jini-part="admin.overlays"]');
    expect(host).not.toBeNull();
    expect(host).toContainElement(await screen.findByText('overlay body'));
    unmount();
    scope.admin.dispose(); scope.overlays.dispose();

    const without = renderHook(() => useModuleProviderContent({ runtime: null, children: <Probe /> }));
    const bare = render(<>{without.result.current}</>);
    expect(screen.getByText('no picker')).toBeInTheDocument();
    expect(bare.container.querySelector('[data-jini-part="admin.overlays"]')).toBeNull();
  });
});

describe('mediaPublishContribution', () => {
  it('is the host publish button for the media section', () => {
    expect(mediaPublishContribution.type).toBe(PublishSectionButton);
    expect(mediaPublishContribution.props).toEqual({ section: 'media' });
  });
});

it('keeps the same loading component mounted for the same locale source and rebinds when it changes', () => {
  function Loading({ useAdminLocaleHook: useLocale }: { useAdminLocaleHook: UseAdminLocaleHook }) {
    return <p role="status">{useLocale({}, {}) === 'es' ? 'Cargando informes…' : 'Loading reports…'}</p>;
  }
  const useEnglish: UseAdminLocaleHook = () => 'en';
  const useSpanish: UseAdminLocaleHook = () => 'es';
  const English = bindModuleLoading({ Loading, useAdminLocaleHook: useEnglish });
  const { rerender } = render(<English />);
  const initialStatus = screen.getByRole('status');
  expect(initialStatus).toHaveTextContent('Loading reports…');

  const ReboundEnglish = bindModuleLoading({ Loading, useAdminLocaleHook: useEnglish });
  rerender(<ReboundEnglish />);
  expect(screen.getByRole('status')).toBe(initialStatus);

  const Spanish = bindModuleLoading({ Loading, useAdminLocaleHook: useSpanish });
  rerender(<Spanish />);
  expect(screen.getByRole('status')).toHaveTextContent('Cargando informes…');
});

it('rebuilds a scope when grants become known even if the permission list has not changed', () => {
  const permissions: readonly string[] = ['admin.security.site-key.manage'];
  const { result, rerender } = renderHook(({ grantsReady }) => useAdminModules({
    permissions, useAdminLocaleHook, grantsReady,
  }), { initialProps: { grantsReady: false } });
  const loading = result.current;
  expect(loading?.permissionKey).toBe('{"permissions":["admin.security.site-key.manage"],"grantsReady":false}');
  rerender({ grantsReady: true });
  expect(result.current).not.toBe(loading);
  expect(result.current?.permissionKey).toBe('["admin.security.site-key.manage"]');
});

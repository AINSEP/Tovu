import { createElement, Suspense, useContext, type ReactNode } from 'react';
import { navigate } from '@jini-ai/admin/shell/lib/router';
import type { PanelRouteContext } from '../../panel-contracts';
import { AdminModulesContext, type Runtime } from './module-context';

export interface ModulePanelProps { moduleId: string; pageId: string; route: PanelRouteContext; contributions?: ReactNode; params?: Readonly<Record<string, unknown>> }
// Tovu mounts Jini Media beside the legacy page until parity sign-off. The package still
// describes `/media`, so tab changes must use the host mount or they switch renderers.
const MODULE_PAGE_PATHS: Readonly<Record<string, string>> = { 'media.library': '/media/new', 'security.secrets': '/access-tokens' };
// Host tab ids that differ from the package's: links and bookmarks keep `?tab=site-key`.
const MODULE_TAB_ALIASES: Readonly<Record<string, Readonly<Record<string, string>>>> = { 'security.secrets': { 'site-key': 'root-key' } };
/** Host tab id → package tab id (inward), or package → host (outward). */
function aliasTab({ pageId, tab, outward }: { pageId: string; tab: string; outward: boolean }, _optional = {}) {
  const aliases = Object.entries(MODULE_TAB_ALIASES[pageId] ?? {});
  return aliases.find(([host, pkg]) => (outward ? pkg : host) === tab)?.[outward ? 0 : 1] ?? tab;
}
// why: these lists subscribe to the refresh bus themselves, so the events port on top of that read
// each list twice per change. Editors learn of changes only through the port and keep it.
const SELF_REFRESHING_PAGES: Readonly<Record<string, string>> = {
  'comments.queue': 'commentsEvents', 'redirects.list': 'redirectsEvents', 'forms.list': 'formsEvents',
  'widgets.library': 'widgetsEvents', 'widgets.regions': 'widgetsEvents',
};
const pageAdmins = new WeakMap<Runtime['admin'], Map<string, Runtime['admin']>>();

/** The scope's admin with `portKey` left out of the ports it hands a page. Bound once per scope and
 * page: a new ports object on every render would resubscribe and reread. */
function withoutPort({ admin, portKey }: { admin: Runtime['admin']; portKey: string }, _optional = {}): Runtime['admin'] {
  const byKey = pageAdmins.get(admin) ?? new Map<string, Runtime['admin']>();
  pageAdmins.set(admin, byKey);
  const bound = byKey.get(portKey);
  if (bound) return bound;
  const scopes = new WeakMap<object, unknown>();
  const scope = ((required: Parameters<Runtime['admin']['scope']>[0]) => {
    const ports = admin.scope(required) as unknown as Record<string, unknown>;
    const narrowed = scopes.get(ports) ?? Object.fromEntries(Object.entries(ports).filter(([key]) => key !== portKey));
    scopes.set(ports, narrowed);
    return narrowed;
  }) as unknown as Runtime['admin']['scope'];
  const narrowedAdmin = { ...admin, scope };
  byKey.set(portKey, narrowedAdmin);
  return narrowedAdmin;
}

function adminForPage({ admin, pageId }: { admin: Runtime['admin']; pageId: string }, _optional = {}): Runtime['admin'] {
  const portKey = SELF_REFRESHING_PAGES[pageId];
  return portKey ? withoutPort({ admin, portKey }) : admin;
}

/** A page needs both its React binding and the scope's description (path, tabs). */
function resolveModulePage({ runtime, moduleId, pageId }: { runtime: Runtime; moduleId: string; pageId: string }) {
  const binding = runtime.bindings[moduleId];
  const description = runtime.admin.describe().pages.find(page => page.id === `${moduleId}.${pageId}`);
  const view = binding?.pages[pageId];
  if (!view || !description) throw new Error(`Admin module page unavailable: ${moduleId}.${pageId} has no bound page or is not described by the host admin scope; check the module and page ids`);
  return { binding, view, description };
}
export function useModulePanel(props: ModulePanelProps, { loadingContent }: { loadingContent?: ReactNode } = {}) {
  const runtime = useContext(AdminModulesContext);
  if (!runtime) return { content: loadingContent ?? createElement('p', { role: 'status' }, 'Loading admin modules…') };
  const { binding, view, description } = resolveModulePage({ runtime, moduleId: props.moduleId, pageId: props.pageId });
  const onTabChange = ({ tab }: { tab: string }) => {
    const query = new URLSearchParams(props.route.query); query.set('tab', aliasTab({ pageId: description.id, tab, outward: true }));
    navigate({ routePath: `${MODULE_PAGE_PATHS[description.id] ?? description.path}?${query}` }, { replace: true });
  };
  return { content: createElement(binding.Provider, { admin: adminForPage({ admin: runtime.admin, pageId: description.id }), children:
    createElement(Suspense, { fallback: loadingContent ?? createElement('p', { role: 'status' }, 'Loading media…') },
      props.contributions, createElement(view.Page, { tabs: view.tabs, description, requestedTab: requestedTab({ pageId: description.id, query: props.route.query }), onTabChange, ...(props.params === undefined ? {} : { params: props.params }) })) }) };
}
function requestedTab({ pageId, query }: { pageId: string; query: URLSearchParams }, _optional = {}) {
  const tab = query.get('tab');
  return tab === null ? undefined : aliasTab({ pageId, tab, outward: false });
}

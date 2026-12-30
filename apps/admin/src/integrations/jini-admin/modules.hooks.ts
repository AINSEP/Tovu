import { reactModuleUi } from '@jini-ai/admin/core/react';
import type { UseAdminLocaleHook } from '@jini-ai/admin/react/kit';
import { createElement, useContext, useEffect, useState, Suspense, type ComponentType, type ReactNode } from 'react';
import { createAdmin } from '@jini-ai/admin/core/module';
import { defineAdminModule } from '@jini-ai/core/contracts/admin-module';
import { media } from '@jini-ai/admin/media/react';
import { mediaPickerToken } from '@jini-ai/admin/contracts/media-picker';
import { createOverlayController, OverlayHost } from '@jini-ai/admin/react/overlays';
import { PublishSectionButton } from '../../features/publish-content/publish-section-button-binding';
import { embedPolicy } from './embed-policy-ports';
import { mediaApi, mediaEvents, createMediaProvidersPort, mediaSessionGrants } from './media-ports';
import { commentsHostPorts, commentsSessionGrants, type CommentsHostPorts } from './comments-ports';
import { createHostCommentsModule } from './comments-module.hooks';
import { redirectsHostPorts, redirectsSessionGrants, type RedirectsHostPorts } from './redirects-ports';
import { createHostRedirectsModule } from './redirects-module.hooks';
import { seoHostPorts, seoSessionGrants, type SeoHostPorts } from './seo-ports';
import { createHostSeoModule } from './seo-module.hooks';
import { widgetsHostPorts, type WidgetsHostPorts } from './widgets-ports';
import { createHostWidgetsModule } from './widgets-module.hooks';
import { formsHostPorts, formsSessionGrants, type FormsHostPorts } from './forms-ports';
import { createHostFormsModule } from './forms-module.hooks';
import { securityHostPorts, securitySessionGrants, type SecurityHostPorts } from './security-ports';
import { createHostSecurityModule, type SecurityOwnerPorts } from './security-module.hooks';
import { navigate } from '@jini-ai/admin/shell/lib/router';
import type { PanelRouteContext } from '../../panel-contracts';
import { AdminModulesContext, type Runtime } from './module-context';

const pickerConsumer = defineAdminModule({ id: 'host-editors', requires: { mediaPicker: mediaPickerToken }, pages: {} });
type HostAdminScopeOptions = {
  commentsPorts?: CommentsHostPorts; redirectsPorts?: RedirectsHostPorts; seoPorts?: SeoHostPorts;
  widgetsPorts?: WidgetsHostPorts; formsPorts?: FormsHostPorts; securityPorts?: SecurityHostPorts;
  securityOwnerPorts?: SecurityOwnerPorts; grantsReady?: boolean;
};

function resolveDomainPorts(
  { commentsPorts = commentsHostPorts, redirectsPorts = redirectsHostPorts, seoPorts = seoHostPorts, widgetsPorts = widgetsHostPorts, formsPorts = formsHostPorts }: HostAdminScopeOptions,
  _optional = {},
) {
  return { ...commentsPorts, ...redirectsPorts, ...seoPorts, ...widgetsPorts, ...formsPorts };
}

/** Compose the host modules and their ports; the locale hook is required, domain ports are DI seams.
 * @returns A grant-keyed scope and bindings; callers dispose its admin and overlays on retirement.
 * @throws AdminConfigError if module/port composition is invalid.
 * `grantsReady: false` means the session's permissions are not known yet (D6), as opposed to known and empty.
 * @example createHostAdminScope({ permissions: ['*'], useAdminLocaleHook: useHostAdminLocale })
 */
export function createHostAdminScope(
  { permissions, useAdminLocaleHook }: { permissions: readonly string[]; useAdminLocaleHook: UseAdminLocaleHook }, options: HostAdminScopeOptions = {},
): Runtime {
  const { securityPorts = securityHostPorts, securityOwnerPorts, grantsReady = true } = options;
  const domainPorts = resolveDomainPorts(options);
  const overlays = createOverlayController({});
  const feature = media({ ui: reactModuleUi, overlays }, { headerActions: mediaPublishContribution });
  const commentsFeature = createHostCommentsModule({ useAdminLocaleHook });
  const redirectsFeature = createHostRedirectsModule({ useAdminLocaleHook });
  const seoFeature = createHostSeoModule({ useAdminLocaleHook });
  const widgetsFeature = createHostWidgetsModule({ useAdminLocaleHook });
  const formsFeature = createHostFormsModule({ useAdminLocaleHook });
  const securityFeature = createHostSecurityModule({ useAdminLocaleHook }, securityOwnerPorts ? { ownerPorts: securityOwnerPorts } : {});
  // Scope membership uses object identity: host Provider wrappers are copies of the bound modules.
  const admin = createAdmin({ modules: [feature.react.module, commentsFeature.react.module, redirectsFeature.react.module, seoFeature.react.module, widgetsFeature.react.module, formsFeature.react.module, securityFeature.react.module, pickerConsumer], ports: { mediaApi, embedPolicy, mediaEvents, mediaProviders: createMediaProvidersPort({}), ...domainPorts, ...securityPorts } }, { permissions: [...mediaSessionGrants({ permissions }), ...commentsSessionGrants({ permissions }), ...redirectsSessionGrants({ permissions }), ...seoSessionGrants({ permissions }), ...formsSessionGrants({ permissions }), ...securitySessionGrants({ permissions }, { grantsReady })] });
  return { permissionKey: scopeKey({ permissions, grantsReady }), admin, overlays, picker: admin.scope({ module: pickerConsumer }).mediaPicker, bindings: { media: feature.react, comments: commentsFeature.react, redirects: redirectsFeature.react, seo: seoFeature.react, widgets: widgetsFeature.react, forms: formsFeature.react, security: securityFeature.react } };
}
/** Unresolved and resolved-to-nothing grants are different scopes (D6). A ready scope keeps its
 * plain grant-list key, so only the loading state gets a distinct one. */
function scopeKey({ permissions, grantsReady }: { permissions: readonly string[]; grantsReady: boolean }) {
  return grantsReady ? JSON.stringify(permissions) : JSON.stringify({ permissions, grantsReady });
}
export function useAdminModules({ permissions, useAdminLocaleHook, grantsReady = true }: { permissions: readonly string[]; useAdminLocaleHook: UseAdminLocaleHook; grantsReady?: boolean }, _optional: Record<string, never> = {}) {
  const [runtime, setRuntime] = useState<Runtime | null>(null);
  const key = scopeKey({ permissions, grantsReady });
  useEffect(() => {
    // One injected locale hook for the whole scope; a different hook builds a new scope.
    const current = createHostAdminScope({ permissions, useAdminLocaleHook }, { grantsReady });
    setRuntime(current);
    return () => { current.admin.dispose(); current.overlays.dispose(); };
  }, [key, useAdminLocaleHook, grantsReady]);
  // During grant changes the old scope must not render with stale affordances.
  return runtime?.permissionKey === key ? runtime : null;
}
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
type LocaleProp = { useAdminLocaleHook: UseAdminLocaleHook };

// why: a loading view built inline would be a new component type on every render, remounting the
// notice each time the panel re-rendered while its scope loads. One bound component per (view, hook)
// pair keeps the identity stable for as long as the same hook is injected.
const boundLoadings = new WeakMap<object, WeakMap<UseAdminLocaleHook, unknown>>();

export function bindModuleLoading<P extends LocaleProp>(
  { Loading, useAdminLocaleHook }: { Loading: ComponentType<P>; useAdminLocaleHook: UseAdminLocaleHook },
  _optional: Record<string, never> = {},
): ComponentType<Omit<P, 'useAdminLocaleHook'>> {
  let byHook = boundLoadings.get(Loading);
  if (byHook === undefined) {
    byHook = new WeakMap();
    boundLoadings.set(Loading, byHook);
  }
  const cached = byHook.get(useAdminLocaleHook);
  if (cached !== undefined) return cached as ComponentType<Omit<P, 'useAdminLocaleHook'>>;
  const Bound = (props: Omit<P, 'useAdminLocaleHook'>) => createElement(Loading, { ...props, useAdminLocaleHook } as unknown as P);
  byHook.set(useAdminLocaleHook, Bound);
  return Bound;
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
// Host-owned contribution keeps publish behavior out of the reusable media module.
export const mediaPublishContribution = createElement(PublishSectionButton, { section: 'media' });
export function useModuleProviderContent({ runtime, children }: { runtime: Runtime | null; children: ReactNode }, _optional: Record<string, never> = {}) {
  return createElement(AdminModulesContext.Provider, { value: runtime }, children,
    runtime ? createElement(OverlayHost, { controller: runtime.overlays }) : null);
}

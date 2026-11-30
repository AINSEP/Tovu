import { reactModuleUi, type LazyTabView } from '@jini-ai/admin/core/react';
import type { HostModulePage } from './module-context';
import { createElement, useMemo, type ReactElement, type ComponentType } from 'react';
import { redirects, type RedirectsReactOptions } from '@jini-ai/admin/redirects/react';
import type { UseAdminLocaleHook } from '@jini-ai/admin/react/kit';
import { deleteRedirectBody, importRulesLabel } from '@jini-ai/admin/screens/redirects/redirects-i18n';
import { PublishSectionButton } from '../../features/publish-content/publish-section-button-binding';
import { createRedirectsTranslator } from './redirects-ports';

type RedirectsFeature = ReturnType<typeof redirects<HostModulePage, LazyTabView>>;
type RedirectsScopeProvider = RedirectsFeature['react']['Provider'];

// The host Provider wraps the package Provider, so its element type is host-owned.
type HostRedirectsModule = Omit<ReturnType<typeof redirects<HostModulePage, LazyTabView>>, 'react'> & {
  react: Omit<ReturnType<typeof redirects<HostModulePage, LazyTabView>>['react'], 'Provider'> & {
    Provider: ComponentType<Parameters<ReturnType<typeof redirects<HostModulePage, LazyTabView>>['react']['Provider']>[0]>;
    loadingContent: ReactElement;
  };
};

/** Compose live host localization and markup slots without rebuilding the module scope.
 * @returns Stable Provider/page bindings; locale refreshes preserve drafts and lazy-hit state.
 * @example createHostRedirectsModule({ useAdminLocaleHook });
 */
export function createHostRedirectsModule({ useAdminLocaleHook }: { useAdminLocaleHook: UseAdminLocaleHook }, _optional: Record<string, never> = {}): HostRedirectsModule {
  const feature = redirects({ ui: reactModuleUi });
  // Resolve locale once for this screen, not independently for each row's hit-count cell.
  function Provider(props: Parameters<RedirectsScopeProvider>[0]) {
    return createElement(RedirectsModuleProvider, { ...props, ScopeProvider: feature.react.Provider, useAdminLocaleHook });
  }
  return { ...feature, react: { ...feature.react, Provider, loadingContent: createElement(RedirectsModuleLoading, { useAdminLocaleHook }) } };
}

/** Inject locale at the consuming component while the factory keeps a stable scope binding. */
export function RedirectsModuleProvider({ admin, children, ScopeProvider, useAdminLocaleHook }: Parameters<RedirectsScopeProvider>[0] & { ScopeProvider: RedirectsScopeProvider; useAdminLocaleHook: UseAdminLocaleHook }): ReactElement {
  const locale = useAdminLocaleHook({}, {});
  const options = useMemo<RedirectsReactOptions>(() => ({
    locale,
    t: createRedirectsTranslator({ locale }),
    headerActions: createElement(PublishSectionButton, { section: 'redirects' }),
    slots: { renderMessage: ({ key, vars, shapeCode }) => key === 'importRulesLabel'
      ? importRulesLabel({ locale: locale }, { _shapeCode: shapeCode })
      : deleteRedirectBody({ locale: locale, fromPattern: String(vars?.fromPattern) }) },
  }), [locale]);
  return createElement(ScopeProvider, { admin, options, children });
}

/** Keep the original translated notice during host-scope and lazy-page loading. */
export function RedirectsModuleLoading({ useAdminLocaleHook }: { useAdminLocaleHook: UseAdminLocaleHook }): ReactElement {
  const locale = useAdminLocaleHook({}, {});
  return createElement('div', { className: 'notice' }, createRedirectsTranslator({ locale })('Loading redirects…'));
}

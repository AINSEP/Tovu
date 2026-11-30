import { reactModuleUi, type LazyTabView } from '@jini-ai/admin/core/react';
import type { HostModulePage } from './module-context';
import { createElement, useMemo, type ReactElement } from 'react';
import { forms, type FormsReactOptions } from '@jini-ai/admin/forms/react';
import type { UseAdminLocaleHook } from '@jini-ai/admin/react/kit';
import { RecipientLabel } from '../../components/status-labels';
import { PublishSectionButton } from '../../features/publish-content/publish-section-button-binding';
import { createFormsTranslator } from './forms-ports';

type FormsFeature = ReturnType<typeof forms<HostModulePage, LazyTabView>>;
type FormsScopeProvider = FormsFeature['react']['Provider'];

/** Compose live localization and host slots without remounting the package editor draft. */
export function createHostFormsModule({ useAdminLocaleHook }: { useAdminLocaleHook: UseAdminLocaleHook }, _optional: Record<string, never> = {}): ReturnType<typeof forms<HostModulePage, LazyTabView>> {
  const feature = forms({ ui: reactModuleUi });
  // Component identity belongs to the scope lifetime; locale changes update options in place.
  function Provider(props: Parameters<FormsScopeProvider>[0]) {
    return createElement(FormsModuleProvider, { ...props, ScopeProvider: feature.react.Provider, useAdminLocaleHook });
  }
  return { ...feature, react: { ...feature.react, Provider } };
}

/** Required hook props keep locale ownership visible without rebuilding the form editor. */
export function FormsModuleProvider({ admin, children, ScopeProvider, useAdminLocaleHook }: Parameters<FormsScopeProvider>[0] & { ScopeProvider: FormsScopeProvider; useAdminLocaleHook: UseAdminLocaleHook }): ReactElement {
  const locale = useAdminLocaleHook({}, {});
  const options = useMemo<FormsReactOptions>(() => ({ locale, t: createFormsTranslator({ locale }),
    headerActions: createElement(PublishSectionButton, { section: 'forms' }), slots: { RecipientLabel } }), [locale]);
  return createElement(ScopeProvider, { admin, options, children });
}

/** Keep the original list/editor notice while the host scope or lazy page loads. */
export function FormsModuleLoading({ editor = false, useAdminLocaleHook }: { editor?: boolean; useAdminLocaleHook: UseAdminLocaleHook }): ReactElement {
  const locale = useAdminLocaleHook({}, {});
  return createElement('div', { className: 'notice' }, createFormsTranslator({ locale })(editor ? 'Loading form…' : 'Loading forms…'));
}

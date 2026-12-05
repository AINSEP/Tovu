/** Keep measurement assertions pointed at the real package hooks and the shipped host mount. */
import { useRedirects, useHitCountCell } from '@jini-ai/admin/redirects/react';
import type { AdminRedirect } from '@jini-ai/admin/redirects';
import { useHostAdminLocale } from '../hooks/admin-locale-dependencies.hooks';
import { Redirects as HostRedirects } from '@jini-ai/admin/screens/redirects';
import { useAdminModules, useModuleProviderContent, useModulePanel, bindModuleLoading } from '../integrations/jini-admin/modules.hooks';
import { RedirectsModuleLoading } from '../integrations/jini-admin/redirects-module.hooks';
import { createRedirectsTranslator, redirectsHostPorts } from '../integrations/jini-admin/redirects-ports';

/** The tool exposes the write result without actor or lineage fields; the row GET supplies those. */
export function redirectCreateToolReply({ rule }: { rule: AdminRedirect }, _optional = {}) {
  const { id, matchType, fromPattern, toTarget, statusCode, status, override, priority, source, createdAt, updatedAt, version } = rule;
  return { data: { rule: { id, matchType, fromPattern, toTarget, statusCode, status, override, priority, source, createdAt, updatedAt, version } }, executionId: 'redirect-create' };
}

/** Exercise the same real HTTP/refresh owners as the module, retaining the old hook assertions. */
export function useWiredRedirects() {
  const locale = useHostAdminLocale({});
  return useRedirects({ api: redirectsHostPorts.redirectsApi }, { locale, t: createRedirectsTranslator({ locale }), events: redirectsHostPorts.redirectsEvents });
}

/** Share the host API and fetch-query client with the measured list for the fan-out probe. */
export function useWiredHitCountCell({ redirectId, t }: { redirectId: string; t: (key: string) => string }) {
  return useHitCountCell({ redirectId, api: redirectsHostPorts.redirectsApi }, { t });
}

/** Supply the scope that production's App owns; the screen and shared cache still mount normally. */
export function Redirects({
  useAdminModulesHook = useAdminModules,
  useModuleProviderContentHook = useModuleProviderContent }: {
  useAdminModulesHook?: typeof useAdminModules;
  useModuleProviderContentHook?: typeof useModuleProviderContent; } = {}) {
  const runtime = useAdminModulesHook({ permissions: ['*'], useAdminLocaleHook: useHostAdminLocale });
  return useModuleProviderContentHook({ runtime, children: <HostRedirects useModulePanel={useModulePanel} ModuleLoading={bindModuleLoading({ Loading: RedirectsModuleLoading, useAdminLocaleHook: useHostAdminLocale })} /> });
}

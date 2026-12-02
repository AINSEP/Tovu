import { cleanup, fireEvent, render, screen } from '@/__tests__/render-with-jini-kits';
import { FetchQueryProvider } from '@/__tests__/fetch-query-provider.test-helper';
import { buildSeoSettingsPatch as buildPatch } from '@jini-ai/admin/seo';
import { resolveSeoTabs as resolveTabs, sitemapStateLabel as stateLabel } from '@jini-ai/admin/seo/react';
import { createMemorySeoApi } from '@jini-ai/admin/seo/adapters/memory';
import type { UseAdminLocaleHook } from "@jini-ai/admin/react/kit";
import { Seo } from '@jini-ai/admin/screens/seo';
import { createHostAdminScope, useModulePanel, bindModuleLoading } from '../../../integrations/jini-admin/modules.hooks';
import { AdminModulesContext } from '../../../integrations/jini-admin/module-context';
import { SeoModuleLoading } from '../../../integrations/jini-admin/seo-module.hooks';
import { createSeoTranslator } from '../../../integrations/jini-admin/seo-ports';

/** Fixed-locale fake (the harness previously pinned `useSeoLocaleHook: () => 'en'`). */
const useAdminLocaleHook: UseAdminLocaleHook = () => 'en';

let runtime: ReturnType<typeof createHostAdminScope> | undefined;

/** The retained router test clicks the real module tabs through the surviving host boundary. */
export async function mountSeoHost() {
  runtime = createHostAdminScope({ permissions: ['admin.seo.manage'], useAdminLocaleHook }, {
    seoPorts: { seoApi: createMemorySeoApi({}) },
  });
  render(<FetchQueryProvider><AdminModulesContext.Provider value={runtime}><Seo tabId={null} useModulePanel={useModulePanel} ModuleLoading={bindModuleLoading({ Loading: SeoModuleLoading, useAdminLocaleHook })} /></AdminModulesContext.Provider></FetchQueryProvider>);
  await screen.findByRole('tab', { name: 'Site defaults' });
}

/** Dispose the real scope and mounted controllers after each retained host contract test. */
export function disposeSeoHost() {
  cleanup();
  runtime?.admin.dispose();
  runtime?.overlays.dispose();
  runtime = undefined;
}

// Legacy test ABIs only: each wrapper calls the public owner; no screen logic is copied.
export const buildSeoSettingsPatch = (form: FormData) => buildPatch({ form });
export const resolveSeoTabs = (locale: string) => resolveTabs({}, { t: createSeoTranslator({ locale }) });
export const sitemapStateLabel = (locale: string, sitemapEnabled: boolean) => stateLabel({ sitemapEnabled }, { t: createSeoTranslator({ locale }) });
export function goToSeoTab(tabId: string) {
  const tab = document.querySelector(`[data-agent-element="seo-tab-${tabId}"]`);
  if (!tab) throw new Error(`SEO tab unavailable: ${tabId}`);
  fireEvent.click(tab);
}

import type { ReactNode } from 'react';
import type { UseAdminLocaleHook } from '@jini-ai/admin/react/kit';
import type { useAdminModules, useModuleProviderContent } from './modules.hooks';
export function AdminModulesProvider(
  {
    useAdminModulesHook,
    useModuleProviderContentHook,
    ...props
  }: { permissions: readonly string[]; grantsReady?: boolean; useAdminLocaleHook: UseAdminLocaleHook; children: ReactNode; useAdminModulesHook: typeof useAdminModules; useModuleProviderContentHook: typeof useModuleProviderContent }
) {
  const runtime = useAdminModulesHook({ permissions: props.permissions, useAdminLocaleHook: props.useAdminLocaleHook, ...(props.grantsReady === undefined ? {} : { grantsReady: props.grantsReady }) });
  const content = useModuleProviderContentHook({ runtime, children: props.children });
  return <>{content}</>;
}

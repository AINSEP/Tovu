import type { UseAdminLocaleHook } from '@jini-ai/admin/react/kit';
import { useModulePanel, bindModuleLoading } from './modules.hooks';
import { CommentsModuleLoading } from './comments-module.hooks';
import { FormsModuleLoading } from './forms-module.hooks';
import { WidgetsModuleLoading } from './widgets-module.hooks';

/**
 * @file What each `@jini-ai/admin/screens/{comments,forms,widgets}` panel needs from this host: its
 * module-panel hook and a loading view. The screens take `ModuleLoading` as a prop-less component,
 * while the host's loading views take the REQUIRED `useAdminLocaleHook` (no default, no direct import
 * of the live hook), so the panel's own injected hook is bound into them here.
 */

type LocaleProp = { useAdminLocaleHook: UseAdminLocaleHook };

/** Props for `@jini-ai/admin/screens/comments`'s `Comments`. */
export function commentsMount({ useAdminLocaleHook }: LocaleProp, _optional: Record<string, never> = {}) {
  return { useModulePanel, ModuleLoading: bindModuleLoading({ Loading: CommentsModuleLoading, useAdminLocaleHook }) };
}

/** Props for `@jini-ai/admin/screens/forms`'s `FormsList` and `FormEditor`. */
export function formsMount({ useAdminLocaleHook }: LocaleProp, _optional: Record<string, never> = {}) {
  return { useModulePanel, ModuleLoading: bindModuleLoading({ Loading: FormsModuleLoading, useAdminLocaleHook }) };
}

/** Props for each of `@jini-ai/admin/screens/widgets`'s four panels. */
export function widgetsMount({ useAdminLocaleHook }: LocaleProp, _optional: Record<string, never> = {}) {
  return { useModulePanel, ModuleLoading: bindModuleLoading({ Loading: WidgetsModuleLoading, useAdminLocaleHook }) };
}

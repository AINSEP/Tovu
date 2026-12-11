import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";
import { recipientLabel, serverLabel } from "@jini-ai/admin/shell/lib/status-labels";

/**
 * @file Host binding of the status-label presentation: the pure lookups live in
 * `@jini-ai/admin/shell/lib/status-labels`; these render-only wrappers bind the operator locale.
 */

/** Render-only wrappers let table cell callbacks localize values without altering their protocol
 * value or threading a second locale dependency through each feature's data model. */
export function ServerLabel({ value, useAdminLocaleHook = useAdminLocale }: { value: string; useAdminLocaleHook?: typeof useAdminLocale }) {
  return serverLabel({ value, locale: useAdminLocaleHook() });
}

export function RecipientLabel({ count, useAdminLocaleHook = useAdminLocale }: { count: number; useAdminLocaleHook?: typeof useAdminLocale }) {
  return recipientLabel({ count, locale: useAdminLocaleHook() });
}

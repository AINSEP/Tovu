import type { AdminLocalePort } from "@jini-ai/admin/shell/hooks/admin-locale-port.hooks";
import { defaultAdminLocalePort, useHostAdminLocale } from "./admin-locale-dependencies.hooks";

/** Preserve the fake-port entry while using the same scoped, refreshable locale binding. */
export function useAdminLocale(port: AdminLocalePort = defaultAdminLocalePort, _optional = {}): string {
  return useHostAdminLocale({}, { port });
}

export const useWiredAdminLocale = useHostAdminLocale;

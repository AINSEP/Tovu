import { useDeploymentOverview as useJiniDeploymentOverview, type DeploymentOverviewController } from "@jini-ai/devops/deploy/react";
import type { AdminDeploymentOverview } from "@jini-ai/admin/deployment/api/deployment-api.types";
import { describeApiError } from "@/lib/admin-http/request";
import { useFetchQuery } from "@jini-ai/ui/fetch-query";
import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";
import { t as defaultT } from "../deployment-host-i18n";
import { deploymentOverviewLoadErrorMessage } from "@jini-ai/admin/deployment/deployment-i18n";

import { defaultDeploymentOverviewPort } from "./deployment-overview-dependencies.hooks";
import type { DeploymentOverviewPort } from "@jini-ai/admin/deployment/host/hooks/deployment-overview-port.hooks";

import { type Translate } from '@jini-ai/core/text';
export function useDeploymentOverview(
  { port, t, locale }: { port: DeploymentOverviewPort; t: Translate; locale: string },
  _options = {},
): DeploymentOverviewController<AdminDeploymentOverview> {
  return useJiniDeploymentOverview({ port, t, locale, useFetchQueryHook: useFetchQuery, describeError: ({ error, locale }) => deploymentOverviewLoadErrorMessage({ locale, error: describeApiError({ e: error, fallback: "unknown error" }) }) });
}

/**
 * Binds the real `/api/.../system/deployment-overview` client, and a `t` bound to the real resolved
 * locale (`useAdminLocale()`, called here and ONLY here).
 *
 * The zero-argument half of the `useX(dependencies)` / `useWiredX()` pair, so `OverviewTab.tsx`
 * composes this and a test composes {@link useDeploymentOverview} with
 * `createFakeDeploymentOverviewPort` and a fake `t`/`locale`.
 */
export function useWiredDeploymentOverview(): DeploymentOverviewController<AdminDeploymentOverview> {
  const locale = useAdminLocale();
  const t = (key: string): string => defaultT({ locale: locale, key: key });
  return useDeploymentOverview({ port: defaultDeploymentOverviewPort, t, locale });
}

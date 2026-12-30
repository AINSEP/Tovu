import { useCallback } from "react";
import { downloadDockerfile as jiniDownloadDockerfile } from "@jini-ai/devops/deploy/react/download-dockerfile";
import { Deployment as DeploymentScreen } from "@jini-ai/devops/deploy/react/Deployment";
import { HISTORY_TAB_CLASSES } from "./deployment-classes";
import { HistoryTab } from "@jini-ai/devops/deploy/react";
import { HistoryIcon } from "@jini-ai/devops/deploy/react/deployment-visuals";
import { navigateDeploymentTab } from "@jini-ai/admin/deployment/Deployment.hooks";
import { agentHandle } from "@jini-ai/core/agent-handles";
import { resolveActiveTabId } from "@jini-ai/core/text";
import { useAdminLocale } from "../../hooks/use-admin-locale.hooks";
import { navigate } from "@jini-ai/admin/shell/lib/router";
import { useAdminBootScope } from "@jini-ai/admin/shell/lib/admin-boot-scope";
import { LINE_ICON } from "@jini-ai/admin/shell/components/line-icon";
import { useFetchQuery } from "@jini-ai/ui/fetch-query";
import { describeApiError } from "@/lib/admin-http/request";
import { deploymentApi, type DeployHistory } from "./deployment-host-ports";
import { TabBar } from "@jini-ai/ui/tab-strip";
import { dockerfileLineCountLabel } from "@jini-ai/admin/deployment/deployment-i18n";
import { t } from "./deployment-host-i18n";
import { StaticSiteTab } from "./StaticSiteTab";
import { useWiredDeploymentOverview } from "./hooks/use-deployment-overview.hooks";
import { useWiredDockerfileSource } from "./hooks/dockerfile-source-dependencies.hooks";
import { STATIC_SITE_CAPABILITIES, FULL_SITE_CAPABILITIES, envVarNotes, unsafeOwnerPasswordVar, copy } from "./deployment-host-policy";

/** Triggers a browser file download of `contents` as `Dockerfile` — plain DOM manipulation with no
 *  state of its own to expose, so it stays a local function rather than living in the hook (see
 *  `use-dockerfile-source.hooks.ts`'s header for why `copy` DOES live there but this doesn't).
 *  `URL.revokeObjectURL` after the click so the blob URL doesn't leak for the rest of the page's
 *  lifetime — the anchor never needs to be appended to the document for `.click()` to fire it. */
export function downloadDockerfile({ contents }: { contents: string }, _options = {}): void {
  jiniDownloadDockerfile({ contents, Blob, URL, document });
}

function recordedHistoryRuns({ deploys = [], bootedBuilds = [] }: Partial<DeployHistory>, _optional = {}) {
  // Keep the shared empty state and its publishing link when the history is empty.
  if (!deploys.length && !bootedBuilds.length) return undefined;
  return [
    ...deploys.map(row => ({
      ...row,
      reachable: false,
      // The shared component labels the stored "started" status as "Accepted".
      status: row.status === "accepted" ? "started" : row.status,
    })),
    ...bootedBuilds.map(({ commitSha, publishedAt }) => ({
      kind: "deploy", target: "Site server", projectName: commitSha,
      url: "", reachable: false, status: "Started serving", publishedAt, triggeredBy: "admin_ui" as const,
    })),
  ];
}

/** The shared card has two source labels. Site covers both server and admin records. */
function historyText({ locale, key }: { locale: string; key: string }, _optional = {}): string {
  return t({ locale, key: key === "Admin" ? "Site" : key });
}

/** With no runs to pass, the shared tab says history is unavailable. Here it is available and empty,
 * so say that instead. */
const EMPTY_HISTORY_KEYS: Readonly<Record<string, string>> = {
  "Publishing history": "No deploys yet",
  "Publishing history is unavailable.": "Nothing has been deployed from this screen — and nothing can be yet. Once a host is wired up, every build and deploy will be listed here with its outcome.",
};

function emptyHistoryText({ locale, key }: { locale: string; key: string }, _optional = {}): string {
  return t({ locale, key: EMPTY_HISTORY_KEYS[key] ?? key });
}

/** Only a loaded, empty history takes the empty copy; loading, errors and runs keep their own. */
function historyTranslator({ supplied }: { supplied: readonly unknown[] }, _optional = {}): typeof historyText {
  return supplied.some(Boolean) ? historyText : emptyHistoryText;
}

function historyHint({ data, locale }: { data?: DeployHistory; locale: string }, _optional = {}): string {
  const runningCommit = data?.runningBuild?.commitSha;
  if (runningCommit) return t({ locale, key: "Running commit {commit}" }).replace("{commit}", runningCommit);
  // Only the deploy tool records runs, so say so: a missing deploy is not a failed one.
  return t({ locale, key: data?.bootedBuilds?.length ? "Running commit unavailable." : "This tab lists deploys started with the deploy tool." });
}

function DeploymentHistoryTab({ useAdminLocaleHook = useAdminLocale, useAdminBootScopeHook = useAdminBootScope, useFetchQueryHook = useFetchQuery }: {
  useAdminLocaleHook?: typeof useAdminLocale; useAdminBootScopeHook?: typeof useAdminBootScope; useFetchQueryHook?: typeof useFetchQuery;
}) {
  const locale = useAdminLocaleHook();
  const scope = useAdminBootScopeHook();
  const history = useFetchQueryHook(
    { key: ["deployment", "history", scope.queryScope], fetch: deploymentApi.listDeployHistory },
    { enabled: !scope.checking },
  );
  const runs = recordedHistoryRuns(history.data ?? {});
  const error = history.error && describeApiError({
    e: history.error,
    fallback: t({ locale, key: "Couldn't load publishing history." }),
  });
  // History supplies an empty options object where the host hook expects a locale port.
  const loading = scope.checking || history.status === "loading";
  return <>
    <p className="field-hint">{historyHint({ data: history.data, locale })}</p>
    <HistoryTab useAdminLocaleHook={() => locale} t={historyTranslator({ supplied: [runs, loading, error] })} historyIcon={<HistoryIcon size={22} lineIcon={LINE_ICON} />}
      runs={runs} loading={loading} error={error}
      publishHref="/admin/deployment?tab=static-site" agentHandle={agentHandle} classes={HISTORY_TAB_CLASSES} />
  </>;
}

export function Deployment({ tabId, useAdminLocaleHook = useAdminLocale }: { tabId?: string | null; useAdminLocaleHook?: typeof useAdminLocale } = {}) {
  const History = useCallback(() => <DeploymentHistoryTab useAdminLocaleHook={useAdminLocaleHook} />, [useAdminLocaleHook]);
  return <DeploymentScreen tabId={tabId ?? null} useAdminLocaleHook={useAdminLocaleHook} t={t} onTabChange={({ nextTabId }) => navigateDeploymentTab({ nextTabId, navigate })} TabBar={TabBar} StaticSiteTab={StaticSiteTab} HistoryTab={History} agentHandle={agentHandle} resolveActiveTabId={resolveActiveTabId} lineIcon={LINE_ICON}
    overview={{ useDeploymentOverviewHook: useWiredDeploymentOverview, staticSiteCapabilities: STATIC_SITE_CAPABILITIES, fullSiteCapabilities: FULL_SITE_CAPABILITIES, envVarNotes, unsafeOwnerPasswordVar, copy, agentHandle, lineIcon: LINE_ICON }}
    dockerfile={{ useDockerfileSourceHook: useWiredDockerfileSource, download: downloadDockerfile, dockerfileLineCountLabel, agentHandle, lineIcon: LINE_ICON }} />;
}

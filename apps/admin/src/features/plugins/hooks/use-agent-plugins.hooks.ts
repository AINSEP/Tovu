import { useAgentPlugins as jiniUseAgentPlugins, useWiredAgentPlugins as jiniUseWiredAgentPlugins, type AgentPluginsController } from "@jini-ai/agent-plugins/react/use-agent-plugins.hooks";
import { useFetchQuery, useFetchMutation, useCachedLoader, useInvalidate } from "@jini-ai/ui/fetch-query";
import { describeApiError } from "@/lib/admin-http/request";
import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";
import { useContentRefreshSubscription } from "@jini-ai/admin/shell/hooks/use-content-refresh-subscription.hooks";
import { tPlugins as translatePlugins } from "../../../lib/i18n-common";
import { defaultAgentPluginsPort } from "./agent-plugins-dependencies.hooks";
import { AGENT_PLUGINS_RESOURCE, isApiError } from "../rules";

type AgentPluginsDependencies = Pick<Parameters<typeof jiniUseAgentPlugins>[0], "port" | "locale" | "t">;

const TOGGLE_REFUSAL_KEYS: Readonly<Record<string, string>> = {
  PLUGIN_HOST_INCOMPATIBLE: "This plugin is not made for this Tovu version.",
  PLUGIN_UPDATE_PENDING: "An earlier update is still being recovered. Restart Tovu and try again.",
};

const hostCollaborators = {
  useFetchQuery, useFetchMutation, useCachedLoader, useInvalidate, useContentRefreshSubscription,
  resource: AGENT_PLUGINS_RESOURCE, toggleRefusalKeys: TOGGLE_REFUSAL_KEYS,
  translatePlugins, describeApiError, isApiError,
};

export function useAgentPlugins({ port, locale, t }: AgentPluginsDependencies, _optional = {}): AgentPluginsController {
  return jiniUseAgentPlugins({ ...hostCollaborators, port, locale, t });
}

/**
 * Binds the real `/api/.../agent-plugins` client and the real `useAdminLocale()` — see
 * `agent-plugins-dependencies.hooks.ts`.
 *
 * The zero-argument-dependencies half of the `useX(dependencies)` / `useWiredX()` pair, so
 * `AgentPlugins.tsx` composes this and a test composes {@link useAgentPlugins} with
 * `createFakeAgentPluginsPort`.
 */
export function useWiredAgentPlugins(): AgentPluginsController {
  return jiniUseWiredAgentPlugins({ ...hostCollaborators, useAdminLocaleHook: useAdminLocale, port: defaultAgentPluginsPort });
}

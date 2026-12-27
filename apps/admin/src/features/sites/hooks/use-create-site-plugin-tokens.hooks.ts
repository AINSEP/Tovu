import { useCallback, useMemo, useState } from "react";

import type { AdminTokenSignInPlugin } from "@jini-ai/core/contracts/site/admin-sites";
import { useFetchQuery } from "@jini-ai/ui/fetch-query";
import { KEYS, tokensForCreate } from "../rules";
import type { SitesPort } from "@jini-ai/admin/screens/sites/sites-port.hooks";

/**
 * @file The create form's optional "connect a service now" fields (2026-09-29, owner: "the option of
 * supabase if they have an access token; if not they can create it later").
 *
 * Which services are offered comes from the server (`GET .../system/sites/token-sign-in-plugins`):
 * every installed Agent Plugin that takes a pasted access token, with its own tokens page. Nothing
 * here names a vendor. A token typed here is sent with the create request, checked by the server
 * before the site is made, and applied when the new site first starts. An empty field means "skip":
 * the site is created exactly as before and the person connects later from chat.
 *
 * Tokens live only in this hook's state until the create request is sent, and are cleared after a
 * successful create.
 */

export interface CreateSitePluginTokenField extends AdminTokenSignInPlugin {
  /** What is typed in the field right now. */
  token: string;
}

export interface CreateSitePluginTokensController {
  /** One field per offered plugin; empty while the list loads or when none are installed. */
  fields: CreateSitePluginTokenField[];
  setToken: (required: { pluginId: string; value: string }, optional?: Record<string, never>) => void;
  /** The non-empty tokens as the create body's `agentPluginTokens`, or `undefined` when none. */
  tokensForCreate: () => Record<string, string> | undefined;
  /** Display names of the given plugin ids, for the "will connect" line. */
  displayNames: (required: { pluginIds: readonly string[] }, optional?: Record<string, never>) => string[];
  clear: () => void;
}

export function useCreateSitePluginTokens({ port }: { port: SitesPort }, { enabled = true }: { enabled?: boolean } = {}): CreateSitePluginTokensController {
  const list = useFetchQuery({ key: KEYS.tokenSignInPlugins, fetch: () => port.listTokenSignInPlugins() }, { enabled });
  const [tokens, setTokens] = useState<Record<string, string>>({});

  const plugins = enabled ? list.data?.plugins : undefined;
  const fields = useMemo(() => (plugins ?? []).map((plugin) => ({ ...plugin, token: tokens[plugin.pluginId] ?? "" })), [plugins, tokens]);

  const setToken = useCallback(({ pluginId, value }: { pluginId: string; value: string }, _optional = {}) => setTokens((prev) => ({ ...prev, [pluginId]: value })), []);
  const clear = useCallback((_required = {}, _optional = {}) => setTokens({}), []);
  const collect = useCallback((_required = {}, _optional = {}) => tokensForCreate({ tokens }), [tokens]);
  const displayNames = useCallback(
    ({ pluginIds }: { pluginIds: readonly string[] }, _optional = {}) => pluginIds.map((id) => (plugins ?? []).find((plugin) => plugin.pluginId === id)?.displayName ?? id),
    [plugins],
  );

  return { fields, setToken, tokensForCreate: collect, displayNames, clear };
}

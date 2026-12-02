import type { AccessTokensPort } from "@jini-ai/admin/security/host/hooks/access-tokens-port.hooks";
import { WORKSPACE_ID } from "@jini-ai/admin/shell/lib/admin-http/config";
import { request } from "@/lib/admin-http/request";
import { createSourceControlApi } from "@jini-ai/admin/source-control/api/source-control-api";

/**
 * @file The admin's source-control bindings: `@jini-ai/admin`'s source-control API client, bound once
 * to this host's authenticated `request` and its workspace.
 */

/** The admin API calls of the source-control credentials feature, over this host's `request`. */
export const sourceControlApi = createSourceControlApi({ request, workspaceId: WORKSPACE_ID });

/** Both credential panels use the same response envelopes over the host request client. */
export const sourceControlCredentials: AccessTokensPort["sourceControl"] = {
  list: () => sourceControlApi.listSourceControlCredentials(),
  create: (input, _optional = {}) => sourceControlApi.createSourceControlCredential(input).then((res) => res.credential),
  update: ({ id, input }, _optional = {}) => sourceControlApi.updateSourceControlCredential({ id, input }).then((res) => res.credential),
  remove: ({ id }, _optional = {}) => sourceControlApi.deleteSourceControlCredential({ id }),
};

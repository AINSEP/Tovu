/** Host bindings for the Jini redirects owner; authentication stays with mediaTransport.
 * Pilot edits use the same session client through its single-send port. */
import { createHttpRedirectsApi, type RedirectsTransportPort } from '@jini-ai/admin/redirects/adapters/http';
import { REDIRECTS_RESOURCE, type AdminRedirect, type AdminRedirectsPort, type AdminRedirectUpdatePatch, type RedirectsEventsPort, type RedirectsTranslate } from '@jini-ai/admin/redirects';
import { AdminApiError } from '@jini-ai/core/admin-runtime';
import { VERSION_CONFLICT_CODE } from '@jini-ai/core/optimistic-concurrency';
import { hasPermission } from '@jini-ai/ui/panel-kit';
import { requestOnce, toAdminApiError } from '../../lib/admin-http/request';
import { WORKSPACE_ID } from '@jini-ai/admin/shell/lib/admin-http/config';
import { contentRefreshApplies, subscribeToContentRefresh } from '@jini-ai/admin/shell/lib/content-refresh-bus';
import { serverLabel } from '@jini-ai/admin/shell/lib/status-labels';
import { actionsForRedirectLabel, createdLabel, failedItemLabel, importResultSummary, t as translateRedirects } from '@jini-ai/admin/screens/redirects/redirects-i18n';
import { mediaTransport } from './media-ports';
import { createAdminToolInvoke, type AdminToolInvoke } from '../../lib/admin-http/tool-invoke';

import { interpolate } from '@jini-ai/core/text';
export interface RedirectsHostPorts {
  redirectsApi: AdminRedirectsPort;
  redirectsEvents?: RedirectsEventsPort;
}

export const redirectsEvents: RedirectsEventsPort = {
  subscribe(listener) {
    return subscribeToContentRefresh({ listener: scope => { if (contentRefreshApplies({ scope, resource: REDIRECTS_RESOURCE })) listener(); } });
  },
};

/** Bind workspace requests to the existing adapter and translate only the host error identity.
 * @returns API and filtered refresh ports; API failures retain status/code/raw body.
 * @example createRedirectsHostPorts({ transport: mediaTransport, invoke: createAdminToolInvoke({ request: requestOnce, workspaceId: WORKSPACE_ID }) });
 */
export function createRedirectsHostPorts({ transport, invoke }: { transport: RedirectsTransportPort; invoke: AdminToolInvoke }, { workspaceId = WORKSPACE_ID }: { workspaceId?: string } = {}): RedirectsHostPorts {
  const hostTransport: RedirectsTransportPort = {
    url: transport.url,
    async request<T>(required: Parameters<RedirectsTransportPort['request']>[0], optional: Record<string, never> = {}): Promise<T> {
      try {
        return await transport.request<T>(required, optional);
      } catch (error) {
        toAdminApiError({ error });
      }
    },
  };
  /** POST a bulk-import batch (1-500 rules, `MAX_IMPORT_BATCH_SIZE`). Always answers `207` on the
   * wire; `fetch`/`request()` treat 2xx (incl. 207) as success, so the per-item `created`/`failed`
   * breakdown always comes back as the resolved value, never a thrown `ApiError`. */
  const api = createHttpRedirectsApi({ transport: hostTransport, basePath: `/workspaces/${workspaceId}/redirects` });
  return { redirectsApi: withRedirectToolEdits({ api, invoke }), redirectsEvents };
}

const REDIRECT_PROJECTION_FIELDS = [
  'id', 'matchType', 'fromPattern', 'toTarget', 'statusCode', 'status', 'override', 'priority', 'source',
  'sourceEntryId', 'fromPathAtCapture', 'toPathAtCapture', 'createdByPrincipal', 'createdByPluginId',
  'createdAt', 'updatedAt', 'version',
] as const satisfies readonly (keyof AdminRedirect)[];

function isRedirectProjection(required: { rule: Partial<AdminRedirect> }, _optional = {}): required is { rule: AdminRedirect } {
  return REDIRECT_PROJECTION_FIELDS.every(key => Object.hasOwn(required.rule, key));
}

type RedirectToolResult = { rule: Partial<AdminRedirect> & { id: string } };

function withRedirectToolEdits({ api, invoke }: { api: AdminRedirectsPort; invoke: AdminToolInvoke }, _optional = {}): AdminRedirectsPort {
  async function invokeRedirect(args: Parameters<AdminToolInvoke>[0], _optional = {}): Promise<RedirectToolResult> {
    try {
      return await invoke<RedirectToolResult>(args);
    } catch (error) {
      toAdminApiError({ error });
    }
  }
  async function readProjection(result: RedirectToolResult): Promise<AdminRedirect> {
    // The tool intentionally omits actor and lineage fields. Fetch only this row and retain the
    // tool's fields, which describe this exact write even if another edit landed before the read.
    if (isRedirectProjection(result)) return result.rule;
    const { rule } = result;
    const projection = await api.getRedirect({ id: rule.id });
    return { ...projection, ...rule };
  }
  async function updateRedirect({ id }: { id: string }, { expectedVersion, ...patch }: AdminRedirectUpdatePatch = {}): Promise<AdminRedirect> {
    const save = (version: number) => invokeRedirect({ toolId: 'redirects_update', input: { ...patch, id, expectedVersion: version } });
    const version = expectedVersion ?? (await api.getRedirect({ id })).version;
    let result: RedirectToolResult;
    try {
      result = await save(version);
    } catch (error) {
      // A conflict proves the first write did not land. Reapply just the intended fields once.
      if (!(error instanceof AdminApiError) || error.status !== 409 || error.code !== VERSION_CONFLICT_CODE) throw error;
      result = await save((await api.getRedirect({ id })).version);
    }
    return readProjection(result);
  }
  return {
    ...api,
    createRedirect: async (input, options = {}) => readProjection(await invokeRedirect({ toolId: 'redirects_create', input: { ...input, ...options } })),
    updateRedirect,
  };
}

export const redirectsHostPorts = createRedirectsHostPorts({ transport: mediaTransport,
  invoke: createAdminToolInvoke({ request: requestOnce, workspaceId: WORKSPACE_ID }) });

/** Bind the existing dictionary, parameterized helper tables and shared protocol labels.
 * @returns A pure translator; unknown keys and server values retain their current fallback.
 * @example createRedirectsTranslator({ locale: 'es' })('Bulk import');
 */
export function createRedirectsTranslator({ locale }: { locale: string }, _optional: Record<string, never> = {}): RedirectsTranslate {
  return (key, vars = {}) => {
    if (vars.serverLabel !== undefined) return serverLabel({ value: String(vars.serverLabel), locale });
    switch (key) {
      case '{created} created, {failed} failed.': return importResultSummary({ locale: locale, created: Number(vars.created), failed: Number(vars.failed) });
      case 'Created': return createdLabel({ locale: locale });
      case 'Item {index} ({code})': return failedItemLabel({ locale: locale, index: Number(vars.index), code: String(vars.code) });
      case 'Actions for redirect rule from "{fromPattern}"': return actionsForRedirectLabel({ locale: locale, fromPattern: String(vars.fromPattern) });
      default: return interpolate({ template: translateRedirects({ locale, key }), vars });
    }
  };
}

/** Expand session wildcards through the permission owner before the package's explicit gate.
 * UI grants affect affordances; every server request retains its own authorization.
 * @example redirectsSessionGrants({ permissions: ['*'] });
 */
export function redirectsSessionGrants({ permissions }: { permissions: readonly string[] }, _optional: Record<string, never> = {}): string[] {
  return hasPermission({ permissions, permission: 'admin.redirects.manage' }) ? ['admin.redirects.manage'] : [];
}

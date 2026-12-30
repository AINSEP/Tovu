import {
  buildDomainRegistrations, indexCatalogById, refuseUnexpectedKeysPort, requireInputRecord, requireString,
  ToolInputError, type AgentToolDefinition, type ToolContributor, type ToolExecutionContext,
} from "@jini-ai/core";
import type { HumanConfirmSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { apiKeyPrincipalCreateRoute } from "@jini-ai/user-management/admin-http/routes/api-keys/create-principal";
import { apiKeyRevokeRoute } from "@jini-ai/user-management/admin-http/routes/api-keys/revoke";
import { createApiKeyPrincipal, revokeApiKey } from "@jini-ai/user-management/identity/api-key-service";
import type { ApiKeyRecord } from "@jini-ai/user-management/identity/api-key-types";
import { assertCallerHasAnyPermission } from "@jini-ai/user-management/server";
import { requireAdminSessionChat } from "#src/assistant/admin-session-tools";
import { approvalToolHandler } from "#src/contracts/core/human-confirm";
import { apiKeyToolMetadata } from "#src/contracts/core/tool-metadata/admin-parity";
import { apiKeyMountDeps, type ApiKeysRouteDeps } from "#src/server/inbound/admin-http/routes/api-keys/deps";

const DOMAIN = "api-key-access";
const PERMISSION = "apikey.manage";
const API_KEY_LIST_TOOL_ID = "identity_api_key_list";
const API_KEY_REVOKE_TOOL_ID = "identity_api_key_revoke";
const API_KEY_CREATE_ACCOUNT_TOOL_ID = "identity_api_key_create_principal";

export const apiKeyToolCatalog = [
  { name: API_KEY_LIST_TOOL_ID, authorization: { permission: PERMISSION }, sideEffects: "none",
    description: "List the site’s API keys with their IDs, labels, prefixes, status and dates. Use the ID to request revocation.",
    inputExample: {}, inputSchema: { type: "object", additionalProperties: false, properties: {} } },
  { name: API_KEY_REVOKE_TOOL_ID, authorization: { permission: PERMISSION }, sideEffects: "mutates-durable-state",
    description: "Revoke one API key immediately after the operator approves. Find the key ID with identity_api_key_list.",
    inputExample: { keyId: "key-id" }, inputSchema: { type: "object", additionalProperties: false, required: ["keyId"],
      properties: { keyId: { type: "string", minLength: 1 } } } },
  { name: API_KEY_CREATE_ACCOUNT_TOOL_ID, authorization: { permission: PERMISSION }, sideEffects: "mutates-durable-state",
    description: "Create a machine account with no permissions after the operator approves. Issue its key on the Access Tokens screen.",
    inputExample: { displayName: "Build service" }, inputSchema: { type: "object", additionalProperties: false, required: ["displayName"],
      properties: { displayName: { type: "string", minLength: 1, maxLength: 255 } } } },
] as const satisfies readonly AgentToolDefinition[];

function requestInputs({ ctx, keys }: { ctx: ToolExecutionContext; keys: readonly string[] }) {
  const input = requireInputRecord({ input: ctx.input });
  refuseUnexpectedKeysPort(input, [...keys]);
  return input;
}

async function authorizeKeyTools({ deps, ctx }: { deps: ApiKeysRouteDeps; ctx: ToolExecutionContext }) {
  requireAdminSessionChat({ principal: ctx.principal });
  const ports = apiKeyMountDeps({ deps });
  await assertCallerHasAnyPermission({
    deps: ports.apiKeyServices(), workspaceId: deps.workspaceId, callerPrincipalId: ctx.principal.id, permissions: [PERMISSION],
  });
  return ports;
}

function keyMetadata({ key, now, enabled }: { key: ApiKeyRecord; now: string; enabled: boolean }) {
  const { id, label, prefix, createdAt, lastUsedAt, expiresAt, revokedAt } = key;
  const status = revokedAt ? "revoked" : (expiresAt && Date.parse(expiresAt) <= Date.parse(now)) ? "expired" : enabled ? "active" : "disabled";
  return { id, label, prefix, status, createdAt, lastUsedAt, expiresAt, revokedAt };
}

async function keysForAccount({ deps, principalId, enabled, now }: {
  deps: ApiKeysRouteDeps; principalId: string; enabled: boolean; now: string;
}) {
  const keys = await deps.apiKeyRepo.listByPrincipalId({ workspaceId: deps.workspaceId, principalId });
  return keys.map(key => keyMetadata({ key, now, enabled }));
}

async function listKeys({ deps, ctx }: { deps: ApiKeysRouteDeps; ctx: ToolExecutionContext }) {
  await authorizeKeyTools({ deps, ctx });
  requestInputs({ ctx, keys: [] });
  const principals = await deps.principalRepo.list({ workspaceId: deps.workspaceId });
  const now = deps.clock.nowIso();
  const keys = await Promise.all(principals.filter(row => row.kind === "api_key").map(row =>
    keysForAccount({ deps, principalId: row.id, enabled: row.status === "active", now })));
  return { keys: keys.flat() };
}

function approvalTarget({ key }: { key: ApiKeyRecord }) {
  const { id, label, prefix, principalId, createdAt, revokedAt, expiresAt, issuedPolicyId } = key;
  return { id, label, prefix, principalId, createdAt, revokedAt, expiresAt, issuedPolicyId };
}

type KeyTarget = ReturnType<typeof approvalTarget>;

function checkedRevoke({ prepared }: { prepared: KeyTarget }): typeof revokeApiKey {
  return async ({ deps, input }) => {
    const repo = deps.apiKeys;
    const guarded = Object.create(repo) as typeof repo;
    guarded.save = record => repo.save(record);
    guarded.findById = async scope => {
      const current = await repo.findById(scope);
      if (!current || JSON.stringify(approvalTarget({ key: current })) !== JSON.stringify(prepared)) {
        throw new ToolInputError({ message: "The API key changed after approval was requested. Review it and try again." });
      }
      return current;
    };
    return deps.repos.transactions.run({ workspaceId: input.workspaceId,
      execute: () => revokeApiKey({ deps: { ...deps, apiKeys: guarded }, input }) });
  };
}

function revokeHandler({ deps, surfaces }: { deps: ApiKeysRouteDeps; surfaces: HumanConfirmSurfaceDeps }) {
  return approvalToolHandler({ surfaces,
    prepare: async ({ ctx }) => {
      await authorizeKeyTools({ deps, ctx });
      const keyId = requireString({ input: requestInputs({ ctx, keys: ["keyId"] }), key: "keyId" });
      const key = await deps.apiKeyRepo.findById({ workspaceId: deps.workspaceId, id: keyId });
      if (!key || key.revokedAt) throw new ToolInputError({ message: "Choose an existing API key that has not been revoked." });
      return approvalTarget({ key });
    },
    describe: ({ prepared }) => ({
      toolId: API_KEY_REVOKE_TOOL_ID, errorCode: "API_KEY_REVOKE", humanOnly: true, danger: true,
      title: "Revoke this API key?", confirmLabel: "Revoke key",
      details: [{ label: "API key", value: prepared.label }, { label: "Prefix", value: prepared.prefix }],
      warning: "Services using this key immediately lose access.",
    }),
    run: async ({ ctx, prepared }) => {
      const ports = await authorizeKeyTools({ deps, ctx });
      ctx.signal.throwIfAborted();
      const result = await apiKeyRevokeRoute.handle({
        input: { keyId: prepared.id }, context: { id: ctx.principal.id }, deps: { ...ports, revokeApiKey: checkedRevoke({ prepared }) },
      });
      if (!result.ok) throw new ToolInputError({ message: "The API key could not be revoked." });
      ctx.noteDurableChange?.();
      return { revoked: true };
    },
  }, { batch: false, declined: ({ reason }) => ({ revoked: false, reason }) });
}

async function matchingAccounts({ deps, displayName }: { deps: ApiKeysRouteDeps; displayName: string }) {
  const rows = await deps.principalRepo.list({ workspaceId: deps.workspaceId });
  return rows.filter(row => row.kind === "api_key" && row.displayName === displayName).map(row => row.id).sort();
}

function createHandler({ deps, surfaces }: { deps: ApiKeysRouteDeps; surfaces: HumanConfirmSurfaceDeps }) {
  return approvalToolHandler({ surfaces,
    prepare: async ({ ctx }) => {
      await authorizeKeyTools({ deps, ctx });
      const displayName = requireString({ input: requestInputs({ ctx, keys: ["displayName"] }), key: "displayName" }).trim();
      if (!displayName || displayName.length > 255) throw new ToolInputError({ message: "Provide an account name of 1 to 255 characters." });
      return { displayName, matches: await matchingAccounts({ deps, displayName }) };
    },
    describe: ({ prepared }) => ({
      toolId: API_KEY_CREATE_ACCOUNT_TOOL_ID, errorCode: "API_KEY_CREATE_ACCOUNT", humanOnly: true,
      title: "Create this API-key account?", confirmLabel: "Create account",
      details: [{ label: "Account name", value: prepared.displayName }],
      description: "The account starts with no permissions. Keys are issued from Access Tokens.",
    }),
    run: async ({ ctx, prepared }) => {
      const ports = await authorizeKeyTools({ deps, ctx });
      const matches = await matchingAccounts({ deps, displayName: prepared.displayName });
      if (JSON.stringify(matches) !== JSON.stringify(prepared.matches)) {
        throw new ToolInputError({ message: "Accounts with this name changed after approval was requested. Review them and try again." });
      }
      ctx.signal.throwIfAborted();
      const result = await apiKeyPrincipalCreateRoute.handle({
        input: { displayName: prepared.displayName, kind: "api_key" }, context: { id: ctx.principal.id },
        deps: { ...ports, createApiKeyPrincipal },
      });
      if (!result.ok) throw new ToolInputError({ message: "The API-key account could not be created." });
      ctx.noteDurableChange?.();
      return result.value;
    },
  }, { batch: false, declined: ({ reason }) => ({ created: false, reason }) });
}

export function contributeApiKeyTools(_required = {}, _optional = {}): ToolContributor<ApiKeysRouteDeps, HumanConfirmSurfaceDeps> {
  const risk = new Map(apiKeyToolCatalog.map(tool => [tool.name, tool.sideEffects]));
  return { domain: DOMAIN, risk, build: (deps, surfaces) => buildDomainRegistrations({
    domain: DOMAIN, catalogModule: "server/runtime/composition/api-key-tools.ts", catalog: indexCatalogById({ catalog: apiKeyToolCatalog }),
    derivedRisk: risk, metadata: apiKeyToolMetadata,
    handlers: { [API_KEY_LIST_TOOL_ID]: ctx => listKeys({ deps, ctx }), [API_KEY_REVOKE_TOOL_ID]: revokeHandler({ deps, surfaces }), [API_KEY_CREATE_ACCOUNT_TOOL_ID]: createHandler({ deps, surfaces }) },
  }) };
}

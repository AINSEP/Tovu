import { toolMetadata } from "@jini-ai/core/tool-metadata/recovery";
import { refuseUnexpectedKeys } from "@jini-ai/core";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import { bindRecoveryTools, type RecoveryToolBindingDeps } from "@jini-ai/db/recovery/tool-registrations";
import { toRecoveryResult } from "@jini-ai/db/recovery/restore-hooks";
import { confirm as gatewayConfirm, execute as gatewayExecute, plan as gatewayPlan, type GatewayDeps } from "#src/contracts/core/gated-mutations/gateway";
import { acquireOperationLock, isOperationInFlight, releaseOperationLock } from "#src/contracts/core/operation-lock";
import { humanConfirmedToolHandler } from "#src/contracts/core/human-confirm";
import { buildRestoreHooks } from "#src/features/recovery/gated-hooks";
import { recoveryAgentToolCatalog, recoveryToolHostCopy } from "#src/features/recovery/tool-copy";

// Bind Tovu's shared lock, authorization, gateway policy and browser confirmation transport.
export const { buildRecoveryRegistrations, contributeRecoveryTools } = bindRecoveryTools<RecoveryToolBindingDeps<GatewayDeps>>({
  ...recoveryToolHostCopy,
  catalog: recoveryAgentToolCatalog, metadata: toolMetadata, catalogModule: "@jini-ai/db/recovery/agent-tools.ts",
  authorize: ({ deps, ctx, permission, entityType }) => requireToolPermission({
    authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
    principalId: ctx.principal.id, permission,
  }, { entityType }),
  operationLock: { acquireOperationLock, releaseOperationLock }, isOperationInFlight,
  refuseUnexpectedKeys, buildRestoreHooks, gatewayPlan, gatewayConfirm, gatewayExecute, toRecoveryResult, humanConfirmedToolHandler,
});

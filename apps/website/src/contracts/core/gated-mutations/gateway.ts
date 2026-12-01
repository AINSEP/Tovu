/** Tovu token/storage policy for the Jini gated-mutation gateway (SPEC-016, ADR-041).
 * Jini/core/gated-mutations owns hook contracts, scope refusal and the fixed check sequence.
 * Domain mutations must use the verified plan Jini passes after re-derivation and redemption.
 */
import { randomUUID } from "node:crypto";
import type { Clock as ClockPort, IdGenerator as IdGeneratorPort } from "@jini-ai/core/primitives";
import {
  authorizeForHooks as authorizeApproval,
  plan as planApproval,
  confirm as confirmApproval,
  execute as executeApproval,
  type GatewayDeps as ApprovalDeps,
  type GatedMutationHooks,
  type GatewayPlan,
} from "@jini-ai/core/gated-mutations";
import type { InstanceAuthorizeFn, PrincipalKind } from "./ports.js";
import type { AuthorizeFn } from "@jini-ai/core/contracts/events";
import { adaptTokenStore, type TokenStorePort } from "./token.js";
import { type ConfirmationTokenRecord } from "@jini-ai/core/gated-mutations";

export { ForbiddenError, PlanStaleError } from "@jini-ai/core/gated-mutations";

export interface GatewayDeps {
  clock: ClockPort;
  idGen: IdGeneratorPort;
  authorize: AuthorizeFn;
  authorizeInstance?: InstanceAuthorizeFn;
  tokens: TokenStorePort;
}

/** O(1), preserving Tovu's token vocabulary, TTL, authorization and atomic storage. */
function approvalDeps(deps: GatewayDeps): ApprovalDeps {
  return {
    clock: deps.clock,
    idGen: deps.idGen,
    authorize: (required, optional) => deps.authorize({ ...required, ...optional }),
    ...(deps.authorizeInstance ? { authorizeInstance: deps.authorizeInstance } : {}),
    tokens: adaptTokenStore({ store: deps.tokens }),
    generateToken: () => `ctok_${randomUUID()}`,
    ttlSeconds: 600,
  };
}

/** Route pre-lock authorization through the same scope decision as the gateway.
 * Otherwise an instance-scoped caller could pass a workspace check and acquire the lock before
 * the gateway refuses it (AUD-001). Missing instance authorization remains fail-closed in Jini.
 */
export function authorizeForHooks({ deps, hooks, required }: { deps: GatewayDeps; hooks: GatedMutationHooks<unknown, unknown>; required: { principalId: string; permission: string } }, _options = {}): Promise<{ allowed: boolean; reason: string }> {
  return authorizeApproval({ ...required, deps: approvalDeps(deps), hooks });
}

/** Read-only planning through Jini; never invokes the mutation. */
export function plan(required: { deps: GatewayDeps; principalId: string; principalKind: PrincipalKind; hooks: GatedMutationHooks<unknown, unknown> }, _optional: Record<string, never> = {}): Promise<GatewayPlan> {
  return planApproval({ ...required, deps: approvalDeps(required.deps) });
}

/** Mint a human/api-key approval with Tovu’s token format and 600-second TTL. */
export function confirm(required: { deps: GatewayDeps; principalId: string; principalKind: PrincipalKind; hooks: GatedMutationHooks<unknown, unknown>; planId: string; planHash: string; signal?: AbortSignal }, _optional: Record<string, never> = {}): Promise<ConfirmationTokenRecord> {
  return confirmApproval({ ...required, deps: approvalDeps(required.deps) });
}

/** Redeem and mutate through Jini’s fixed authorization, token and verified-plan sequence. */
export function execute<TResult>(required: { deps: GatewayDeps; principalId: string; principalKind: PrincipalKind; hooks: GatedMutationHooks<unknown, TResult>; confirmationToken: string; signal?: AbortSignal }, _optional: Record<string, never> = {}): Promise<TResult> {
  return executeApproval({ ...required, deps: approvalDeps(required.deps) });
}

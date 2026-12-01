/** Fixture binding for Jini secret collection using the production runtime and secure-card ports. */
import { collectTypedDeploySecret as collect, type SetSecretInput, type SecretConfirm } from '@jini-ai/devops/deploy';
import type { AssistantSurfaceDeps } from '@jini-ai/core/contracts/site/daemon-surface-exchanges';
import type { ToolExecutionContext, ToolExecutionOptions } from '@jini-ai/core';
import { bindDeployOpsRuntime, type DeployOpsToolDeps } from '../run-ops.js';
import { bindDeploySecretCards } from '../typed-secret-card.js';

export function collectTypedDeploySecret(
  { ctx, deps, surfaces, input, permit }: {
    ctx: ToolExecutionContext; deps: DeployOpsToolDeps; surfaces?: AssistantSurfaceDeps;
    input: SetSecretInput; permit: () => Promise<void>;
  },
  optional: ToolExecutionOptions & { confirm?: SecretConfirm } = {},
) {
  return collect({ ctx, deps: bindDeployOpsRuntime(deps), cards: bindDeploySecretCards(deps, surfaces), input, permit }, optional);
}

/** Fixture bindings for Jini operations using the production host runtime. */
import * as portable from '@jini-ai/devops/deploy';
import type {
  DeployOpsInput, LoadedDeployOps, DeployOpsStatus, DeployOpsLogs, DeployOpsTargets,
  SecretTargetInput, SetSecretInput, UnsetSecretInput,
} from '@jini-ai/devops/deploy';
import { bindDeployOpsRuntime, type DeployOpsToolDeps } from '../run-ops.js';

export function boundContext(
  { deps, platform, explicit }: { deps: DeployOpsToolDeps; platform: LoadedDeployOps; explicit: string | undefined },
  { signal, ...options }: { signal?: AbortSignal; allowDelete?: boolean } = {},
) {
  return portable.boundContext({ deps: bindDeployOpsRuntime(deps), platform, explicit }, { signal, ...options });
}

export function runDeployOps(
  required: { deps: DeployOpsToolDeps; input: DeployOpsInput; operation: 'status' },
  optional?: { signal?: AbortSignal },
): Promise<DeployOpsStatus>;
export function runDeployOps(
  required: { deps: DeployOpsToolDeps; input: DeployOpsInput; operation: 'logs' },
  optional?: { signal?: AbortSignal },
): Promise<DeployOpsLogs>;
export function runDeployOps(
  required: { deps: DeployOpsToolDeps; input: DeployOpsInput; operation: 'listTargets' },
  optional?: { signal?: AbortSignal },
): Promise<DeployOpsTargets>;
export function runDeployOps(
  { deps, input, operation }: { deps: DeployOpsToolDeps; input: DeployOpsInput; operation: 'status' | 'logs' | 'listTargets' },
  { signal }: { signal?: AbortSignal } = {},
) {
  return portable.runDeployOps({ deps: bindDeployOpsRuntime(deps), input, operation }, { signal });
}

export function runDeploy(
  required: { deps: DeployOpsToolDeps; input: portable.DeployRequest },
  optional: { signal?: AbortSignal } = {},
) {
  return portable.runDeploy({ ...required, deps: bindDeployOpsRuntime(required.deps) }, optional);
}

export function runListSecrets(
  required: { deps: DeployOpsToolDeps; input: SecretTargetInput },
  optional: Parameters<typeof portable.runListSecrets>[1] = {},
) {
  return portable.runListSecrets({ ...required, deps: bindDeployOpsRuntime(required.deps) }, optional);
}

export function runSetSecret(
  required: { deps: DeployOpsToolDeps; input: SetSecretInput },
  optional: Parameters<typeof portable.runSetSecret>[1] = {},
) {
  return portable.runSetSecret({ ...required, deps: bindDeployOpsRuntime(required.deps) }, optional);
}

export function runUnsetSecret(
  required: { deps: DeployOpsToolDeps; input: UnsetSecretInput },
  optional: Parameters<typeof portable.runUnsetSecret>[1] = {},
) {
  return portable.runUnsetSecret({ ...required, deps: bindDeployOpsRuntime(required.deps) }, optional);
}

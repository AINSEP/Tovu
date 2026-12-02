import { FileLockTimeoutError } from '@jini-ai/core/contracts/runtime';
import type { withFileLock } from '@jini-ai/platform/fs/file-lock';

/** Host log policy: the lifecycle intentionally reduces errors to safe class-only messages.
 * Record ownership at the lock boundary before that reduction, retaining Jini's recovery policy.
 * Tokens are ownership credentials and must never be logged. */
export function createTovuAgentPluginLock({ lock, warn }: {
  lock: typeof withFileLock;
  warn: (message: string) => void;
}, _optional = {}): typeof withFileLock {
  return async (required, optional = {}) => {
    try { return await lock(required, optional); }
    catch (error) {
      if (error instanceof FileLockTimeoutError) {
        const holder = error.holder;
        const owner = holder ? `PID ${holder.pid} on ${holder.hostname}, acquired ${holder.acquiredAt}` : 'holder unknown (missing or unreadable ownership metadata)';
        warn(`[agent-plugins:lock-busy] ${JSON.stringify(error.lockPath)}: ${owner}; waited ${error.waitedMs}ms`);
      }
      throw error;
    }
  };
}

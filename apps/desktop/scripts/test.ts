import { spawnSync } from 'node:child_process';
import { TEST_PASSES } from '../src/coverage-floors.ts';

const shard = process.env.TEST_SHARD;
const shardArgs = shard ? [`--test-shard=${shard}`] : [];

// Both halves have useful diagnostics even when the first one fails to start or exits nonzero.
for (const pass of TEST_PASSES) {
  const args = [...pass.nodeArgs, '--test', ...shardArgs, ...pass.globs, ...(pass.id === 'tsx' ? process.argv.slice(2) : [])];
  const { status, error, signal } = spawnSync(process.execPath, args, { stdio: 'inherit' });
  if (error) console.error(error);
  if (signal) console.error(`Desktop test process terminated by ${signal}`);
  if (status !== 0) process.exitCode = 1;
}

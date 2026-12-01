import childProcess from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

// Exercise CLI dispatch without ever starting its requested test/coverage subprocess.
const calls = [];
childProcess.spawnSync = (bin, args, options) => {
  calls.push({ bin, args, options });
  writeFileSync(process.env.TOVU_TEST_LAUNCH_TRACE, JSON.stringify(calls));
  return { status: 13 };
};
syncBuiltinESMExports();

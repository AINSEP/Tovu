import { spawnSync } from 'node:child_process';

const halves = [
  ['--experimental-test-module-mocks', '--import', './scripts/resolve-ts-ext.ts', '--test',
    'src/*.test.ts', 'src/!(renderer|contracts)/**/*.test.ts'],
  ['--import', './scripts/one-react.ts', '--import', 'tsx', '--test',
    'src/renderer/**/*.test.ts', 'src/renderer/**/*.test.tsx', 'src/contracts/**/*.test.ts', ...process.argv.slice(2)],
];

// Both halves have useful diagnostics even when the first one fails to start or exits nonzero.
for (const args of halves) {
  const { status, error, signal } = spawnSync(process.execPath, args, { stdio: 'inherit' });
  if (error) console.error(error);
  if (signal) console.error(`Desktop test process terminated by ${signal}`);
  if (status !== 0) process.exitCode = 1;
}

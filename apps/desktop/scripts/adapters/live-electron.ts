/** @file Playwright boundary for Tovu's isolated live-verification app lifecycle. */
import { _electron as electron } from 'playwright';
import type { ElectronApplication as PlaywrightApplication } from 'playwright';
import { createRequire } from 'node:module';
import path from 'node:path';

export type { Page } from 'playwright';
export type ElectronApplication = Pick<PlaywrightApplication, 'firstWindow' | 'evaluate' | 'close'>;

/**
 * The installed electron package's folder, found from apps/desktop the way Node resolves it. Since
 * apps/desktop became a root workspace (2026-11-29), npm hoists electron to the root `node_modules`.
 * @param required The apps/desktop folder.
 * @returns The electron package folder; throws when electron is not installed.
 * @example findDesktopElectronDir({ desktopDir });
 */
export function findDesktopElectronDir({ desktopDir }: { desktopDir: string }, _optional = {}): string {
  return path.dirname(createRequire(path.join(desktopDir, 'package.json')).resolve('electron/package.json'));
}

/**
 * Launch one isolated Tovu app, await its probe, and await cleanup even if the probe rejects.
 * @param required Desktop/profile paths and the probe receiving the limited app contract.
 * @param optional Caller environment, runner UI selection, injectable Playwright launcher and electron lookup.
 * @returns Resolves after cleanup; launch, probe and cleanup errors propagate.
 * @example await withTovuVerificationApp({ desktopDir, userDataDir, run });
 */
export async function withTovuVerificationApp(
  { desktopDir, userDataDir, run }: {
    desktopDir: string;
    userDataDir: string;
    run: (required: { app: ElectronApplication }) => Promise<void>;
  },
  { env = process.env, runner = false, launch = electron.launch, findElectronDir = findDesktopElectronDir }: {
    env?: NodeJS.ProcessEnv;
    runner?: boolean;
    launch?: (options: Parameters<typeof electron.launch>[0]) => Promise<ElectronApplication>;
    findElectronDir?: (required: { desktopDir: string }) => string;
  } = {},
): Promise<void> {
  const app = await launch.call(electron, {
    executablePath: path.join(findElectronDir({ desktopDir }), 'dist/Electron.app/Contents/MacOS/Electron'),
    args: ['.'],
    cwd: desktopDir,
    env: { ...env, TOVU_DESKTOP_USER_DATA_DIR: userDataDir, ...(runner ? { TOVU_DESKTOP_UI: 'runner' } : {}) },
  });
  try {
    await run({ app });
  } finally {
    await app.close();
  }
}

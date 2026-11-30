/** Tovu desktop journey isolation. These values never come from the operator's saved profile. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PROCESS_KEYS = ['PATH', 'TMPDIR', 'LANG', 'LC_ALL', 'USER', 'LOGNAME', 'SHELL', 'TERM'];
const WINDOWS_KEYS = ['SystemRoot', 'windir', 'ComSpec', 'PATHEXT'];

/** Keep one spelling of PATH on Windows: Node otherwise picks one duplicate unpredictably. */
export function scrubbedDesktopEnv(
  { env }: { env: NodeJS.ProcessEnv }, { platform = process.platform }: { platform?: string } = {},
): Record<string, string> {
  const result: Record<string, string> = {};
  const windows = platform === 'win32';
  for (const name of windows ? [...PROCESS_KEYS, ...WINDOWS_KEYS] : PROCESS_KEYS) {
    const key = windows ? Object.keys(env).find(key => key.toLowerCase() === name.toLowerCase()) : name;
    const value = key === undefined ? undefined : env[key];
    if (value !== undefined) result[name] = value;
  }
  return result;
}

/** HOME alone does not isolate Windows credential/config discovery or Electron's appData. */
export function desktopProfileEnv(
  { home }: { home: string }, { platform = process.platform }: { platform?: string } = {},
): Record<string, string> {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const temp = paths.join(home, 'tmp');
  return {
    HOME: home, USERPROFILE: home, APPDATA: paths.join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: paths.join(home, 'AppData', 'Local'), XDG_CONFIG_HOME: paths.join(home, '.config'),
    XDG_DATA_HOME: paths.join(home, '.local', 'share'), XDG_CACHE_HOME: paths.join(home, '.cache'),
    TMPDIR: temp, TMP: temp, TEMP: temp,
  };
}

/** Create only the disposable directories the fixture passes to Electron and its CLI children. */
export function prepareDesktopProfile({ home }: { home: string }, _optional = {}): Record<string, string> {
  const env = desktopProfileEnv({ home });
  for (const dir of new Set([...Object.values(env), path.join(home, 'Documents')])) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return env;
}

/** Fixture flags may override defaults; profile locations always follow the selected scratch HOME. */
export function desktopLaunchEnv(
  { home, userDataDir, siteKey }: { home: string; userDataDir: string; siteKey: string },
  { env = {}, runnerEnv = process.env, platform = process.platform }: {
    env?: Record<string, string>; runnerEnv?: NodeJS.ProcessEnv; platform?: string;
  } = {},
): Record<string, string> {
  return {
    ...scrubbedDesktopEnv({ env: runnerEnv }, { platform }),
    TOVU_DESKTOP_USER_DATA_DIR: userDataDir, TOVU_DESKTOP_UI: 'runner',
    TOVU_DESKTOP_SITE_DIR: '', TOVU_DESKTOP_SITE_DIRS: '', TOVU_DESKTOP_URL: '',
    TOVU_DESKTOP_DISABLE_UPDATER: '1', TOVU_SITE_KEY: siteKey,
    TOVU_DISABLE_DEV_TLS: '1', TOVU_ADMIN_DEV_PORT: '0',
    ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', GEMINI_API_KEY: '', GOOGLE_API_KEY: '',
    ...env,
    // A fixture's HOME override must also move Windows/XDG state and temp files into that home.
    ...desktopProfileEnv({ home: env.HOME ?? home }, { platform }),
  };
}

/** Resolve symlinks even when a requested directory has not been created yet. */
export function canonicalDesktopPath({ dir }: { dir: string }, _optional = {}): string {
  const absolute = path.resolve(dir);
  if (fs.existsSync(absolute)) return fs.realpathSync(absolute);
  const parent = path.dirname(absolute);
  return parent === absolute ? absolute : path.join(canonicalDesktopPath({ dir: parent }), path.basename(absolute));
}

function realProfileDirs(
  { home, env, platform }: { home: string; env: NodeJS.ProcessEnv; platform: string }, _optional = {},
): string[] {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  let appData = paths.join(home, 'Library', 'Application Support');
  if (platform === 'win32') appData = env.APPDATA || paths.join(home, 'AppData', 'Roaming');
  if (platform === 'linux') appData = env.XDG_CONFIG_HOME || paths.join(home, '.config');
  return ['tovu-desktop', 'Tovu'].map(name => paths.join(appData, name));
}

/** Refuse real Electron userData, descendants and symlink aliases before any fixture writes. */
export function refuseRealUserData(
  { userDataDir }: { userDataDir: string },
  { platform = process.platform, home = os.homedir(), env = process.env, canonicalize = canonicalDesktopPath }: {
    platform?: string; home?: string; env?: NodeJS.ProcessEnv; canonicalize?: typeof canonicalDesktopPath;
  } = {},
): void {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const normalize = (dir: string) => {
    const canonical = canonicalize({ dir });
    return platform === 'win32' ? canonical.toLowerCase() : canonical;
  };
  const requested = normalize(userDataDir);
  for (const realDir of realProfileDirs({ home, env, platform })) {
    const real = normalize(realDir);
    if (requested === real || requested.startsWith(`${real}${paths.sep}`)) {
      throw new Error(`e2e isolation failure: userData is inside the real ${realDir}. Refusing to continue.`);
    }
  }
}

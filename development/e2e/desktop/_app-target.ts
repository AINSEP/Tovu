import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { extractFile } from "@electron/asar";

/** Runner-only switch; never copied into the app's scrubbed environment. */
export const IS_PACKAGED_DESKTOP = Boolean(process.env.TOVU_DESKTOP_E2E_APP);

interface PackagedDesktopApp {
  inputPath: string;
  bundlePath: string;
  executablePath: string;
  version: string;
  payloadRoot: string;
}

/** Read XML or binary plists with macOS's own reader rather than assuming an XML layout. */
function plistString({ plistPath, key }: { plistPath: string; key: string }, _optional = {}): string {
  try {
    const value = execFileSync("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, plistPath], { encoding: "utf8" }).trim();
    if (!value) throw new Error("empty value");
    return value;
  } catch (cause) {
    throw new Error(`desktop journeys: cannot read ${key} from ${plistPath}.`, { cause });
  }
}

interface TargetOptions {
  platform?: string;
  readPlist?: typeof plistString;
}

function requireTargetPath({ target, kind }: { target: string; kind: 'file' | 'directory' }, _optional = {}): void {
  let valid = false;
  try { valid = kind === 'file' ? fs.statSync(target).isFile() : fs.statSync(target).isDirectory(); }
  catch { /* Report the specific candidate resource rather than a raw filesystem exception. */ }
  if (!valid) throw new Error(`desktop journeys: missing or invalid ${kind === 'file' ? 'executable file' : 'payload directory'}: ${target}`);
}

/** Read the shell's version, never the checkout or independently versioned server payload. */
function windowsDesktopVersion({ resources }: { resources: string }, _optional = {}): string {
  const archive = path.join(resources, 'app.asar');
  let manifest: { name?: unknown; version?: unknown } | null;
  try { manifest = JSON.parse(extractFile(archive, 'package.json').toString('utf8')); }
  catch (cause) { throw new Error(`desktop journeys: cannot read desktop package.json from ${archive}. Reinstall the candidate.`, { cause }); }
  if (manifest?.name !== 'tovu-desktop' || typeof manifest.version !== 'string' || !manifest.version.trim()) {
    throw new Error(`desktop journeys: invalid desktop identity in ${archive}. Expected tovu-desktop with a non-empty version.`);
  }
  return manifest.version;
}

function windowsApp({ inputPath }: { inputPath: string }, _optional = {}): PackagedDesktopApp {
  if (path.basename(inputPath).toLowerCase() !== 'tovu.exe') {
    throw new Error(`desktop journeys: TOVU_DESKTOP_E2E_APP must name the installed Tovu.exe, not its installer: ${inputPath}`);
  }
  const bundlePath = path.dirname(inputPath);
  const resources = path.join(bundlePath, 'resources');
  const payloadRoot = path.join(resources, 'tovu');
  requireTargetPath({ target: inputPath, kind: 'file' });
  // Windows executable permissions come from ACLs; Unix X_OK bits are not a launch contract.
  fs.accessSync(inputPath, fs.constants.R_OK);
  requireTargetPath({ target: payloadRoot, kind: 'directory' });
  return { inputPath, bundlePath, executablePath: inputPath, version: windowsDesktopVersion({ resources }), payloadRoot };
}

function macApp({ inputPath, readPlist }: { inputPath: string; readPlist: typeof plistString }, _optional = {}): PackagedDesktopApp {
  const isBundle = path.extname(inputPath).toLowerCase() === ".app";
  const bundlePath = isBundle ? inputPath : path.resolve(inputPath, "..", "..", "..");
  if (path.extname(bundlePath).toLowerCase() !== ".app" ||
      (!isBundle && path.dirname(inputPath) !== path.join(bundlePath, "Contents", "MacOS"))) {
    throw new Error(`desktop journeys: TOVU_DESKTOP_E2E_APP must name a .app bundle or its Contents/MacOS binary: ${inputPath}`);
  }
  const plistPath = path.join(bundlePath, "Contents", "Info.plist");
  const executable = readPlist({ plistPath, key: "CFBundleExecutable" });
  if (!executable || executable === "." || executable === ".." || /[/\\]/.test(executable)) {
    throw new Error(`desktop journeys: invalid CFBundleExecutable in ${plistPath}: ${executable}`);
  }
  const executablePath = path.join(bundlePath, "Contents", "MacOS", executable);
  if (!isBundle && inputPath !== executablePath) {
    throw new Error(`desktop journeys: ${inputPath} is not the bundle's CFBundleExecutable (${executablePath}).`);
  }
  requireTargetPath({ target: executablePath, kind: 'file' });
  fs.accessSync(executablePath, fs.constants.X_OK);
  const payloadRoot = path.join(bundlePath, "Contents", "Resources", "tovu");
  requireTargetPath({ target: payloadRoot, kind: 'directory' });
  return {
    inputPath,
    bundlePath,
    executablePath,
    version: readPlist({ plistPath, key: "CFBundleShortVersionString" }),
    payloadRoot,
  };
}

/** Resolve the installed candidate without starting Electron or modifying the installed files. */
export function resolvePackagedDesktopApp(
  { appPath }: { appPath: string },
  { platform = process.platform, readPlist = plistString }: TargetOptions = {},
): PackagedDesktopApp {
  const inputPath = path.resolve(appPath);
  return platform === 'win32' ? windowsApp({ inputPath }) : macApp({ inputPath, readPlist });
}

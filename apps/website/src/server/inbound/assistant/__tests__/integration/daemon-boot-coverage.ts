import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

type DaemonBootCapture = {
  coverageDir: string;
  scenario: "invalid-port" | "stdin-eof" | "stdin-eof-ignored";
  pid: number | undefined;
  entryPath: string;
  exitCode: number | null;
  signalCode: NodeJS.Signals | null;
};

// A not-yet-created output path can still pass through a symlink into the parent aggregate.
function canonicalPath({ target }: { target: string }, _optional = {}): string {
  const absolute = path.resolve(target);
  if (existsSync(absolute)) return realpathSync(absolute);
  return path.join(canonicalPath({ target: path.dirname(absolute) }), path.basename(absolute));
}

function containsPath({ parent, child }: { parent: string; child: string }, _optional = {}): boolean {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function requireSeparatePaths({ artifactRoot, other, label }: {
  artifactRoot: string; other: string | undefined; label: string;
}, _optional = {}): void {
  if (!other) return;
  const target = canonicalPath({ target: artifactRoot });
  const source = canonicalPath({ target: other });
  if (containsPath({ parent: target, child: source }) || containsPath({ parent: source, child: target })) {
    throw new Error(`Daemon boot artifacts must be separate from ${label}`);
  }
}

function scriptUrl({ value }: { value: unknown }, _optional = {}): string {
  if (value === null || typeof value !== "object" || !("url" in value) || typeof value.url !== "string") {
    throw new Error("V8 script is missing its URL");
  }
  return value.url;
}

function hasEntry({ coverageDir, name, entryUrl }: {
  coverageDir: string; name: string; entryUrl: string;
}, _optional = {}): boolean {
  try {
    const image = JSON.parse(readFileSync(path.join(coverageDir, name), "utf8")) as { result?: unknown } | null;
    if (!Array.isArray(image?.result)) throw new Error("V8 image is missing its script list");
    return image.result.map((value: unknown) => scriptUrl({ value })).includes(entryUrl);
  } catch {
    // Raw parser/IO errors can include paths or contents; name only the generated image.
    throw new Error(`Unreadable daemon V8 image ${name}`);
  }
}

/** Daemon-boot fixture evidence only. Keep raw images/source maps for separate cloud attribution;
 * never merge these child instantiations into the Node test runner's parent images. */
export function preserveDaemonBootCoverage(
  { coverageDir, scenario, pid, entryPath, exitCode, signalCode }: DaemonBootCapture,
  { artifactRoot = process.env.TOVU_DAEMON_BOOT_COVERAGE_DIR, parentCoverageDir = process.env.NODE_V8_COVERAGE } = {},
): string | undefined {
  if (!artifactRoot) return undefined;
  requireSeparatePaths({ artifactRoot, other: coverageDir, label: "temporary child coverage" });
  requireSeparatePaths({ artifactRoot, other: parentCoverageDir, label: "parent coverage" });
  if (pid === undefined) throw new Error("Daemon boot coverage cannot attribute a child without a PID");
  const profiles = readdirSync(coverageDir).filter(name => new RegExp(`^coverage-${pid}-\\d+-\\d+\\.json$`).test(name)).sort();
  if (profiles.length === 0) throw new Error(`No V8 coverage images for daemon PID ${pid}`);
  const entryUrl = pathToFileURL(entryPath).href;
  const entryProfiles = profiles.filter(name => hasEntry({ coverageDir, name, entryUrl }));
  if (entryProfiles.length === 0) throw new Error(`No daemon entry point in V8 coverage for PID ${pid}`);
  mkdirSync(artifactRoot, { recursive: true });
  const destination = mkdtempSync(path.join(artifactRoot, `${scenario}-${pid}-`));
  for (const name of profiles) copyFileSync(path.join(coverageDir, name), path.join(destination, name));
  writeFileSync(path.join(destination, "manifest.json"), JSON.stringify({
    version: 1, scenario, pid, entryUrl, exitCode, signalCode, profiles, entryProfiles,
  }, null, 2) + "\n");
  return destination;
}

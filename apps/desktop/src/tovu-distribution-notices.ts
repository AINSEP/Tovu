/** Fixed Tovu redistribution inputs. Registry dependency discovery belongs in Jini; these
 * checkout paths and electron-builder destinations belong to this application's composition. */
import { cpSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

interface TovuNoticeFs {
  lstatSync(file: string): { isFile(): boolean };
  readFileSync(file: string): Buffer;
}

interface TovuNoticeStageFs extends TovuNoticeFs {
  cpSync(source: string, destination: string): void;
  mkdirSync(directory: string, options: { recursive: true }): unknown;
}

interface TovuNoticeLayout {
  repoRoot: string;
  stagedLicensesDir: string;
}

const TOVU_NOTICES = [
  { source: "LICENSE", name: "LICENSE.tovu.txt" },
  { source: "NOTICE", name: "NOTICE.tovu.txt" },
  { source: "apps/site-chat/public/remixicon-LICENSE.md", name: "LICENSE.remixicon.txt" },
] as const;

function readTovuNotice({ file, fs }: { file: string; fs: TovuNoticeFs }, _optional = {}): { bytes: Buffer } | { failure: string } {
  const failure = `${file} (missing, unreadable, or not a regular file)`;
  try {
    if (!fs.lstatSync(file).isFile()) return { failure };
    const bytes = fs.readFileSync(file);
    return bytes.length === 0 ? { failure: `${file} (Tovu distribution notice is empty)` } : { bytes };
  } catch {
    return { failure };
  }
}

/** Validate every source before writing, so a missing last input cannot refresh only part
 * of the attribution set. Electron staging owns clearing the directory; keep its notices. */
export function stageTovuNotices(
  { repoRoot, stagedLicensesDir }: TovuNoticeLayout,
  { fs = { cpSync, lstatSync, mkdirSync, readFileSync } }: { fs?: TovuNoticeStageFs } = {},
): void {
  for (const notice of TOVU_NOTICES) {
    const result = readTovuNotice({ file: path.join(repoRoot, notice.source), fs });
    if ("failure" in result) throw new Error(`${result.failure}. Restore the Tovu distribution notice before staging.`);
  }
  try {
    fs.mkdirSync(stagedLicensesDir, { recursive: true });
    for (const notice of TOVU_NOTICES) fs.cpSync(path.join(repoRoot, notice.source), path.join(stagedLicensesDir, notice.name));
  } catch {
    throw new Error(`Could not copy Tovu distribution notices into ${stagedLicensesDir}. Check that the staging folder is writable and run staging again.`);
  }
}

/** Source bytes anchor both staging and packages: a matching pair of stale copies is insufficient.
 * Every resources dir is supplied by the existing package verifier, including explicit probes. */
export function packagedTovuNoticeFailures(
  { repoRoot, stagedLicensesDir, resourcesDirs }: TovuNoticeLayout & { resourcesDirs: string[] },
  { fs = { lstatSync, readFileSync } }: { fs?: TovuNoticeFs } = {},
): string[] {
  const failures: string[] = [];
  const destinations = [stagedLicensesDir, ...resourcesDirs.map(dir => path.join(dir, "licenses"))];
  for (const notice of TOVU_NOTICES) {
    const source = readTovuNotice({ file: path.join(repoRoot, notice.source), fs });
    if ("failure" in source) { failures.push(source.failure); continue; }
    for (const dir of destinations) {
      const file = path.join(dir, notice.name);
      const copy = readTovuNotice({ file, fs });
      if ("failure" in copy) failures.push(copy.failure);
      else if (!copy.bytes.equals(source.bytes)) failures.push(`${file} (differs from current Tovu source notice)`);
    }
  }
  return failures;
}

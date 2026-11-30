/** Tovu's extraResources notices must survive packaging, not just staging. Electron-builder
 * warns rather than fails when a source is absent (SI-0133-no-electron-licenses). */
import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";

interface NoticeFs {
  lstatSync(file: string): { isFile(): boolean };
  readFileSync(file: string): Buffer;
}

const NOTICE_FILES = ["LICENSE.electron.txt", "LICENSES.chromium.html"] as const;

function readNotice({ file, fs }: { file: string; fs: NoticeFs }, _optional = {}): { bytes: Buffer } | { failure: string } {
  const failure = `${file} (missing, unreadable, or not a regular file)`;
  try {
    if (!fs.lstatSync(file).isFile()) return { failure };
    return { bytes: fs.readFileSync(file) };
  } catch {
    return { failure };
  }
}

/** Compare bytes with this build's staged originals: file existence and size alone also pass
 * stale or truncated notices. Paths and reasons are reported; notice contents never are. */
export function packagedElectronNoticeFailures(
  { resourcesDirs, stagedLicensesDir }: { resourcesDirs: string[]; stagedLicensesDir: string },
  { fs = { lstatSync, readFileSync } }: { fs?: NoticeFs } = {},
): string[] {
  const failures: string[] = [];
  for (const name of NOTICE_FILES) {
    const source = path.join(stagedLicensesDir, name);
    const staged = readNotice({ file: source, fs });
    if ("failure" in staged) { failures.push(staged.failure); continue; }
    if (staged.bytes.length === 0) { failures.push(`${source} (staged Electron notice is empty)`); continue; }
    for (const dir of resourcesDirs) {
      const file = path.join(dir, "licenses", name);
      const packaged = readNotice({ file, fs });
      if ("failure" in packaged) failures.push(packaged.failure);
      else if (!packaged.bytes.equals(staged.bytes)) failures.push(`${file} (differs from staged Electron notice)`);
    }
  }
  return failures;
}

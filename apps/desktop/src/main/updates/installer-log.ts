import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function macInstallerLog(): string | undefined {
  return process.platform === "darwin"
    ? path.join(os.homedir(), "Library", "Caches", "com.tovu.desktop.ShipIt", "ShipIt_stderr.log")
    : undefined;
}

function reportInstallerRead(error: unknown) {
  // The log may be absent before the installer starts. Never include its contents or path.
  if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
    console.warn("Installer status unavailable", error instanceof Error ? error.name : "unknown error");
  }
}

export function installerLogOffset(file: string | undefined): number | undefined {
  if (!file) return undefined;
  try { return fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0; }
  catch (error) { reportInstallerRead(error); return undefined; }
}

/** ShipIt outlives the app. Only a final cancellation in this handoff's new bytes ends the wait. */
export function installerCancelled({ file, offset }: { file?: string; offset?: number }): boolean {
  if (!file || offset === undefined || !Number.isSafeInteger(offset) || offset < 0) return false;
  try {
    const end = fs.statSync(file).size;
    if (end <= offset) return false;
    const buffer = Buffer.alloc(Math.min(end - offset, 4096));
    const fd = fs.openSync(file, "r");
    try {
      if (fs.readSync(fd, buffer, 0, buffer.length, end - buffer.length) !== buffer.length) return false;
    } finally { fs.closeSync(fd); }
    const tail = buffer.toString("utf8").trimEnd();
    return tail.endsWith("ShipIt quitting") && tail.lastIndexOf("Installation cancelled:") >
      Math.max(tail.lastIndexOf("Detected this as an install request"), tail.lastIndexOf("Resuming installation attempt"));
  } catch (error) { reportInstallerRead(error); return false; }
}

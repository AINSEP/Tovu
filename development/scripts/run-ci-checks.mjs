import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/** Run independent checks to completion, including after a command cannot start. */
export function runChecks({ commands }, { cwd = process.cwd() } = {}) {
  let failed = false;
  for (const command of commands) {
    process.stdout.write(`\n> ${command}\n`);
    const result = spawnSync(command, { cwd, shell: true, stdio: "inherit" });
    if (result.status !== 0) {
      const reason = result.error?.message ?? result.signal ?? `exit ${result.status}`;
      process.stderr.write(`Check failed (${reason}): ${command}\n`);
      failed = true;
    }
  }
  return Number(failed);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = runChecks({ commands: process.argv.slice(2) });
}

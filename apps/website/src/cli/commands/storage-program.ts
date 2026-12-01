import type { Command } from "commander";
import { runStorageMoveCommand } from "./storage-move.js";
import { runStorageReportCli } from "./storage-report.js";
import { runStorageCapabilitiesCommand, runStorageCleanCli } from "./storage-maintenance.js";

/** The storage report, move, clean and capabilities commands. */

type Stdout = { write(chunk: string): unknown };

export interface StorageProgramRequired {
  program: Command;
  stdout: Stdout;
  /** Read by `report` only (the storage kind and its connection-string variable). */
  env: NodeJS.ProcessEnv;
  /** Where an action's exit code goes; the real program sets `process.exitCode`. */
  setExitCode: (code: number) => void;
}

/**
 * Registers the `storage` group on `program`.
 * @complexity O(1).
 */
export function registerStorageCommands(
  { program, stdout, env, setExitCode }: StorageProgramRequired,
  _optional: Record<string, never> = {},
): void {
  const storage = program
    .command("storage")
    .description("see how much disk a site uses, or change where it keeps its data");
  storage
    .command("report")
    .description("show how much disk a website folder uses, by category; read-only, safe while the site runs")
    .argument("<dir>", "site directory")
    .option("--json", "print one JSON document")
    .action(async (dir: string, options: { json?: boolean }) => {
      await runStorageReportCli({ dir, stdout, env }, { json: options.json === true });
    });
  storage
    .command("move")
    .description("move a stopped PGlite site onto an empty Postgres database (the PGlite data dir is kept)")
    .argument("<dir>", "site directory")
    .requiredOption("--to <kind>", "the new storage: postgres")
    .option("--storage-env <name>", "read the connection string from this environment variable, and keep reading it there (default: asked for once and sealed in the site folder)")
    .action(async (dir: string, options: { to?: string; storageEnv?: string }) => {
      await runStorageMoveCommand({ dir, to: options.to, storageEnv: options.storageEnv });
    });
  storage
    .command("clean")
    .description("remove what a STOPPED website no longer needs (expired share copies); never migrates or boots it")
    .argument("<dir>", "site directory")
    .option("--dry-run", "only measure what would be removed; deletes nothing (the default)")
    .option("--apply", "really delete what the preview lists; without it, clean only previews")
    .option("--json", "print one JSON document")
    .action(async (dir: string, options: { dryRun?: boolean; apply?: boolean; json?: boolean }) => {
      // Preview unless the owner explicitly opts in; `--dry-run` always wins over `--apply`.
      const result = await runStorageCleanCli({ dir, stdout }, { dryRun: options.apply !== true || options.dryRun === true, json: options.json === true });
      setExitCode(result.exitCode);
    });
  storage
    .command("capabilities")
    .description("list the storage operations this build can run")
    .option("--json", "print one JSON document")
    .action((options: { json?: boolean }) => {
      runStorageCapabilitiesCommand({ stdout }, { json: options.json === true });
    });
}

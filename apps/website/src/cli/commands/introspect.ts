import { ValidationError } from "../../platform/site-dir/index.js";
import type { CliManifest } from "@jini-ai/cli/introspection";
import { toMcpTools } from "@jini-ai/cli/introspection";

/**
 * @file SPEC-003 (added 2026-07-29, `CLI_INTROSPECT`) — formats `introspectProgram()`'s output
 * for `tovu introspect [--format commander|mcp]`.
 *
 * Architectural role:
 * `cli` layer. Formats stdout only, mirroring `commands/init.ts`/`commands/serve.ts` — never maps
 * errors to exit codes itself (`cli/errors.ts`'s job).
 */

export interface RunIntrospectCommandInput {
  /** Already-introspected manifest — `program.ts`'s action builds this from the live `Command` tree so this module never needs to import `program.ts` itself (would be circular). */
  manifest: CliManifest;
  format?: string;
}

const VALID_FORMATS = new Set(["commander", "mcp"]);

/** Default output port, wired at this composition edge; tests inject their own. */
const writeStdout = ({ message }: { message: string }, _optional = {}): void => {
  process.stdout.write(message);
};

/**
 * Run `tovu introspect [--format <commander|mcp>]`: print a JSON description of this CLI's real
 * command/argument/option surface — `commander` is the raw shape, `mcp` reshapes it into MCP tool
 * definitions for an agent (e.g. Tovu-Runner) driving `tovu` as a subprocess.
 *
 * @throws {ValidationError} `--format` is anything other than `"commander"` or `"mcp"`.
 * @complexity O(1) beyond `JSON.stringify`'s own cost over an already-built manifest.
 * @overallScore 100
 */
export async function runIntrospectCommand(
  input: RunIntrospectCommandInput,
  optional: { output?: (required: { message: string }, optional?: Record<string, never>) => void } = {}
): Promise<void> {
  const format = input.format ?? "commander";
  if (!VALID_FORMATS.has(format)) {
    throw new ValidationError({ message: `--format must be one of: commander, mcp (got "${format}")` });
  }

  const output = format === "mcp" ? toMcpTools({ manifest: input.manifest, toolNamePrefix: "tovu_" }) : input.manifest;
  (optional.output ?? writeStdout)({ message: `${JSON.stringify(output, null, 2)}\n` });
}

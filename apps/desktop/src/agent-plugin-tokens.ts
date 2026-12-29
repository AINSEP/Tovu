import { DesktopIpcRefusal } from "./desktop-ipc-failure.ts";
import { withExitStatus } from "./child-exit-status.ts";
/**
 * @file "+ Create website"'s optional "Connect services" step (2026-09-29): the same access-token
 * fields the admin's create form offers, delivered through Tovu's own CLI like everything else this
 * shell does to a site.
 *
 * - Which services are offered: `tovu agent-plugins token-sign-in --json` — the bundled Agent Plugins
 *   that declare token sign-in. Nothing here names a vendor.
 * - The tokens themselves go to `tovu init --agent-plugin-tokens-stdin` (`site-dir-store.ts`), which
 *   checks each before creating the site and seals them for its first boot. This file only reads
 *   back the one `agent-plugin-tokens: saved|failed <ids>` line that command prints.
 *
 * No token is ever put on argv, in env, in a log line, or in an error message.
 */
import type { CreatedSiteRecord } from "./contracts/project.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn as nodeSpawn } from "node:child_process";
import type { SpawnOptions } from "node:child_process";
import type { Readable } from "node:stream";

import { decodeTokenSignInEntries, parsePluginTokenMap } from "@jini-ai/agent-plugins/connect";
// One engine-defined service the create form can offer a token field for.
import type { TokenMapLimits, TokenSignInPlugin } from "@jini-ai/agent-plugins/connect";

import { buildCliSpawnPlan, buildCliEnv, parseCliErrorLine } from "./tovu-server.ts";

interface ListChildLike {
  stdout: Readable;
  stderr: Readable;
  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  once(event: "error", listener: (error: Error) => void): void;
}

type ListSpawnFn = (command: string, args: string[], options: SpawnOptions) => ListChildLike;

const PLUGIN_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
/**
 * What `tovu init` re-checks, handed to the engine's validator: a plain object with at most eight entries,
 * each a plugin id `tovu init` accepts, mapped to a string it accepts.
 */
const TOKEN_LIMITS: TokenMapLimits = { pluginIdPattern: PLUGIN_ID_PATTERN, maxTokens: 8, maxTokenLength: 4096 };

/**
 * The create input's `agentPluginTokens`, trimmed, blanks dropped — `{}` when none. The renderer is
 * not trusted: anything that is not a small map of plugin ids to strings is refused, the same shape
 * `tovu init` re-checks.
 *
 * @throws {Error} a malformed map. The message names no token.
 * @complexity O(n) in the entry count (bounded).
 */
function cleanCreateTokens({ raw }: { raw: unknown }, _options = {}): Record<string, string> {
  const parsed = parsePluginTokenMap({ raw, limits: TOKEN_LIMITS }, {});
  if (!parsed.ok) throw new DesktopIpcRefusal("The access tokens for the new site were not in the expected shape. Nothing was created.");
  // The engine's result has no prototype so an id like `__proto__` is only a key; callers get an ordinary object.
  return { ...parsed.tokens };
}

/**
 * Tokens reach a site only through `tovu init`, which runs only for an EMPTY folder; adopting an
 * existing site would drop them silently, so that combination is refused.
 * @throws {Error} tokens were given and the picked folder already holds a site.
 */
function assertTokensCanReachFolder({ tokens, folderWasEmpty }: { tokens: Readonly<Record<string, string>>; folderWasEmpty: boolean }, _options = {}): void {
  if (Object.keys(tokens).length > 0 && !folderWasEmpty) {
    throw new DesktopIpcRefusal("That folder already holds a website, so the access tokens could not be added to it. Choose an empty folder, or leave the tokens empty and ask the site's assistant to connect the service.");
  }
}

/**
 * The `adoptSiteDir` options that hand `tokens` to `tovu init` and capture its output into `sink`,
 * or `{}` when there are none — so a create with no token runs exactly the command it always did.
 */
function initTokenOptions(
  tokens: Readonly<Record<string, string>>,
  sink: { output: string },
): { agentPluginTokens?: Readonly<Record<string, string>>; onInitOutput?: (input: { output: string }, options?: Record<string, never>) => void } {
  if (Object.keys(tokens).length === 0) return {};
  return { agentPluginTokens: tokens, onInitOutput: ({ output }, _options = {}) => { sink.output = output; } };
}

/** `record`, plus the token outcome `tovu init` printed when there was one. */
function withCreatedTokens<T extends object>({ record, initOutput }: { record: T; initOutput: string }, _options = {}): T & { agentPluginTokens?: NonNullable<CreatedSiteRecord["agentPluginTokens"]> } {
  const tokens = parseCreatedTokensLine({ output: initOutput });
  return tokens === null ? record : { ...record, agentPluginTokens: tokens };
}

/**
 * `tovu init`'s `agent-plugin-tokens: saved|failed <ids>` line, or `null` when it printed none (no
 * tokens were given).
 * @complexity O(n) in the output length.
 */
function parseCreatedTokensLine({ output }: { output: string }, _options = {}): NonNullable<CreatedSiteRecord["agentPluginTokens"]> | null {
  const match = /^agent-plugin-tokens: (saved|failed) ([a-z0-9,-]+)$/m.exec(output);
  if (!match || match[2] === undefined) return null;
  return { status: match[1] as NonNullable<CreatedSiteRecord["agentPluginTokens"]>["status"], pluginIds: match[2].split(",").filter(Boolean) };
}

/** Only well-formed entries survive: this list is rendered as links. */
function parsePluginList({ stdout }: { stdout: string }, _options = {}): TokenSignInPlugin[] {
  const line = stdout.split(/\r?\n/).reverse().find((candidate) => candidate.trim().startsWith("{"));
  const parsed = JSON.parse(line ?? "{}") as { plugins?: unknown };
  return [...decodeTokenSignInEntries({ entries: parsed.plugins, pluginIdPattern: PLUGIN_ID_PATTERN }, {})];
}

/**
 * Runs `tovu agent-plugins token-sign-in --json`. The CLI's import chain needs a site dir in its env
 * even for a command that touches none (`site-dir-store.ts`'s `initSiteDir` doc), so it is given a
 * fresh empty temp dir, removed afterwards.
 *
 * @throws {Error} the CLI failed; the create form then simply offers no services.
 * @complexity One CLI spawn.
 */
async function listTokenSignInPlugins(input: {
  repoRoot: string;
  cliMode?: "source" | "compiled";
  baseEnv?: NodeJS.ProcessEnv;
  spawnFn?: ListSpawnFn;
}): Promise<TokenSignInPlugin[]> {
  const spawnFn = input.spawnFn ?? (nodeSpawn as ListSpawnFn);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-token-sign-in-"));
  try {
    const plan = buildCliSpawnPlan({ repoRoot: input.repoRoot, cliMode: input.cliMode, cliArgs: ["agent-plugins", "token-sign-in", "--json"] });
    const child = spawnFn(plan.command, plan.args, { env: buildCliEnv({ baseEnv: input.baseEnv, siteDir: scratch }), stdio: ["ignore", "pipe", "pipe"] });
    const { code, signal, stdout, stderr } = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((resolve, reject) => {
      let out = "";
      let err = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk) => (out += chunk));
      child.stderr.on("data", (chunk) => (err += chunk));
      child.once("error", reject);
      child.once("exit", (exitCode, exitSignal) => resolve({ code: exitCode, signal: exitSignal, stdout: out, stderr: err }));
    });
    if (code !== 0) {
      const cliError = parseCliErrorLine({ text: stderr });
      const detail = cliError === null ? stderr.trim() : `${cliError.code}: ${cliError.message}`;
      throw new Error(`tovu agent-plugins token-sign-in failed: ${withExitStatus({ detail, code, signal })}`);
    }
    return parsePluginList({ stdout });
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

export { cleanCreateTokens, assertTokensCanReachFolder, initTokenOptions, withCreatedTokens, parseCreatedTokensLine, listTokenSignInPlugins };
export type { ListSpawnFn };

import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, parse, relative, resolve, sep } from "node:path";
import { buildDomainRegistrations, indexCatalogById, optionalNumber, refuseUnexpectedKeys, requireInputRecord, requireString, ToolInputError,
  type AgentToolDefinition, type DerivedRiskByToolId, type ToolContributor } from "@jini-ai/core";
import { isHostedAssistantRuntime } from "@tovu/contracts/assistant-native-fallbacks";
import { toolMetadata } from "#src/contracts/core/tool-metadata/local-file";
import { resolveHostSignals } from "#src/server/runtime/composition/host-signals";
import { readFsFile } from "./fs-files.js";

/**
 * @file `local_file_read`: a read-only, paged text read of ONE file anywhere on the owner's own machine,
 * by absolute path (owner decision 2026-12-10: local owner chats get full Mac read access; only secrets
 * stay blocked). It exists beside `fs_read_file` because that tool is bound to three named roots, has
 * no paging, and its schema is Jini's. The secret list is NOT repeated here: every read goes through
 * `readFsFile` and its `FS_FILES_DENYLIST` (`fs-files.ts`), the one place that decides what is never
 * readable. Only the Codex login file needs a path-shaped rule, which a filename pattern cannot express.
 * Local only: a hosted runtime registers nothing.
 */

export const LOCAL_FILE_READ_TOOL_ID = "local_file_read";
const DEFAULT_LINES = 400;
const MAX_LINES = 2_000;
// Bounds one reply independently of the line count (a single line can be a megabyte of minified code).
const MAX_REPLY_CHARS = 60_000;
const REFUSED = "Tovu cannot read that file: it is not allowed (credentials and keys are never readable), is not a plain text file, or does not exist.";

export const localFileAgentToolCatalog: AgentToolDefinition[] = [{
  name: LOCAL_FILE_READ_TOOL_ID,
  description: "Reads a plain-text file anywhere on this computer by absolute path (or ~/path), outside the site folders too, for example a skill or notes file in your home folder. Read-only, one file per call, returned in pages of lines: pass offset (1-based line) and limit, and continue from nextOffset. Credentials, keys and .env files are refused. Only available when Tovu runs on the owner's own computer.",
  sideEffects: "none",
  authorization: { permission: "admin.assistant.use" },
  inputSchema: { type: "object", required: ["path"], additionalProperties: false, properties: {
    path: { type: "string", description: "Absolute path, or one starting with ~/." },
    offset: { type: "integer", minimum: 1, description: "First line to return (1-based). Default 1." },
    limit: { type: "integer", minimum: 1, maximum: MAX_LINES, clamp: true, description: `Most lines to return. Default ${DEFAULT_LINES}.` },
  } },
  inputExample: { path: "~/notes/todo.md", offset: 1, limit: 200 },
}];
const risk: DerivedRiskByToolId = new Map([[LOCAL_FILE_READ_TOOL_ID, "none"]]);

/** `~/.codex/auth.json` holds the Codex login; `auth.json` alone is too generic a name to deny everywhere. */
function isCodexLogin({ real }: { real: string }): boolean {
  const parts = real.split(sep);
  return parts.at(-1)?.toLowerCase() === "auth.json" && parts.at(-2)?.toLowerCase() === ".codex";
}

function expandHome({ path, homeDir }: { path: string; homeDir: string }): string {
  return path === "~" || path.startsWith("~/") || path.startsWith("~\\") ? resolve(homeDir, path.slice(2)) : path;
}

interface LocalFileRead { path: string; content: string; startLine: number; endLine: number; totalLines: number; nextOffset?: number; truncated: boolean }

/**
 * Reads one page of a local text file. The path is realpath'd first so every symlink is replaced by its
 * target, and the deny list then judges the target's own segments and name: a link named `notes.txt`
 * that points into `~/.ssh` is refused like `~/.ssh` itself.
 * @throws {ToolInputError} Relative path, or any refusal (denied, missing, directory, binary, too large).
 * @complexity O(n) in the file size, bounded by the reader's 1 MB cap.
 */
export function readLocalTextFile(
  { path, offset = 1, limit = DEFAULT_LINES }: { path: string; offset?: number; limit?: number },
  { homeDir = homedir() }: { homeDir?: string } = {},
): LocalFileRead {
  const expanded = expandHome({ path, homeDir });
  if (!isAbsolute(expanded)) throw new ToolInputError({ message: "Give an absolute path (or one starting with ~/)." });
  let real: string;
  try { real = realpathSync(expanded); } catch { throw new ToolInputError({ message: REFUSED }); }
  if (isCodexLogin({ real })) throw new ToolInputError({ message: REFUSED });
  const rootPath = parse(real).root;
  let text: string;
  // Every reader failure (denied, directory, binary, over the size cap) gets the same plain refusal.
  try { text = readFsFile({ rootPath, relativePath: relative(rootPath, real) }).content; } catch { throw new ToolInputError({ message: REFUSED }); }
  const lines = text.split("\n");
  const start = Math.max(1, Math.floor(offset));
  let content = lines.slice(start - 1, start - 1 + Math.min(MAX_LINES, Math.max(1, Math.floor(limit)))).join("\n");
  let shown = content === "" ? 0 : content.split("\n").length;
  const cut = content.length > MAX_REPLY_CHARS;
  if (cut) { content = content.slice(0, content.lastIndexOf("\n", MAX_REPLY_CHARS) + 1 || MAX_REPLY_CHARS).replace(/\n$/, ""); shown = content.split("\n").length; }
  const endLine = start + shown - 1;
  const more = endLine < lines.length;
  return { path: real, content, startLine: start, endLine, totalLines: lines.length, ...(more ? { nextOffset: endLine + 1 } : {}), truncated: more };
}

/**
 * The `local-files` contributor. Hosted runtimes get no descriptor at all; a local call is owner-only
 * (a full-machine read is the owner's, not any admin's).
 */
export function contributeLocalFileTools(
  { env = process.env, homeDir }: { env?: NodeJS.ProcessEnv; homeDir?: string } = {},
): ToolContributor<{ ownerPrincipalId?: Promise<string> }, unknown> {
  const domain = "local-files";
  return { domain, risk, build: deps => {
    if (isHostedAssistantRuntime({ env }, { hostSignals: resolveHostSignals({ env }) })) return [];
    return buildDomainRegistrations({ domain, catalogModule: "features/fs-files/local-file-tool.ts", catalog: indexCatalogById({ catalog: localFileAgentToolCatalog }), derivedRisk: risk, metadata: toolMetadata, handlers: {
      [LOCAL_FILE_READ_TOOL_ID]: async ctx => {
        if (!deps.ownerPrincipalId || ctx.principal.id !== await deps.ownerPrincipalId) {
          throw new ToolInputError({ message: "Only the site owner on their own computer can read local files." });
        }
        const input = requireInputRecord({ input: ctx.input });
        refuseUnexpectedKeys({ input, allowed: ["path", "offset", "limit"] });
        return readLocalTextFile({ path: requireString({ input, key: "path" }), offset: optionalNumber({ input, key: "offset" }), limit: optionalNumber({ input, key: "limit" }) }, { homeDir });
      },
    } });
  } };
}

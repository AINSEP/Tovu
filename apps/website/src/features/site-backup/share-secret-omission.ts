import type { BundledExportFilePolicy } from "@jini-ai/devops/backup/site/bundled-export-file-policy";
import type { CredentialWarning } from "@jini-ai/devops/backup/site/credential-warnings";
import { AGENT_BEHAVIOR_SWITCHES } from "@tovu/contracts/agent-behavior";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";
import { archiveSecretScanPath, runtimeToArchivePath } from "./archive-paths.js";
import type { SiteSharePlanContent } from "./plan-content.js";
import { requireShareSecretFree } from "./share-file-policy.js";
import { readPlannedFile } from "./sources.js";

/**
 * @file Leaves files that seem to hold a password or key out of a share. Detection is the share's own
 * scan (`requireShareSecretFree`); only the choice to drop the file instead of warning lives here.
 */

/** Only extension files can be left out. Media and settings.json are referenced by the exported
 *  database and manifest, so dropping one breaks the import; their warnings still stop the export. */
const CAN_LEAVE_OUT = /^(?:themes|plugins|agent-plugins|skills)\//;
const MAX_NAMED = 20;

type Plugins = NonNullable<SiteSharePlanContent["plugins"]>;
type ArchiveEntry = { path: string; bytes: Uint8Array; plugins: Plugins };

function seemsToHoldSecret({ path, bytes, plugins }: ArchiveEntry, _options = {}): boolean {
  const credentialWarnings: CredentialWarning[] = [];
  requireShareSecretFree({ path: archiveSecretScanPath({ path, plugins }), bytes }, { shownPath: path, credentialWarnings });
  return credentialWarnings.length > 0;
}

/** Unchanged bundled files are exempt from the scan, the same as in the ZIP builder. */
async function mustLeaveOut(entry: ArchiveEntry, { bundledFilePolicy }: { bundledFilePolicy: BundledExportFilePolicy }): Promise<boolean> {
  if (!CAN_LEAVE_OUT.test(entry.path)) return false;
  if (await bundledFilePolicy({ path: entry.path, bytes: entry.bytes }) === "skip") return false;
  return seemsToHoldSecret(entry);
}

/** A stale or unreadable file is kept: the ZIP builder reads it again and refuses with its own reason. */
async function diskPathToLeaveOut({ file, plugins }: { file: SiteSharePlanContent["files"][number]; plugins: Plugins },
  { bundledFilePolicy }: { bundledFilePolicy: BundledExportFilePolicy }): Promise<string | null> {
  const path = runtimeToArchivePath({ path: file.path });
  if (path === null || !CAN_LEAVE_OUT.test(path)) return null;
  const loaded = await readPlannedFile(file);
  if (!loaded.ok) return null;
  return await mustLeaveOut({ path, bytes: loaded.bytes, plugins }, { bundledFilePolicy }) ? path : null;
}

/** Tells the exporter what is missing and how to include it; files are never dropped silently. */
function reportLeftOut({ paths }: { paths: readonly string[] }, { notices }: { notices?: string[] | undefined } = {}): void {
  if (paths.length === 0) return;
  const named = paths.slice(0, MAX_NAMED).map(path => redactSecretShapes({ text: path }).text).join(", ");
  const rest = paths.length > MAX_NAMED ? ` and ${paths.length - MAX_NAMED} more` : "";
  const setting = AGENT_BEHAVIOR_SWITCHES.find(({ key }) => key === "blockSecretLookingExports")?.label;
  notices?.push(`Left out because they seem to hold a password or key: ${named}${rest}. To include them, turn off "${setting}" in Settings > Agent behavior.`);
}

/** The plan without the files that seem to hold a password or key. O(files + bytes); reads each
 *  extension file once before the ZIP builder reads it again. Never touches the source files. */
export async function omitSecretFiles(required: { plan: SiteSharePlanContent; bundledFilePolicy: BundledExportFilePolicy },
  optional: { notices?: string[] | undefined; signal?: AbortSignal | undefined } = {}): Promise<SiteSharePlanContent> {
  const { plan, bundledFilePolicy } = required;
  const plugins = plan.plugins ?? [];
  const leftOut: string[] = [];
  let removedBytes = 0;
  const bufferedFiles: NonNullable<SiteSharePlanContent["bufferedFiles"]>[number][] = [];
  for (const file of plan.bufferedFiles ?? []) {
    optional.signal?.throwIfAborted();
    if (!await mustLeaveOut({ path: file.path, bytes: file.content, plugins }, { bundledFilePolicy })) { bufferedFiles.push(file); continue; }
    leftOut.push(file.path); removedBytes += file.content.length;
  }
  const files: SiteSharePlanContent["files"][number][] = [];
  for (const file of plan.files) {
    optional.signal?.throwIfAborted();
    const path = await diskPathToLeaveOut({ file, plugins }, { bundledFilePolicy });
    if (path === null) { files.push(file); continue; }
    leftOut.push(path); removedBytes += file.bytes;
  }
  reportLeftOut({ paths: leftOut }, optional);
  return { ...plan, files, bufferedFiles, totalBytes: Math.max(0, plan.totalBytes - removedBytes) };
}

/** The static download's version: its files are already in memory and have no manifest to match. */
export function omitSecretStaticFiles<File extends { path: string; content: Uint8Array }>(required: { files: readonly File[] },
  optional: { notices?: string[] | undefined } = {}): File[] {
  const leftOut: string[] = [];
  const kept = required.files.filter(file => {
    if (!seemsToHoldSecret({ path: file.path, bytes: file.content, plugins: [] })) return true;
    leftOut.push(file.path);
    return false;
  });
  reportLeftOut({ paths: leftOut }, optional);
  return kept;
}

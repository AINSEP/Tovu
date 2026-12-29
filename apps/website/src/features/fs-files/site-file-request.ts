import { basename, dirname, isAbsolute, parse, relative, sep } from 'node:path';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolveFsFilePath } from './fs-files.js';
import { FsFilePathError } from "@jini-ai/platform/fs/guarded-reader";
import { orFallbackSync } from "@jini-ai/core/errors/idioms";
import { FS_ROOT_IDS, resolveFsRoots, type FsRootId } from './layout.js';
import { FS_FOLDER_READ_RECOVERY } from "@tovu/contracts/fs-folder-recovery";

/** The same owner/host decision the agent launch makes (`runFilesystemAccess` in
 *  `server/inbound/assistant/assistant-run-tool-policy.ts`), carried to the tool call. */
export type FilesystemAccess = "local-full" | "restricted";

interface SiteFileRequestDeps {
  workspaceId: string;
  siteBinding: { readonly dir: string };
  resolveRoots?: () => Record<FsRootId, string | undefined>;
  /** The in-flight call's access level; absent (BYOK, hosted, non-owner, direct tests) stays
   *  root-bound. Supplied by `assistant/admin-command-surface.ts` from the daemon call scope. */
  filesystemAccess?: () => FilesystemAccess;
}

/** Raised when `root` does not name one of {@link FS_ROOT_IDS} — a different `root` is exactly what
 *  would fix this, so it is a shape rejection like {@link FsFilePathError}. */
export class FsRootNotFoundError extends Error {
  constructor({ message }: { message: string }, _options = {}) {
    super(message);
    this.name = "FsRootNotFoundError";
  }
}

function isFsRootId({ value }: { value: string }, _optional = {}): boolean {
  return (FS_ROOT_IDS as readonly string[]).includes(value);
}

/**
 * Resolves `root` to its real absolute directory, refusing an unrecognized id outright rather than
 * letting an invalid string reach `resolveFsRoots`'s own record lookup as `undefined` — and refusing
 * a recognized id that resolved to `undefined` (today, only `custom` before an operator has set one)
 * with a message that tells the caller what would fix it, rather than throwing a raw lookup failure.
 */
function resolveRootPathOrThrow({ routeDeps, root }: { routeDeps: SiteFileRequestDeps; root: string }, _optional = {}): string {
  if (!isFsRootId({ value: root }, {})) {
    throw new FsRootNotFoundError({ message: `'${root}' is not a recognized root — expected one of: ${FS_ROOT_IDS.join(", ")}. ${FS_FOLDER_READ_RECOVERY}` }, {});
  }
  // Owner 2026-10-23 supersedes the September 10 broad-root decision for site-agent tools.
  // The catalog is descriptive; enforce here so direct and delegated executions share the gate.
  if (root === 'repo') throw new FsRootNotFoundError({ message: `repo is unavailable to site agents; use site or the owner-picked custom root. ${FS_FOLDER_READ_RECOVERY}` }, {});
  // The real resolver needs `workspaceId` to look up THIS workspace's persisted `custom` root
  // (`custom-root-store.ts` keys its map by it) — a test's own `resolveRoots` override ignores it.
  const roots = (routeDeps.resolveRoots ?? (() => resolveFsRoots({ siteDir: routeDeps.siteBinding.dir, workspaceId: routeDeps.workspaceId })))();
  const rootPath = roots[root as FsRootId];
  if (rootPath === undefined) {
    throw new FsRootNotFoundError({ message: `no folder has been set for the '${root}' root yet — ask the operator to set one from the chat composer, then retry. ${FS_FOLDER_READ_RECOVERY}` }, {});
  }
  return rootPath;
}

/** Whether a known root id currently resolves to a folder (only `custom` can be unset). */
function hasRootPath({ routeDeps, root }: { routeDeps: SiteFileRequestDeps; root: string }, _optional = {}): boolean {
  return orFallbackSync({ work: () => { resolveRootPathOrThrow({ routeDeps, root }, {}); return true; }, fallback: false, step: "Check a file root is set" });
}

/** Select the final read base separately from root-id lookup. Every target is checked again by
 * Jini's guarded reader during I/O. @throws FsFilePathError for an unsafe selected root.
 * @complexity O(path depth) for bounded containment checks; no file contents are read.
 */
function resolveReadScope({ siteDir, siteRoot, root, rootPath }: {
  siteDir: string; siteRoot: string; root: string; rootPath: string;
}, _options = {}): { rootPath: string; selectedRoot: string; inputRoot: string } {
  const fromSite = relative(siteDir, rootPath);
  // Owner s5 (2026-10-29): the persisted picked folder is an additional READ grant.
  // Keep the site base for in-site custom roots, so replacing a custom symlink cannot widen it.
  const externalPicked = root === 'custom' && (fromSite.split(sep).includes('..') || isAbsolute(fromSite));
  const ioRoot = externalPicked ? resolveFsFilePath({ rootPath, relativePath: '.' }) : siteRoot;
  const selectedRoot = resolveFsFilePath({ rootPath: ioRoot, relativePath: externalPicked ? '.' : fromSite || '.' });
  return { rootPath: ioRoot, selectedRoot, inputRoot: rootPath };
}

/** Whether `candidate` is lexically inside `rootPath` (a different Windows drive is not). */
function isInsideRoot({ rootPath, candidate }: { rootPath: string; candidate: string }, _optional = {}): boolean {
  const rel = relative(rootPath, candidate);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** Rebase an absolute path onto the narrowest root that still contains it: the selected root when
 *  it does (so a site's own parent folders never trip the deny list), else the filesystem root.
 *  Only a local owner call reaches this; the guarded reader still applies the deny list per segment.
 */
function resolveAbsoluteRead({ requestedPath, selectedRoot }: { requestedPath: string; selectedRoot: string }, _optional = {}): { rootPath: string; relativePath: string } {
  const rootPath = isInsideRoot({ rootPath: selectedRoot, candidate: requestedPath }) ? selectedRoot : parse(requestedPath).root;
  return { rootPath, relativePath: relative(rootPath, requestedPath) || '.' };
}

/** The three path facts one request needs: what the guarded reader resolves against, the path it
 *  receives, and the root reported back. Kept separate so the entry point stays one linear read.
 */
function readRequestPath({ requestedPath, scope, root, filesystemAccess }: {
  requestedPath: string;
  scope: { rootPath: string; selectedRoot: string; inputRoot: string };
  root: string;
  filesystemAccess: FilesystemAccess;
}, _optional = {}): { resolveRoot: string; path: string; ioRoot: string } {
  // Owner 2026-12-10: a local owner run reaches the whole machine, so an absolute path is its own
  // base. The guarded reader still applies the deny list to every segment under that base.
  if (filesystemAccess === 'local-full' && isAbsolute(requestedPath)) {
    const read = resolveAbsoluteRead({ requestedPath, selectedRoot: scope.selectedRoot }, {});
    return { resolveRoot: read.rootPath, path: read.relativePath, ioRoot: read.rootPath };
  }
  const path = root === 'custom' && isAbsolute(requestedPath) ? relative(scope.inputRoot, requestedPath) || '.' : requestedPath;
  return { resolveRoot: scope.selectedRoot, path, ioRoot: scope.rootPath };
}

/** `auth.json` is too common a name for the shared basename deny list, but inside `.codex` it is the
 *  Codex CLI's login, which local-full reads must never reach. A symlink to it is followed first. */
function isCodexLogin({ target }: { target: string }, _optional = {}): boolean {
  const real = orFallbackSync({ work: () => realpathSync(target), fallback: target, step: "Resolve a read target's real path" });
  return basename(real) === 'auth.json' && basename(dirname(real)) === '.codex';
}

/** Keep the site as the final I/O root for site reads. An external owner-picked folder uses its
 * canonical directory as the read base; no write authority is added. Jini checks the selected-root
 * contract and checks the target again during the actual read/list. Absolute/~/ paths are accepted
 * only for the picked folder, or for any folder on a local owner (non-hosted) call, and must pass
 * the same deny rules. O(path depth), bounded by reader limits.
 */
export function resolveSiteFileRequest({ routeDeps, root, relativePath }: {
  routeDeps: SiteFileRequestDeps; root: string; relativePath?: string;
}, { homeDir = homedir() }: { homeDir?: string } = {}): { rootPath: string; relativePath: string } {
  try {
    const siteRoot = resolveFsFilePath({ rootPath: routeDeps.siteBinding.dir, relativePath: '.' });
    const requestedPath = (relativePath ?? '.').replace(/^~\//, () => homeDir + sep);
    const filesystemAccess = routeDeps.filesystemAccess?.() ?? 'restricted';
    const lookupRoot = readLookupRoot({ routeDeps, root, requestedPath, filesystemAccess });
    const selected = resolveRootPathOrThrow({ routeDeps, root: lookupRoot }, {});
    const scope = resolveReadScope({ siteDir: routeDeps.siteBinding.dir, siteRoot, root: lookupRoot, rootPath: selected });
    const request = readRequestPath({ requestedPath, scope, root: lookupRoot, filesystemAccess }, {});
    const target = resolveFsFilePath({ rootPath: request.resolveRoot, relativePath: request.path });
    if (isCodexLogin({ target })) throw new FsFilePathError({ message: 'path is a credential file and is never readable' });
    return { rootPath: request.ioRoot, relativePath: relative(request.ioRoot, target) || '.' };
  } catch (error) {
    throw withReadRecovery(error);
  }
}

/** A path refusal carries the folder-read recovery sentence; any other failure passes through unchanged. */
function withReadRecovery(error: unknown): unknown {
  return error instanceof FsFilePathError ? new FsFilePathError({ message: `${error.message}. ${FS_FOLDER_READ_RECOVERY}` }) : error;
}

function readLookupRoot({ routeDeps, root, requestedPath, filesystemAccess }: {
  routeDeps: SiteFileRequestDeps; root: string; requestedPath: string; filesystemAccess: FilesystemAccess;
}, _optional = {}): string {
  // Owner 2026-12-16: a local owner run already reaches any absolute path, so an unpicked custom
  // root must not stop it; the read is based on the site instead and keeps every deny rule.
  const ownAbsolute = filesystemAccess === 'local-full' && isAbsolute(requestedPath);
  return ownAbsolute && root === 'custom' && !hasRootPath({ routeDeps, root }) ? 'site' : root;
}


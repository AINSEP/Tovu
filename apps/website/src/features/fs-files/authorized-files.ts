import { relative } from "node:path";
import { ToolInputError, requireString, type ToolExecutionContext } from "@jini-ai/core";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import { FS_FILES_READ_PERMISSION } from "@jini-ai/cms/fs-files/agent-tools";
import { inspectWriteTarget } from "@jini-ai/cms/fs-files/write-files";
import { openFsFileForRead, resolveFsFilePath } from "./fs-files.js";
import { resolvePickedFolder, type FsFilesToolDeps } from "./tool-registrations.js";

type ResolverDeps = {
  routeDeps: FsFilesToolDeps;
  findTheme(input: { themeId: string }): { dir: string };
};

export interface AuthorizedFiles {
  resolveFolder(input: { ctx: Pick<ToolExecutionContext, "principal">; source: Record<string, unknown> }): Promise<{
    rootPath: string;
    relativePath: string;
  }>;
  readFile(input: { rootPath: string; relativePath: string; maxBytes: number }): Promise<Buffer>;
}

export function bindAuthorizedFiles(deps: ResolverDeps): AuthorizedFiles {
  return {
    resolveFolder: input => resolveAssetSource({ deps, ...input }),
    readFile: readLocalFile,
  };
}

/** The folder a local source reads from. The picked folder uses fs_write_files' folder rule (it
 * lies outside the site); a theme must sit inside the site (owner 2026-10-23: site agents read only
 * this site). @throws Root, theme and containment refusals. @complexity O(path depth). */
function sourceFolder({ deps, source }: { deps: ResolverDeps; source: Record<string, unknown> }): string {
  const root = requireString({ input: source, key: "root" });
  const siteDir = deps.routeDeps.siteBinding.dir;
  if (root === "site") return siteDir;
  if (root === "picked") return resolvePickedFolder({ routeDeps: deps.routeDeps });
  if (root !== "theme") throw new ToolInputError({ message: "source.root must be site, picked, theme, media or url" });
  return resolveFsFilePath({ rootPath: siteDir, relativePath: relative(siteDir, deps.findTheme({ themeId: requireString({ input: source, key: "themeId" }) }).dir) });
}

/** Authorize and select a local source folder; callers lstat-walk each file before reading it.
 * @returns The folder and the requested relative path. @complexity O(path depth). */
async function resolveAssetSource({ deps, ctx, source }: { deps: ResolverDeps; ctx: Pick<ToolExecutionContext, "principal">; source: Record<string, unknown> }, _options = {}) {
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.routeDeps.authorize }), workspaceId: deps.routeDeps.workspaceId, principalId: ctx.principal.id, permission: FS_FILES_READ_PERMISSION }, { entityType: "fs-root", entityId: String(source.root) });
  return { rootPath: sourceFolder({ deps, source }), relativePath: requireString({ input: source, key: "path" }) };
}

/** One local file: the writer's lstat walk refuses every symlink (even one pointing inside), then
 * the guarded reader re-checks denylist/containment and the byte cap. @complexity O(bytes). */
async function readLocalFile({ rootPath, relativePath, maxBytes }: { rootPath: string; relativePath: string; maxBytes: number }, _options = {}): Promise<Buffer> {
  inspectWriteTarget({ folder: rootPath, path: relativePath, resolveFsFilePath });
  return Buffer.from(await openFsFileForRead({ rootPath, relativePath, maxBytes }));
}

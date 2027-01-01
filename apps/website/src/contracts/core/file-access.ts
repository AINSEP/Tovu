import type { ToolExecutionContext } from "@jini-ai/core";
import type { AuthorizeFn } from "@jini-ai/core/contracts/events";

export const FS_ROOT_IDS = ["repo", "site", "custom"] as const;

export type FsRootId = (typeof FS_ROOT_IDS)[number];

/** The same owner/host decision the agent launch makes (`runFilesystemAccess` in
 *  `server/inbound/assistant/assistant-run-tool-policy.ts`), carried to the tool call. */
export type FilesystemAccess = "local-full" | "restricted";

export interface AuthorizedFiles {
  resolveFolder(input: { ctx: Pick<ToolExecutionContext, "principal">; source: Record<string, unknown> }): Promise<{
    rootPath: string;
    relativePath: string;
  }>;
  readFile(input: { rootPath: string; relativePath: string; maxBytes: number }): Promise<Buffer>;
}

export interface FsFilesToolDeps {
  authorize: AuthorizeFn;
  workspaceId: string;
  siteBinding: { readonly dir: string };
  /**
   * Test seam — defaults to the real {@link resolveFsRoots}. Overriding this is how a test points
   * `fs_list_files`/`fs_read_file` at a temporary fixture tree instead of a real `sites/<name>/`
   * directory, mirroring `SiteEvidenceToolDeps.siteEvidenceBrowser`'s identical "optional field,
   * real implementation by default" shape: the real resolver reads the injected
   * site binding and this repo's own `content/` tree, which a unit test need not stage. A root mapped to `undefined` (only ever `custom`, unset — see
   * `layout.ts`'s `resolveFsRoots` doc) is refused by {@link resolveRootPathOrThrow} rather than
   * dereferenced.
   */
  resolveRoots?: () => Record<FsRootId, string | undefined>;
  /** The in-flight call's owner/host access level (see `site-file-request.ts`); absent stays
   *  root-bound. The daemon surface injects it from the same launch decision the CLI gets. */
  filesystemAccess?: () => FilesystemAccess;
}

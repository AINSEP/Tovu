import { fsCustomRootMetadata as metadata } from "#src/contracts/core/tool-metadata/index";
import { getCustomFsRootStatus, type CustomFsRootStoreOptional } from "@jini-ai/cms/fs-files/custom-root-store";
import { FS_FILES_READ_PERMISSION } from "@jini-ai/cms/fs-files/agent-tools";
import {
  adaptLegacyAuthorize, buildDomainRegistrations, indexCatalogById, refuseUnexpectedKeys, requireInputRecord, requireToolPermission,
  type AgentToolDefinition, type DerivedRiskByToolId, type ToolContributor, type ToolRegistration,
} from "@jini-ai/core";
import type { AuthorizeFn } from "@jini-ai/core/contracts/events";

/**
 * @file Reports the owner's extra file-access folder. Read only: choosing or removing that folder
 * grants access to part of this computer, so it stays on the admin screen.
 */

export interface FsCustomRootToolDeps {
  readonly workspaceId: string;
  readonly authorize: AuthorizeFn;
  readonly siteBinding: { readonly dir: string };
  /** Test seam; defaults to the booted site's directory, as the admin route does. */
  readonly storeOptional?: CustomFsRootStoreOptional;
}

const GET = "fs_files_get_custom_root";

export const fsCustomRootCatalog: readonly AgentToolDefinition[] = [
  { name: GET, sideEffects: "none", authorization: { permission: FS_FILES_READ_PERMISSION },
    description: "Read which extra folder on this computer the owner has opened to file tools, if any, and whether it still exists. Changing it is done on the admin screen.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} } },
];
export const fsCustomRootRisk: DerivedRiskByToolId = new Map([[GET, "none"]]);

export function buildFsCustomRootRegistrations(deps: FsCustomRootToolDeps, _optional = {}): ToolRegistration[] {
  return buildDomainRegistrations({
    domain: "fs-custom-root", catalogModule: "features/fs-files/custom-root-tool.ts", metadata,
    catalog: indexCatalogById({ catalog: fsCustomRootCatalog }), derivedRisk: fsCustomRootRisk,
    handlers: {
      [GET]: async ctx => {
        refuseUnexpectedKeys({ input: requireInputRecord({ input: ctx.input }), allowed: [] });
        await requireToolPermission(
          { authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: FS_FILES_READ_PERMISSION },
          { entityType: "site-directory" },
        );
        return getCustomFsRootStatus({ workspaceId: deps.workspaceId, optional: deps.storeOptional ?? { siteDir: deps.siteBinding.dir } });
      },
    },
  });
}

export function contributeFsCustomRootTools(_required: Record<string, never> = {}, _optional = {}): ToolContributor<FsCustomRootToolDeps, unknown> {
  return { domain: "fs-custom-root", build: deps => buildFsCustomRootRegistrations(deps), risk: fsCustomRootRisk };
}

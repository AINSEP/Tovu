import { WORKSPACE_ID } from "@jini-ai/admin/shell/lib/admin-http/config";
import { mediaApi } from "@/features/media/api/media-api";
import { postsApi } from "@/features/posts/posts-host-ports";
import { trashApi } from "@/features/trash/api/trash-api";
import { authenticatedAdminRequest } from "@/lib/admin-http/request";

/**
 * @file The "Update my copy" port: an uploaded newer copy of THIS site, compared and then applied
 * through the ordinary publishing routes. Contract: `docs/architecture/site-copy-updates.md`.
 * The server always updates the site whose admin is open, so no call here names a destination.
 */

export type SiteUpdateState = "new" | "unchanged" | "there" | "here" | "conflict" | "removed" | "blocked";

export interface SiteUpdateRow {
  entityType: string;
  entityId: string;
  key: string;
  state: SiteUpdateState;
  label: string | null;
  reason: string | null;
  /** Present only for a removed item whose kind has a Trash. */
  trash?: { input: { entityType: string; entityId: string } };
}

export interface SiteUpdatePreview {
  rows: SiteUpdateRow[];
  /** Code in the archive that is never installed. */
  code: string[];
  lastRun: { id: string; phase: string; startedAt: string } | null;
}

/** The publishing engine's own row: only `writes` decides whether the item changed. */
interface PublishRow { entityType: string; entityId: string; outcome: string; writes: boolean }
export interface SiteUpdatePlan { planId: string; planHash: string; details: { refused: boolean; rows: PublishRow[] } }
export interface SiteUpdateRun { id: string; phase: string; report: { rows: PublishRow[] } | null }
export interface SiteUpdateSelection { bundleId: string; overwriteEntityKeys: string[] }

export interface SiteUpdatePort {
  /** Compares without writing anything. */
  preview(required: { importId: string }): Promise<SiteUpdatePreview>;
  /** Saves the incoming bundle for publishing; applies nothing. */
  stage(required: { importId: string }): Promise<SiteUpdatePreview & { bundleId: string }>;
  plan(required: SiteUpdateSelection): Promise<SiteUpdatePlan>;
  confirm(required: { planId: string; planHash: string }): Promise<{ confirmationToken: string }>;
  execute(required: SiteUpdateSelection & { confirmationToken: string }): Promise<{ runId: string }>;
  readRun(required: { runId: string }): Promise<SiteUpdateRun>;
  trash(required: { entityType: string; entityId: string }): Promise<unknown>;
}

const ROOT = `/workspaces/${WORKSPACE_ID}`;
const PUBLISH = `${ROOT}/publish-content`;
const updatePath = (importId: string) => `${ROOT}/site-imports/${encodeURIComponent(importId)}/update`;

/** Posts, pages and images are moved to Trash by their own routes; the shared one refuses them. */
function moveToTrash({ entityType, entityId }: { entityType: string; entityId: string }): Promise<unknown> {
  switch (entityType) {
    case "post": return postsApi.deletePost({ id: entityId });
    case "media": return mediaApi.trashMedia({ id: entityId });
    default: return trashApi.trash({ type: entityType, id: entityId });
  }
}

export const defaultSiteUpdatePort: SiteUpdatePort = {
  preview: ({ importId }) => authenticatedAdminRequest({ method: "POST", path: `${updatePath(importId)}/plan`, body: {} }),
  stage: ({ importId }) => authenticatedAdminRequest({ method: "POST", path: updatePath(importId), body: {} }),
  plan: (selection) => authenticatedAdminRequest({ method: "POST", path: `${PUBLISH}/import/plan`, body: selection }),
  confirm: (plan) => authenticatedAdminRequest({ method: "POST", path: `${PUBLISH}/import/confirm`, body: plan }),
  execute: (input) => authenticatedAdminRequest({ method: "POST", path: `${PUBLISH}/import/execute`, body: input }),
  readRun: ({ runId }) => authenticatedAdminRequest({ method: "GET", path: `${PUBLISH}/runs/${encodeURIComponent(runId)}` }),
  trash: moveToTrash,
};

/** An in-memory {@link SiteUpdatePort} for tests; an operation the test did not describe rejects. */
export function createFakeSiteUpdatePort(overrides: Partial<SiteUpdatePort> = {}): SiteUpdatePort {
  const unexpected = (name: string) => () => Promise.reject(new Error(`${name} was not expected`));
  return {
    preview: unexpected("preview"), stage: unexpected("stage"), plan: unexpected("plan"), confirm: unexpected("confirm"),
    execute: unexpected("execute"), readRun: unexpected("readRun"), trash: unexpected("trash"),
    ...overrides,
  };
}

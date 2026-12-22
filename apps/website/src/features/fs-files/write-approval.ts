import { statSync } from "node:fs";
import { join } from "node:path";
import type { ApprovalPreconditionPort } from "@jini-ai/core";
import { approvalInputRecord, digestApprovalPrecondition } from "#src/contracts/core/approval-revision";
import { preparePickedFolderBatch, type FsFilesToolDeps } from "./tool-registrations.js";

/** Size and change time of an existing target; a new file has none. */
function existingRevision({ folder, path, overwrite }: { folder: string; path: string; overwrite: boolean }, _optional: Record<string, never> = {}) {
  if (!overwrite) return null;
  const stat = statSync(join(folder, path), { throwIfNoEntry: false });
  return stat ? [stat.size, stat.mtimeMs] : null;
}

/**
 * The revision an `fs_write_files` card stands for: the picked folder and, per file, whether it
 * already exists and that file's size and change time. Picking another folder, or a file being
 * created, replaced or edited while the card is open, makes the approval stale, so "add" is never
 * redeemed as "overwrite". The batch is validated by the same rule the write uses; nothing is written.
 * @complexity O(n·depth) lstats for n files, as `preparePickedFolderBatch`, plus one stat per overwrite.
 */
export function fsWriteFilesApproval(routeDeps: FsFilesToolDeps, _optional: Record<string, never> = {}): ApprovalPreconditionPort {
  return digestApprovalPrecondition({
    resourceKey: "fs-files.picked-folder",
    targetOf: () => "custom",
    read: ({ input }) => {
      const { folder, writes } = preparePickedFolderBatch({ routeDeps, files: approvalInputRecord({ input }).files });
      return { folder, writes: writes.map(write => [write.path, write.overwrite, existingRevision({ folder, path: write.path, overwrite: write.overwrite })]) };
    },
  });
}

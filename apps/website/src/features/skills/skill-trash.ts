import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { basename, join } from "node:path";
import type { SkillLayout } from "@jini-ai/agentic/skills/site/layout";
import { loadInstalledSkillToolSources } from "@jini-ai/agentic/skills/site/tool-registrations";
import { SkillInputError } from "@jini-ai/agentic/skills/install";
import { bindRemoveEntity, type TrashActor, type TrashPort } from "@jini-ai/cms/trash";
import { createDirectoryTrashAdapter, unhideIfRemoveThrows } from "@jini-ai/cms/trash/adapters/directory";
import { reportDirectoryRollbackFailure } from "#src/platform/observability/directory-rollback-reporter";

export const SKILL_TRASH_TYPE = "skill";

type SourceInput = Parameters<typeof loadInstalledSkillToolSources>[0];
interface SkillTrashLayout {
  skillLayout: SkillLayout;
  siteBinding: SourceInput["siteBinding"];
}

async function findSkill(
  { layout, workspaceId, toolId }: { layout: SkillTrashLayout; workspaceId: string; toolId: string }, _optional = {},
) {
  const sources = await loadInstalledSkillToolSources({ ...layout, workspaceId, includeDisabled: true });
  return sources.find(source => source.id === toolId);
}

export function createSkillTrashAdapter(layout: SkillTrashLayout, _optional = {}) {
  return createDirectoryTrashAdapter({
    entityType: SKILL_TRASH_TYPE,
    locate: async ({ workspaceId, entityId }) => {
      const liveParent = layout.skillLayout.forWorkspace({ workspaceId }).root;
      const source = await findSkill({ layout, workspaceId, toolId: entityId });
      const directory = source?.directory;
      // Discovery resolves the id first. Only a regular child directory can enter Trash.
      if (directory && (basename(directory) !== directory || directory === "." || directory === ".."
        || !(await lstat(join(liveParent, directory))).isDirectory())) {
        throw new SkillInputError({ message: "Skill directory must be a regular directory." });
      }
      // Keep parking on the same filesystem and outside skill discovery.
      const key = createHash("sha256").update(JSON.stringify([workspaceId, entityId])).digest("hex");
      const parkedDir = join(layout.skillLayout.root, ".trash", key);
      return { liveParent, parkedDir, liveNames: directory ? [directory] : [] };
    },
  });
}

export function bindSkillTrash(
  { layout, trash, clock }: { layout: SkillTrashLayout; trash: TrashPort; clock: { nowIso(): string } }, _optional = {},
) {
  const remove = unhideIfRemoveThrows({
    adapter: createSkillTrashAdapter(layout),
    remove: bindRemoveEntity({ trash, entityType: SKILL_TRASH_TYPE }),
    onRollbackError: reportDirectoryRollbackFailure,
  });
  return async ({ workspaceId, toolId, actor }: { workspaceId: string; toolId: string; actor: TrashActor }) => {
    const source = await findSkill({ layout, workspaceId, toolId });
    if (!source) throw new SkillInputError({ message: "Skill was not found." });
    const outcome = await remove({ workspaceId, id: toolId, actor, display: { title: source.skillName },
      at: clock.nowIso(), expectedVersion: null });
    if (!outcome.ok) throw new SkillInputError({ message: "The skill could not be moved to Trash. Refresh and try again." });
    layout.skillLayout.host.reportLifecycleEvent({ event: { kind: "removed", workspaceId, toolId } });
  };
}

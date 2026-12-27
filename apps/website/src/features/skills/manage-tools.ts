/**
 * @file The assistant's side of the Skills screen: list installed skills, turn one on or off, and
 * remove one. Each handler calls the same install service the screen's routes call
 * (`server/runtime/composition/modules/skills.ts`), so the two cannot disagree. Removing deletes the
 * skill's files, so it goes through the permanent-delete grant and confirmation card.
 */
import {
  buildDomainRegistrations, indexCatalogById, refuseUnexpectedKeys, requireInputRecord, requireString, ToolInputError,
  type AgentToolDefinition, type DerivedRiskByToolId, type ToolExecutionContext, type ToolRegistration,
} from "@jini-ai/core";
import { SkillInputError } from "@jini-ai/agentic/skills/install";
import { listManagedSkills, setSkillEnabled, uninstallSkill } from "@jini-ai/agentic/skills/site/install-service";
import type { SkillsInstallToolDeps } from "@jini-ai/agentic/skills/site/install-tool";
import type { ChatDeleteSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { requireChatDeleteGrant } from "../../contracts/core/chat-delete-grant.js";
import { approvalToolHandler } from "../../contracts/core/human-confirm.js";
import { skillsManageMetadata } from "../../contracts/core/tool-metadata/admin-parity.js";

export type SkillsManageToolDeps = Pick<SkillsInstallToolDeps, "workspaceId" | "authorize" | "skillLayout" | "siteBinding">;

const LIST = "skills_list";
const SET_ENABLED = "skills_set_enabled";
const UNINSTALL = "skills_uninstall";
/** The permission the Skills screen's routes ask for. */
const PERMISSION = "admin.assistant.use";

const toolIdProperty = { toolId: { type: "string", minLength: 1, maxLength: 200 } } as const;

export const skillsManageCatalog: readonly AgentToolDefinition[] = [
  { name: LIST, sideEffects: "none", authorization: { permission: PERMISSION },
    description: "List the skills installed on this site, with each one's toolId, name, description, whether it is on, and where it came from.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} } },
  { name: SET_ENABLED, sideEffects: "mutates-durable-state", authorization: { permission: PERMISSION },
    description: "Turn an installed skill on or off. Arguments: toolId from skills_list, enabled.",
    inputExample: { toolId: "skill_incident_response", enabled: false },
    inputSchema: { type: "object", additionalProperties: false, required: ["toolId", "enabled"], properties: { ...toolIdProperty, enabled: { type: "boolean" } } } },
  { name: UNINSTALL, sideEffects: "deletes-durable-state", authorization: { permission: PERMISSION },
    description: "Remove an installed skill and delete its files. Argument: toolId from skills_list. Requires the owner's grant and a human confirmation. To stop using a skill but keep it, use skills_set_enabled.",
    inputExample: { toolId: "skill_incident_response" },
    inputSchema: { type: "object", additionalProperties: false, required: ["toolId"], properties: { ...toolIdProperty } } },
];
export const skillsManageRisk: DerivedRiskByToolId = new Map([
  [LIST, "none"], [SET_ENABLED, "mutates-durable-state"], [UNINSTALL, "deletes-durable-state"],
]);

/** The service's refusals are about the caller's input; relay them as such. */
async function relayInputErrors<T>({ run }: { run: () => Promise<T> }): Promise<T> {
  try { return await run(); }
  catch (error) {
    if (error instanceof SkillInputError) throw new ToolInputError({ message: error.message });
    throw error;
  }
}

export function buildSkillsManageRegistrations(
  { deps, surfaces }: { deps: SkillsManageToolDeps; surfaces: ChatDeleteSurfaceDeps },
  _optional = {},
): ToolRegistration[] {
  const site = { skillLayout: deps.skillLayout, siteBinding: deps.siteBinding, workspaceId: deps.workspaceId };
  const authorize = ({ ctx }: { ctx: ToolExecutionContext }) => deps.skillLayout.host.requireToolPermission(
    { authorize: deps.authorize, workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: PERMISSION },
    { entityType: "skill" });
  /** Validates the input keys and checks the permission before anything is read or written. */
  const enter = async ({ ctx, allowed }: { ctx: ToolExecutionContext; allowed: string[] }) => {
    const input = requireInputRecord({ input: ctx.input });
    refuseUnexpectedKeys({ input, allowed });
    await authorize({ ctx });
    return input;
  };
  const uninstall = approvalToolHandler({ surfaces,
    prepare: async ({ ctx }) => {
      const toolId = requireString({ input: await enter({ ctx, allowed: ["toolId"] }), key: "toolId" });
      await requireChatDeleteGrant({ surfaces, toolId: UNINSTALL, principalId: ctx.principal.id });
      const skill = (await listManagedSkills(site)).find(item => item.toolId === toolId);
      if (!skill) throw new ToolInputError({ message: "No installed skill has that toolId. Call skills_list to see the installed skills." });
      return { toolId, name: skill.name };
    },
    describe: ({ prepared }) => ({ toolId: UNINSTALL, errorCode: "SKILL_UNINSTALL",
      title: "Remove this skill?", details: [{ label: "Skill", value: prepared.name }],
      warning: "The skill's files are deleted. To use it again you have to install it again.",
      danger: true, confirmLabel: "Remove skill",
    }),
    run: async ({ ctx, prepared }) => {
      await authorize({ ctx });
      ctx.signal.throwIfAborted();
      await relayInputErrors({ run: () => uninstallSkill({ ...site, toolId: prepared.toolId }) });
      return { removed: true, toolId: prepared.toolId };
    },
  }, { flag: "removed" });
  return buildDomainRegistrations({
    domain: "skills-manage", catalogModule: "features/skills/manage-tools.ts", metadata: skillsManageMetadata,
    catalog: indexCatalogById({ catalog: skillsManageCatalog }), derivedRisk: skillsManageRisk,
    handlers: {
      [LIST]: async ctx => {
        await enter({ ctx, allowed: [] });
        return { skills: await listManagedSkills(site) };
      },
      [SET_ENABLED]: async ctx => {
        const input = await enter({ ctx, allowed: ["toolId", "enabled"] });
        const toolId = requireString({ input, key: "toolId" });
        const enabled = input.enabled;
        if (typeof enabled !== "boolean") throw new ToolInputError({ message: "skills_set_enabled needs enabled set to true or false." });
        await relayInputErrors({ run: () => setSkillEnabled({ ...site, toolId, enabled }) });
        return { toolId, enabled };
      },
      [UNINSTALL]: uninstall,
    },
  });
}

export function contributeSkillsManageTools(_required: Record<string, never> = {}, _optional = {}) {
  return {
    domain: "skills-manage",
    build: (deps: SkillsManageToolDeps, surfaces: ChatDeleteSurfaceDeps) => buildSkillsManageRegistrations({ deps, surfaces }),
    risk: skillsManageRisk,
  };
}

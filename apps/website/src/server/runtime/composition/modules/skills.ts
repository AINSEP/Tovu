import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import type { Express } from "express";
import path from "node:path";

import type { InstalledSkillToolSource } from "@jini-ai/agentic/skills/tools";
import { skillFilesRoute } from "@jini-ai/cms/admin-http/routes/skills/files";
import { skillGuidanceRoute } from "@jini-ai/cms/admin-http/routes/skills/guidance";
import { skillInstallRoute } from "@jini-ai/cms/admin-http/routes/skills/install";
import { skillListRoute } from "@jini-ai/cms/admin-http/routes/skills/list";
import { skillSetEnabledRoute } from "@jini-ai/cms/admin-http/routes/skills/set-enabled";
import { skillUninstallRoute } from "@jini-ai/cms/admin-http/routes/skills/uninstall";
import { PLUGIN_PACKAGE_FILE_LIMITS, readPluginPackageFiles } from "@jini-ai/plugins/host/node";
import { withExtensionApprovalPolicy } from "#src/assistant/assistant-tool-approval-policy";
import type { ApplyExtensionApprovalPolicy } from "#src/contracts/headless/assistant-tool-approval-policy";
import { installSkill, listManagedSkills, setSkillEnabled, uninstallSkill } from "@jini-ai/agentic/skills/site/install-service";
import { SkillInputError } from "@jini-ai/agentic/skills/install";
import { SKILL_STATE_FILE_NAME } from "@jini-ai/agentic/skills/install";
import { buildSkillToolRegistrations, loadInstalledSkillToolSources } from "@jini-ai/agentic/skills/site/tool-registrations";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import { type AdminJsonRoutePortDeps } from "#src/server/inbound/admin-http/admin-request-ports";
import type { RouteDeps } from "#src/server/routes/types";
import type { RouteRegistration, ServerModuleHandle } from "./types.js";

/**
 * @file The `skills` server module: skill listings, file inspection, guidance, installation,
 * enablement and removal behind admin sessions.
 *
 * K1 (RT-K1-adm-skills, w3 C2b): the list, files and the four management routes are Jini route specs
 * (`@jini-ai/cms/admin-http/routes/skills/*`) mounted behind the admin ports; the list answers its own
 * `ETag`/`304`/`Cache-Control`/`Vary` through `routeReply` and reads `If-None-Match` via `readHeaders`. `RouteDeps` is
 * read only here: each mount gets small function-typed collaborators bound to the booted skill
 * layout and site binding, the Node package reader, the skill state file name and the approval policy.
 */

/**
 * C-003a `SkillsRouteDeps` — narrow `RouteDeps` slice for the `skills` admin HTTP surface
 * (implementation-outline.md, skills-composer-typeahead).
 *
 * A genuine narrowing, mirroring `apps/website/src/server/inbound/admin-http/routes/system/module-status.ts`'s
 * `AdminModuleStatusDeps` — the registrars this module owns read `workspaceId`
 * (the path-param guard, and the input to `loadInstalledSkillToolSources`) and `authorize`
 * (the `admin.assistant.use` gate, D-3), plus the booted `skillLayout` and `siteBinding`.
 * No repo, no clock, no id-gen: C-001 is a pure read of `<site>/skills/` through
 * `loadInstalledSkillToolSources`, using the same binding as installation and tool registration.
 */
export type SkillsRouteDeps = Pick<RouteDeps, "workspaceId" | "authorize" | "skillLayout" | "siteBinding">;

export type SkillsRouteRegistrar = (required: { errors: RouteErrorPorts; app: Express; deps: SkillsRouteDeps }, optional?: Record<string, never>) => void;

/** The management registrar also needs the approval policy the guidance preview's tool carries. */
type SkillsManagementDeps = SkillsRouteDeps & { withExtensionApprovalPolicy: ApplyExtensionApprovalPolicy };

/** The two port fields every skills mount passes. `authorize` is read per request, as the hand-written
 *  routes read `deps.authorize`, so a later reassignment of it is still honoured. */
function skillsPortDeps({ deps }: { deps: SkillsRouteDeps }, _optional: Record<string, never> = {}): AdminJsonRoutePortDeps {
  return { workspaceId: deps.workspaceId, authorize: (params) => deps.authorize(params) };
}

/** The booted layout and binding, read per call (not captured at mount) as the routes read `deps`. */
function siteContext({ deps }: { deps: SkillsRouteDeps }, _optional: Record<string, never> = {}) {
  return { skillLayout: deps.skillLayout, siteBinding: deps.siteBinding };
}

/** Installed skills of the served workspace, through the same binding as installation and tool registration. */
function skillSourcesLoader({ deps }: { deps: SkillsRouteDeps }, _optional: Record<string, never> = {}) {
  return (input: { includeDisabled?: boolean }) => loadInstalledSkillToolSources({ ...siteContext({ deps }), workspaceId: deps.workspaceId, ...input });
}

/** Every skills route was guarded (`authorizeOrRespond`): a publishing credential answers from its grant. */
function mountOptions({ operation }: { operation: string }, { message }: { message?: string } = {}) {
  return { authorization: "guarded" as const, failure: { operation, code: "INTERNAL_ERROR", ...(message === undefined ? {} : { message }) } };
}

/**
 * C-001 `GET …/skills`: the managed listing with its own validators (weak ETag over the body, 304 on a
 * match, after the workspace and permission guards). The listing reads the booted layout per request,
 * through the same binding as installation and tool registration.
 */
export const registerSkillsListRoute: SkillsRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: skillListRoute, deps: {
    ...skillsPortDeps({ deps }),
    listManagedSkills: () => listManagedSkills({ ...siteContext({ deps }), workspaceId: deps.workspaceId }),
  } }, mountOptions({ operation: "routes/skills/list" }));
};

/** Read-only sibling of plugin files: resolve an installed id before joining any path. */
export const registerSkillFilesRoute: SkillsRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: skillFilesRoute, deps: {
    ...skillsPortDeps({ deps }), loadSkillSources: skillSourcesLoader({ deps }),
    // The spec hands over only a discovered directory; the shared reader enforces realpath
    // containment under the workspace's skill container and the Plugins caps.
    readSkillFiles: async ({ directory }) => {
      const containerDir = deps.skillLayout.forWorkspace({ workspaceId: deps.workspaceId }).root;
      const { files, truncated } = await readPluginPackageFiles({ input: { rootDir: path.join(containerDir, directory), containerDir } });
      // The route hides the engine's install record; this host also hides every legacy name it still reads.
      const legacyRecords = new Set(deps.skillLayout.host.legacyStateFileNames);
      return { files: files.filter(file => !legacyRecords.has(path.posix.basename(file.relativePath))), truncated };
    },
    fileLimits: PLUGIN_PACKAGE_FILE_LIMITS, installRecordFileName: SKILL_STATE_FILE_NAME,
  } },
  // Path errors can contain private server paths; match the plugin files refusal.
  mountOptions({ operation: "routes/skills/files" }));
};

/** Session-gated routes; one validator/service owns every installation transport. Same order as before:
 *  install, enable/disable, remove, guidance. */
export const registerSkillsManagementRoutes = ({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: SkillsManagementDeps }, _optional = {}): void => {
  const options = mountOptions({ operation: "routes/skills/manage" }, { message: "Could not change skills. Try again." });
  const isSkillInputError = ({ err }: { err: unknown }) => err instanceof SkillInputError;
  const port = skillsPortDeps({ deps });
  mountAdminJsonRoute({ errors, app, spec: skillInstallRoute, deps: { ...port, isSkillInputError,
    installSkill: (input) => installSkill({ ...input, ...siteContext({ deps }) }) } }, options);
  mountAdminJsonRoute({ errors, app, spec: skillSetEnabledRoute, deps: { ...port, isSkillInputError,
    setSkillEnabled: (input) => setSkillEnabled({ ...input, ...siteContext({ deps }) }) } }, options);
  mountAdminJsonRoute({ errors, app, spec: skillUninstallRoute, deps: { ...port, isSkillInputError,
    uninstallSkill: (input) => uninstallSkill({ ...input, ...siteContext({ deps }) }) } }, options);
  mountAdminJsonRoute({ errors, app, spec: skillGuidanceRoute, deps: { ...port, isSkillInputError, loadSkillSources: skillSourcesLoader({ deps }),
    // Typed on the host's own source: the spec passes back the exact objects the loader returned.
    skillRegistrations: { build: ({ source }: { source: InstalledSkillToolSource }) =>
      buildSkillToolRegistrations({ sources: [source], withExtensionApprovalPolicy: deps.withExtensionApprovalPolicy })[0] },
  } }, options);
};

/** Composes skill listings, file inspection, guidance, installation, enablement and removal behind admin sessions. */
export function createSkillsModule(deps: SkillsRouteDeps): ServerModuleHandle<RouteRegistration> {
  return {
    name: "skills",
    registerRoutes: ({ errors, app }, _options = {}) => {
      registerSkillsListRoute({ errors, app, deps });
      registerSkillFilesRoute({ errors, app, deps });
      registerSkillsManagementRoutes({ errors, app, deps: { ...deps, withExtensionApprovalPolicy } });
    },
  };
}

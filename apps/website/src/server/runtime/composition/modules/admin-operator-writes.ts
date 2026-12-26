import { ClientFacingError, err, ok, routeReply, validationError, type RouteErrorPorts } from "@jini-ai/core/contracts/server";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";
import { themeFilePutRoute } from "@jini-ai/cms/admin-http/routes/themes/explore-file-put";
import type { OperatorWrite } from "#src/server/inbound/admin-http/routes/tools/call";
import { adminFailureResponse, type FailureOptions } from "#src/server/inbound/shared/admin-failure";
import type { RouteDeps } from "#src/server/routes/types";
import { agentPluginUninstallSpec } from "./agent-plugin-uninstall-route.js";
import { themeFilePutDeps } from "./theme-explore.js";

function withWriteFailure({ write, reporter, failure }: {
  write: OperatorWrite; reporter: RouteErrorPorts["reporter"]; failure: FailureOptions;
}, _optional = {}): OperatorWrite {
  return async (required, options = {}) => {
    try {
      return await write(required, options);
    } catch (error) {
      if (error instanceof RouteRefusalError || error instanceof ClientFacingError || options.signal?.aborted) throw error;
      // The shared transport handles redirect failures by default. Report these under the
      // original operation so a failed save or uninstall retains its own recovery copy.
      const reply = adminFailureResponse({ error, reporter }, failure);
      return ok({ value: routeReply(reply) });
    }
  };
}

/** The session transport reuses the existing operator handlers. The assistant registrations
 * retain their own policies, including the Agent Plugin approval card and its memory choice.
 */
export function bindAdminOperatorWrites({ deps, reporter }: { deps: RouteDeps; reporter: RouteErrorPorts["reporter"] }, _optional = {}): ReadonlyMap<string, OperatorWrite> {
  const uninstall = agentPluginUninstallSpec({ deps });
  const uninstallPlugin: OperatorWrite = async ({ input: call, ...context }, options = {}) => {
    const { family, pluginId, deleteMemory } = call.input;
    if (family !== "agent-plugin" || typeof pluginId !== "string") {
      return err({ error: validationError({ message: "Choose an Agent Plugin to uninstall." }) });
    }
    const parsed = uninstall.parse({ ...call.raw, params: { ...call.raw.params, pluginId }, body: { deleteMemory } });
    if (!parsed.ok) return parsed;
    return uninstall.handle({ ...context, input: parsed.value, deps: {} }, options);
  };
  const putThemeFile: OperatorWrite = async ({ input: call, ...context }, options = {}) => {
    const { themeId, ...body } = call.input;
    if (typeof themeId !== "string") return err({ error: validationError({ message: "Choose a theme to edit." }) });
    const parsed = themeFilePutRoute.parse({
      ...call.raw, params: { ...call.raw.params, themeId }, body,
    });
    if (!parsed.ok) return parsed;
    return themeFilePutRoute.handle({ ...context, input: parsed.value, deps: themeFilePutDeps({ deps }) }, options);
  };
  return new Map([
    ["plugins_uninstall", withWriteFailure({ write: uninstallPlugin, reporter, failure: {
      code: "INTERNAL_ERROR", operation: "routes/agent-plugins/uninstall", method: "DELETE", route: uninstall.path,
    } })],
    ["theme_write_file", withWriteFailure({ write: putThemeFile, reporter, failure: {
      code: "INTERNAL_ERROR", operation: "routes/themes/explore", method: "PUT", route: themeFilePutRoute.path,
    } })],
  ]);
}

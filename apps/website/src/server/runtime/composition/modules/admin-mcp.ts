import { randomUUID } from "node:crypto";
import type { Router } from "express";
import { isReadOnlyTool, type ToolDescriptor } from "@jini-ai/core";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { constrainPrincipalToReadOnlyTools } from "@jini-ai/daemon/read-only-tools";
import {
  createMcpHttpHandler, createNodeMcpHttpHandler, type McpHttpCommandSurface,
} from "@jini-ai/mcp";
import type { AdminCommandSurface } from "#src/assistant/index";
import { createRateLimiter, resolveClientIp } from "#src/contracts/core/rate-limit/rate-limit";
import { readAuthorizationCredential } from "#src/server/inbound/admin-http/authorization-header";
import { currentCredential } from "#src/server/inbound/admin-http/dev-auth";
import { servingOriginFor } from "#src/server/inbound/shared/serving-origin";
import type { RouteDeps } from "#src/server/routes/types";

const MCP_PATH = "/api/admin/v1/mcp";
const BODY_LIMIT = 64 * 1024;
const WORKSPACE_PERMISSION = "workspace.manage";
const WORKSPACE_READ_TOOL = "content_read.workspace";

type RequestSurface = Pick<AdminCommandSurface, "daemonCalls" | "executor">;
type CredentialDeps = Parameters<typeof currentCredential>[0]["deps"];
type McpDeps = CredentialDeps & Pick<RouteDeps, "authorize">;

function isExportable({ descriptor }: { descriptor: ToolDescriptor }, _optional = {}): boolean {
  // Only the first-party workspace reader has an external discovery grant.
  if (descriptor.id !== WORKSPACE_READ_TOOL || descriptor.metadata?.mcpSource || descriptor.inputSchema === undefined) return false;
  return isReadOnlyTool({ descriptor }) && descriptor.sideEffects === "none" && !descriptor.requiresConfirmation;
}

function workspaceSurface({ tools, surface, principalId }: {
  tools: readonly ToolDescriptor[];
  surface: RequestSurface;
  principalId: string;
}, _optional = {}): McpHttpCommandSurface<undefined> {
  const principal = constrainPrincipalToReadOnlyTools({ principal: { id: principalId } });
  const admitted = new Set(tools.map(({ id }) => id));
  return {
    providerTools: tools.map(({ id, description, inputSchema }) => ({
      id, inputSchema, ...(description === undefined ? {} : { description }),
    })),
    tools: tools.map(({ id }) => ({ name: id, annotations: {
      readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false,
    } })),
    async call({ name, input, signal }) {
      // A client can call a name directly without listing tools first.
      if (!admitted.has(name)) {
        return { isError: true, content: [{ type: "text", text: "This tool is unavailable." }] };
      }
      const result = await surface.executor.execute({
        toolId: name, principal, input, run: { id: randomUUID() },
      }, { validateCommandInput: true, ...(signal ? { signal } : {}) });
      // Executor failures can include operator diagnostics. Send only fixed text to this client.
      if (result.status !== "completed") {
        return { isError: true, content: [{ type: "text", text: "The workspace read did not complete." }] };
      }
      return { content: [{ type: "text", text: JSON.stringify(result.output ?? null) }] };
    },
  };
}

/** Bind the shared stateless transport to the site's existing machine identity and workspace policy. */
export function registerAdminMcp({ router, deps, surface, reporter }: {
  router: Router;
  deps: McpDeps & Pick<RouteDeps, "adminAssistantEnabled">;
  surface: RequestSurface;
  reporter: ErrorReporter;
}, _optional = {}): void {
  // The machine endpoint requires both the existing assistant switch and explicit opt-in.
  if (!deps.adminAssistantEnabled || process.env.ADMIN_MCP_HTTP !== "on") return;
  const limiter = createRateLimiter({ clock: deps.clock, profile: { windowSeconds: 60, max: 60, burst: 0 } });
  router.all(MCP_PATH, async (req, res, next) => {
    res.set("Cache-Control", "no-store");
    try {
      // A browser-origin request must match the site reached through the trusted listener.
      const origin = req.get("origin");
      if (origin !== undefined && origin !== servingOriginFor({ req })) {
        res.sendStatus(403);
        return;
      }
      // Gate key verification separately from routine traffic and before reading a body.
      const verdict = await limiter.check({ key: resolveClientIp(req) });
      if (!verdict.allowed) {
        res.set("Retry-After", String(verdict.retryAfterSeconds)).sendStatus(429);
        return;
      }
      const credential = readAuthorizationCredential({ header: req.headers.authorization })
        ? await currentCredential({ deps, req }) : null;
      // Browser sessions and publish credentials carry different privileges from API keys.
      if (credential?.kind !== "api_key") {
        res.set("WWW-Authenticate", "Bearer").sendStatus(401);
        return;
      }
      const commandSurface = await surfaceForPrincipal({ deps, surface, principalId: credential.principal.id });
      const handler = createMcpHttpHandler(commandSurface, {
        serverName: "site-admin", resolveContext: () => undefined, reporter,
        maxRequestBodyBytes: BODY_LIMIT,
      });
      await createNodeMcpHttpHandler(handler, { reporter, bodyLimit: BODY_LIMIT })(req, res);
    } catch (error) {
      next(error);
    }
  });
}

async function surfaceForPrincipal({ deps, surface, principalId }: {
  deps: McpDeps;
  surface: RequestSurface;
  principalId: string;
}, _optional = {}): Promise<McpHttpCommandSurface<undefined>> {
  const { allowed } = await deps.authorize({
    workspaceId: deps.workspaceId, principalId, permission: WORKSPACE_PERMISSION, entityType: "workspace",
  });
  // Discovery is scoped on every request. The workspace tools recheck the same grant at execution.
  const tools = allowed
    ? (await surface.daemonCalls.listToolsFor({ principalId })).filter(descriptor => isExportable({ descriptor }))
    : [];
  return workspaceSurface({ tools, surface, principalId });
}

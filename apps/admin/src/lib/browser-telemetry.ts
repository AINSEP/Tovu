import { createBrowserTelemetry } from "@jini-ai/admin/browser";
import { createErrorCatalog } from "@jini-ai/core/errors/catalog";
import { mintToolErrorId } from "@jini-ai/core/errors/error-id";
import { createErrorReporter, type ErrorReporterPorts } from "@jini-ai/core/errors/reporter";
import { createJsonConsoleLogger } from "@jini-ai/core/primitives";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import { JINI_CORE_VERSION, TOVU_ADMIN_VERSION } from "./app-version";
import { authenticatedAdminRequest } from "./admin-http/request";
import { ADMIN_BASE } from "@jini-ai/admin/shell/lib/router";

/**
 * @file The admin's own errors and page views, sent to `POST /api/admin/v1/telemetry` through the
 * admin's API client. The server relays them to whichever observability / product-analytics
 * provider plugins are configured (or drops them), so no vendor SDK or third-party script loads
 * here and nothing changes when no provider is set up.
 *
 * What leaves the browser: an error's message, stack and React component stack, and the route
 * TEMPLATE (`/admin/posts/:postId`) — never a raw URL, query, form field value or DOM text. Errors
 * are deduped by message + top frame, capped per minute, and only sent while signed in. Nothing
 * here ever throws into the caller: telemetry must not become the next error.
 */

/** The admin's one telemetry instance, posting through the shared API client. Under Vitest it
 * sends nothing: every screen test renders `App`, and an extra POST would land in their fetch fakes. */
export const adminTelemetry = createBrowserTelemetry({
  send: import.meta.env.MODE === "test"
    ? async () => undefined
    : (payload) => authenticatedAdminRequest({ path: "/telemetry", method: "POST", body: payload }, { keepalive: true }),
  nowMs: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}, { initialRoute: ADMIN_BASE });

type AdminBrowserOperation =
  | "admin.root.render"
  | "admin.panel.render"
  | "admin.shell.dock.render"
  | "admin.shell.screenshot.render"
  | "admin.shell.publish.render"
  | "admin.settings.preview.dispatch"
  | "admin.webmcp.publish.execute"
  | "admin.webmcp.publish.register"
  | "admin.webmcp.page.register";

export type AdminBrowserFailureReporter = (required: {
  error: unknown;
  operation: AdminBrowserOperation;
  capabilityId?: string;
}, optional?: Record<string, never>) => { errorId: string };

const browserReporterPorts: ErrorReporterPorts = {
  ids: { newId: () => mintToolErrorId({
    randomHex: ({ bytes }) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)),
      byte => byte.toString(16).padStart(2, "0")).join(""),
  }) },
  clock: { nowMs: () => Date.now() },
  logger: createJsonConsoleLogger({ event: "admin.telemetry" }, { prefix: "[admin]" }),
  catalog: createErrorCatalog({ sentences: [], scopes: [] }),
  versions: { app: TOVU_ADMIN_VERSION, jini: JINI_CORE_VERSION },
  observability: {
    reportError: ({ context }) => {
      // The published telemetry wire accepts message/stack and gates admission on a browser session.
      // The reference rides in fixed diagnostic text without copying browser input to the server.
      const capabilityId = context.attributes?.capabilityId;
      const operation = typeof capabilityId === "string" ? `${context.operation} (${capabilityId})` : context.operation;
      adminTelemetry.reportError({ error: `${operation} failed. Reference ${context.incidentId}.` });
    },
  },
};

/** Assigns the reference before the authenticated collector decides whether it can send. */
export function reportAdminBrowserFailure(
  { error, operation, capabilityId }: Parameters<AdminBrowserFailureReporter>[0],
  _optional = {},
): ReturnType<AdminBrowserFailureReporter> {
  // Each call owns one occurrence. A browser host can reuse a rejection object across attempts.
  const reporter = createErrorReporter(browserReporterPorts, { redaction: { ...TOVU_ERROR_REDACTION_OPTIONS, redactPii: true } });
  return reporter.record({ error, operation, step: operation }, {
    ...(capabilityId === undefined ? {} : { attributes: { capabilityId } }),
  });
}

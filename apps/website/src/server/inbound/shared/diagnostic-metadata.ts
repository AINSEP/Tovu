import type { OperationAttributes } from "@jini-ai/core/contracts/observability";

/** Fixed labels emitted by Tovu boundaries and the pinned HTTP adapter. */
const OPERATIONS = new Set([
  "application.error", "http.request", "http.route", "http.stream", "admin-route", "admin-route.uncaught",
  "admin.dev-proxy", "analytics/recent-hits",
  "process.unhandled_rejection", "process.uncaught_exception", "daemon.scope.open", "daemon.components.refresh",
  "consent:save", "consent:public-context", "consent:static-loader",
  "browser-analytics.collect", "plugin-contribution.invoke", "published-webmcp.enabled", "published-webmcp.publication",
  "public.http", "public.home.render", "public.slug.render", "public.member.render", "public.share.lookup", "public.share.transfer",
  "public:analytics-ingest", "public:feed", "public:llms", "public:member-auth", "public:member-delivery",
  "public:member-sign-in", "public:newsletter-confirm", "public:newsletter-unsubscribe", "public:post", "public:robots",
  "public:search", "public:sitemap", "products:catalog", "products:detail", "commerce:storefront",
  "ops:health", "ops:healthz", "mail-feedback:record", "assistant.run", "assistant-byok:attachments",
  "assistant.run.prepare", "assistant.run.preparation-task", "assistant.run.wait-for-terminal",
  "assistant.run.release-activity", "assistant.run.refuse-malformed", "assistant.run.analytics-stream",
  "assistant.run.cleanup", "assistant.run.retire-owner", "assistant.run.cleanup-staged-attachments",
  "assistant.run.cleanup-claimed-attachments", "assistant.plugin-preflight", "assistant.chat-recovery",
  "assistant.daemon-start", "assistant.daemon-readiness", "assistant.federation.reload-after-lowering",
  "assistant.visitor-tool", "assistant.visitor-approval-resume", "site.export", "site.import", "site.import.database",
  "site.import.registry", "site.backup", "plugin.guidance",
  "assistant.extensions.agent-plugins", "assistant.extensions.skills", "assistant.extensions.plugin-capabilities",
  "assistant.extensions.executable-agent-plugins",
  "desktop.preview.frame", "desktop.preview.listener", "desktop.preview.open", "desktop.preview.watch", "desktop.preview.unwatch",
  "desktop.site-preview.fetch", "desktop.site-tools.fetch", "desktop.site-copy.snapshot", "desktop.project.catalog", "desktop.project.lifecycle", "desktop.project.settings", "desktop.project.import",
  "desktop.project.write", "desktop.project.view", "desktop.project.signin", "desktop.owner-store", "desktop.storage.list", "desktop.storage.preview", "desktop.storage.act",
  "desktop.site-maintenance", "desktop.server_exit", "desktop.sign-in.handoff",
  "desktop.boot", "desktop.shell.load", "desktop.shell.mount", "desktop.shell.render", "desktop.window-recovery", "desktop.agent-scope.withdraw", "desktop.process_gone",
  "desktop.chat.start", "desktop.chat.attach", "desktop.chat.stop", "desktop.chat.status",
  "desktop.chat.inventory", "desktop.chat.conversation", "desktop.chat.directory", "desktop.chat.answer",
  "desktop-chat.boot", "desktop-chat.bridge", "desktop.sites-tool", "desktop.site-power", "desktop-site-tools.shutdown", "site_assistant.chat",
  "theme-preview:render", "theme-preview:refresh", "tool-access:lower", "site-update:status", "routines:store-open",
  "agent-plugins:write-note", "forms.submission-ip-expiry", "mail.retention", "trash.purge", "post.go_live.sweep", "storage.retention", "forms.automatic-pull", "forms-pull", "agent-plugin.install", "site.import.verify", "site.import.restore", "site.import.tidy", "site.import.start", "forms.submit", "commerce.settlement", "theme.watch.refresh", "routine.wake",
  "site.search.maintenance", "site.search.maintenance.boot-rebuild", "site.search.maintenance.reconcile", "site.search.maintenance.backfill",
  "routes/agent-plugins/admin-surfaces", "routes/agent-plugins/files", "routes/agent-plugins/install-response",
  "routes/agent-plugins/list", "routes/agent-plugins/memory", "routes/agent-plugins/set-enabled",
  "routes/api-keys/deps", "routes/assistant/delete-execution-credential", "routes/assistant/delete-site-credential",
  "routes/assistant/detect-agents", "routes/assistant/get-execution-credential", "routes/assistant/get-settings",
  "routes/assistant/get-site-credential", "routes/assistant/list-models", "routes/assistant/put-execution-credential",
  "routes/assistant/put-settings", "routes/assistant/put-site-credential", "routes/assistant/test-agent",
  "routes/assistant/test-connection", "routes/assistant/visitor-tools", "routes/change-sets/get",
  "routes/change-sets/list", "routes/change-sets/revert", "routes/comments/get-settings",
  "routes/comments/moderate", "routes/comments/moderation-queue", "routes/comments/put-settings",
  "routes/commerce/status", "routes/content-types/lifecycle", "routes/content-types/list",
  "routes/content-types/register", "routes/content-types/update-fields", "routes/database/restore-points",
  "routes/database/schema-state", "routes/email-templates/routes", "routes/entries/create",
  "routes/entries/lifecycle", "routes/entries/list", "routes/entries/update",
  "routes/external-mcp/admissions", "routes/external-mcp/delete", "routes/external-mcp/list",
  "routes/external-mcp/oauth", "routes/external-mcp/probe", "routes/external-mcp/put",
  "routes/external-mcp/tool-approvals", "routes/forms/_providers", "routes/forms/authoring",
  "routes/forms/create", "routes/forms/delete-submission", "routes/forms/get-by-id",
  "routes/forms/get-submission", "routes/forms/list", "routes/forms/list-submissions",
  "routes/forms/pull-submissions", "routes/forms/update", "routes/fs-files/custom-root",
  "routes/fs-files/folder-picker", "routes/integrations/create", "routes/integrations/delete",
  "routes/integrations/deliveries", "routes/integrations/list", "routes/integrations/pause",
  "routes/media/batch-providers", "routes/media/delete", "routes/media/delete-provider",
  "routes/media/get-providers", "routes/media/grid", "routes/media/import-url",
  "routes/media/list", "routes/media/original", "routes/media/patch-provider",
  "routes/media/provider-catalog", "routes/media/put-providers", "routes/media/route-guards",
  "routes/media/trash", "routes/media/update", "routes/media/where-used",
  "routes/members/delete", "routes/members/disable", "routes/members/get-by-id",
  "routes/members/list", "routes/members/request-magic-link", "routes/menus/assign-location",
  "routes/menus/create", "routes/menus/delete", "routes/menus/get-by-id",
  "routes/menus/list", "routes/menus/update-tree", "routes/pages/create",
  "routes/pages/delete", "routes/pages/get-by-id", "routes/pages/list",
  "routes/pages/update", "routes/pages/update-html", "routes/plugins/chart-providers",
  "routes/plugins/files", "routes/plugins/install", "routes/plugins/list",
  "routes/plugins/preview", "routes/plugins/set-enabled", "routes/plugins/uninstall",
  "routes/posts/autosave/clear", "routes/posts/autosave/read", "routes/posts/autosave/save",
  "routes/posts/create", "routes/posts/delete", "routes/posts/get-by-id",
  "routes/posts/list", "routes/posts/template-preview-embeds", "routes/posts/update",
  "routes/presentation/get", "routes/presentation/patch-active-theme", "routes/presentation/rescan-themes",
  "routes/publish-content/backstop", "routes/publish-content/blob-get", "routes/publish-content/blob-put",
  "routes/publish-content/blobs-probe", "routes/publish-content/bundle-create", "routes/publish-content/capabilities",
  "routes/publish-content/destination", "routes/publish-content/export", "routes/publish-content/import-errors",
  "routes/publish-content/route-helpers", "routes/recovery/deep-link", "routes/recovery/disclosure",
  "routes/recovery/restore", "routes/recovery/restore-points", "routes/recovery/status",
  "routes/redirects/get-by-id", "routes/redirects/hits", "routes/redirects/import",
  "routes/redirects/list", "routes/redirects/shared", "routes/redirects/tombstone",
  "routes/seo/get-entry", "routes/seo/get-entry-analyze", "routes/seo/get-settings",
  "routes/seo/post-sitemap-regenerate", "routes/seo/put-settings", "routes/settings",
  "routes/site/profile", "routes/sites/site-previews", "routes/sites/sites-home",
  "routes/skills/files", "routes/skills/list", "routes/skills/manage",
  "routes/system/assistant-daemon", "routes/system/browser-telemetry", "routes/system/credential-copy",
  "routes/system/custom-credentials", "routes/system/deployment-overview", "routes/system/dockerfile-source",
  "routes/system/export-site", "routes/system/mail-activity", "routes/system/mail-dns",
  "routes/system/mail-providers", "routes/system/mail-status", "routes/system/mail-test-send",
  "routes/system/module-status", "routes/system/observability-status", "routes/system/publish-credentials",
  "routes/system/publish-site", "routes/system/server-logs", "routes/system/site-backups",
  "routes/system/site-key", "routes/system/sites", "routes/system/source-control-credentials",
  "routes/system/tool-gaps", "routes/taxonomy/create-taxonomy", "routes/taxonomy/delete-taxonomy",
  "routes/taxonomy/delete-term", "routes/taxonomy/list", "routes/taxonomy/rename-term",
  "routes/themes/duplicate", "routes/themes/explore", "routes/themes/list",
  "routes/themes/preview", "routes/trash/items", "routes/trash/list",
  "routes/trash/purge", "routes/trash/restore", "routes/users/assign-role",
  "routes/users/attach-policy", "routes/users/create", "routes/users/create-policy",
  "routes/users/create-role", "routes/users/delete", "routes/users/delete-policy",
  "routes/users/delete-role", "routes/users/disable", "routes/users/enable",
  "routes/users/list", "routes/users/list-policies", "routes/users/list-policy-permissions",
  "routes/users/list-roles", "routes/users/remove-policy-permission", "routes/users/reset-password",
  "routes/users/update", "routes/users/update-policy", "routes/users/update-role",
  "routes/users/write-policy-permission",
]);

const ID = /^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const METHOD = /^(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|CONNECT|TRACE|OTHER)$/;
const ROUTE = /^(?:unmatched|\/(?:[a-zA-Z0-9_:-]+\/)*[a-zA-Z0-9_:-]*)$/;
const PROCESS = /^(?:server|daemon|desktop-main|renderer|GPU|Utility|Zygote|sandbox-helper|pepper-plugin|pepper-broker|unknown)$/;
const PROCESS_LOSS = /^(?:abnormal-exit|killed|crashed|oom|launch-failed|integrity-failure|unknown)$/;
const TRACE = /^[a-f0-9]{32}$/;
const SPAN = /^[a-f0-9]{16}$/;
const STARTUP_STAGE = /^(?:custom-instructions|attachment-preparation|agent-plugin-preparation|tool-access-consent|session-binding|cli-launch|native-tool-policy|tool-gap-audit-subscription|runtime-preferences|shell-environment|cli-bridge-preparation|cli-execution)$/;

export function admittedOperation({ operation }: { operation?: string }, _optional = {}): string {
  return operation && OPERATIONS.has(operation) ? operation : "application.error";
}

const coordinates = { runId: UUID, batchId: UUID, requestId: UUID, principalId: UUID };
const hostLabels = { route: ROUTE, "http.route": ROUTE, method: METHOD, "http.method": METHOD, process: PROCESS, processLossReason: PROCESS_LOSS, target: /^site-session$/, exitSignal: /^SIG[A-Z0-9]{1,12}$/, scopeKey: TRACE, stage: STARTUP_STAGE, postId: UUID, settlementStage: /^(?:schema|binding|inbox|projection|reconcile|ownership)$/, retentionPolicy: /^(?:share-files|database-copies|temp-roots|media-bytes|db-free-pages)$/, executionId: UUID };
const wireLabels = { incidentId: ID, traceId: TRACE, spanId: SPAN };
const hostCoordinateLabels: Record<string, RegExp> = { ...coordinates, ...hostLabels };
const wireCoordinateLabels: Record<string, RegExp> = { ...coordinates, ...wireLabels };

function admittedNumericCoordinate({ key, value }: { key: string; value: number }): boolean {
  if (key === "exitCode") return Number.isInteger(value) && value >= 0 && value <= 255;
  return (key === "status" || key === "http.status_code") && Number.isInteger(value) && value >= 100 && value <= 599;
}

function admittedCoordinate(
  { key, value, labels, wire }: { key: string; value: unknown; labels: Readonly<Record<string, RegExp>>; wire: boolean },
  _optional = {},
): string | number | undefined {
  if (typeof value === "number") {
    if (!wire && admittedNumericCoordinate({ key, value })) return value;
    return undefined;
  }
  if (typeof value !== "string" || value.length > 128 || !Object.hasOwn(labels, key)) return undefined;
  return labels[key]!.test(value) ? value : undefined;
}

/** The RPC peer owns the incident coordinate. The accepting connection owns the site and process. */
export function admittedDiagnosticAttributes(
  { attributes }: { attributes?: OperationAttributes },
  { wire = false }: { wire?: boolean } = {},
): OperationAttributes {
  const labels = wire ? wireCoordinateLabels : hostCoordinateLabels;
  const accepted: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(attributes ?? {})) {
    const coordinate = admittedCoordinate({ key, value, labels, wire });
    if (coordinate !== undefined) accepted[key] = coordinate;
  }
  return accepted;
}

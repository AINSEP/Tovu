import { buildEmailTemplatesRegistrations as buildWithPorts, emailTemplatesDerivedRisk } from '@jini-ai/platform/mail/email-template-tool-registrations';
import { createEmailTemplatesAgentToolCatalog } from '@jini-ai/platform/mail/email-template-agent-tools';
import { EmailTemplateInputError, EmailTemplateNotFoundError, EmailTemplateVersionConflictError, renameEmailTemplate } from '@jini-ai/platform/mail/email-template-operations';
import { emailTemplateStore, type EmailTemplateDeps } from '@jini-ai/cms/posts/email-template-store';
import { PageConcurrentEditError } from '@jini-ai/cms/pages/html-document-store';
import { adaptLegacyAuthorize, ForbiddenError, requireToolPermission } from '@jini-ai/cms/core';
import { buildDomainRegistrations, indexCatalogById, refuseUnexpectedKeys, requireInputRecord, type AgentToolDefinition, type DerivedRiskByToolId, type ToolContributor, type ToolExecutionContext, type ToolRegistration } from '@jini-ai/core';
import { forbiddenRule, withModelFacingErrors } from '@jini-ai/core/model-facing-tool-errors';
import { emailTemplateRenameMetadata } from '../../contracts/core/tool-metadata/admin-parity.js';
import type { AuthorizeFn } from '@jini-ai/core/contracts/events';
import { PAGES_EDIT_HTML_PERMISSION } from '../../contracts/core/page-html-permission.js';

/** The email-template tool catalog, bound once with this host's Pages HTML edit permission. */
// Why: Jini's declared return type keeps heterogeneous input examples from inferring optional
// `undefined` properties, so the host can check the catalog directly against AgentToolDefinition.
// History: @jini-ai/platform 0.7.12 leaves this catalog's return type inferred, so its inputExample union gains
// `id?: undefined` and no longer fits AgentToolDefinition; drop the cast once Jini annotates it (open-bugs 2026-12-10).
// Jini has since annotated it, so the cast is gone; a regression to an inferred type fails here.
const existingCatalog: AgentToolDefinition[] = createEmailTemplatesAgentToolCatalog({ copy: { editHtmlPermission: PAGES_EDIT_HTML_PERMISSION } });
const renameTool: AgentToolDefinition = {
  name: "email_template_rename",
  description: "Rename an email template while preserving its HTML. Use email_template_get for its ID and current version.",
  sideEffects: "mutates-durable-state",
  authorization: { permission: PAGES_EDIT_HTML_PERMISSION },
  inputExample: { id: "welcome-email", name: "New member welcome", expectedVersion: 3 },
  inputSchema: { type: "object", additionalProperties: false, required: ["id", "name"], properties: {
    id: { type: "string", minLength: 1, maxLength: 200 }, name: { type: "string", minLength: 1, maxLength: 200 },
    expectedVersion: { type: "integer", minimum: 1 },
  } },
};
export const emailTemplatesAgentToolCatalog: AgentToolDefinition[] = [...existingCatalog, renameTool];
const renameRisk: DerivedRiskByToolId = new Map([[renameTool.name, "mutates-durable-state"]]);
interface EmailTemplatesToolDeps extends Omit<EmailTemplateDeps, 'EmailTemplateNotFoundError' | 'PageConcurrentEditError'> { authorize: AuthorizeFn }

export function buildEmailTemplatesRegistrations(deps: EmailTemplatesToolDeps, _optional?: unknown): ToolRegistration[] {
  const store = () => emailTemplateStore({ deps: { ...deps, EmailTemplateNotFoundError, PageConcurrentEditError } });
  const requirePermission = ({ ctx, name }: { ctx: ToolExecutionContext; name: string }) => requireToolPermission({
    authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
    principalId: ctx.principal.id, permission: name,
  }, { entityType: "email-template" });
  const existing = buildWithPorts({ workspaceId: deps.workspaceId, editHtmlPermission: PAGES_EDIT_HTML_PERMISSION,
    catalog: existingCatalog, ForbiddenError, emailTemplateStore: store, requirePermission });
  const rename = buildDomainRegistrations({
    domain: "email-templates", catalogModule: "features/email-templates/tool-registrations.ts",
    catalog: indexCatalogById({ catalog: [renameTool] }), derivedRisk: renameRisk, metadata: emailTemplateRenameMetadata,
    handlers: withModelFacingErrors({ handlers: {
      email_template_rename: async ctx => {
        const input = requireInputRecord({ input: ctx.input });
        refuseUnexpectedKeys({ input, allowed: ["id", "name", "expectedVersion"] });
        await requirePermission({ ctx, name: PAGES_EDIT_HTML_PERMISSION });
        ctx.signal.throwIfAborted();
        return renameEmailTemplate({ store: store(), input });
      },
    }, rules: [
      forbiddenRule({ domainPrefix: "EMAIL_TEMPLATES", error: ForbiddenError }),
      { error: EmailTemplateNotFoundError, code: "EMAIL_TEMPLATES_NOT_FOUND" },
      { error: EmailTemplateInputError, code: "EMAIL_TEMPLATES_INVALID_INPUT" },
      { error: EmailTemplateVersionConflictError, code: "EMAIL_TEMPLATES_VERSION_CONFLICT" },
    ] }),
  });
  return [...existing, ...rename];
}
export function contributeEmailTemplatesTools(_required = {}, _optional = {}): ToolContributor<EmailTemplatesToolDeps, unknown> {
  return { domain: 'email-templates', build: buildEmailTemplatesRegistrations,
    risk: new Map([...emailTemplatesDerivedRisk, ...renameRisk]) };
}

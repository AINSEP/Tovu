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
import { PAGES_EDIT_HTML_PERMISSION } from '../pages/permissions.js';

/** The email-template tool catalog, bound once with this host's Pages HTML edit permission. */
// Why: @jini-ai/platform 0.7.12 leaves this catalog's return type inferred, so its inputExample union gains
// `id?: undefined` and no longer fits AgentToolDefinition; drop the cast once Jini annotates it (open-bugs 2026-12-10).
const existingCatalog = createEmailTemplatesAgentToolCatalog({ copy: { editHtmlPermission: PAGES_EDIT_HTML_PERMISSION } }) as AgentToolDefinition[];
const renameTool: AgentToolDefinition = {
  name: "email_template_rename",
  description:
    "Rename an existing email template while preserving its HTML body and layout.\n" +
    "Use when: the administrator wants to change an email template's display name after reading its id and current version via email_template_get (or content_read.email_template).\n" +
    "Don't use when: editing an email template's HTML content (use email_template_save instead) or inspecting existing templates (use email_template_get or email_template_list instead).\n" +
    "Arguments: id — required template id (1–200 chars); name — required new display name (1–200 chars); expectedVersion — optional integer (>= 1) for optimistic concurrency from the latest read.\n" +
    "Returns: Updated email template record reflecting the new name and incremented version.\n" +
    "Side effects: Updates only the email template's name in durable storage; preserves its HTML content untouched.\n" +
    "Fails when: denies callers lacking " + PAGES_EDIT_HTML_PERMISSION + " (EMAIL_TEMPLATES_FORBIDDEN), or throws EMAIL_TEMPLATES_NOT_FOUND, EMAIL_TEMPLATES_INVALID_INPUT, EMAIL_TEMPLATES_VERSION_CONFLICT, or ToolInputError on unexpected keys.\n" +
    'Keywords: rename email template, change template title, update email name. Example requests: "Rename my welcome email template to New member welcome"; "Change the name of this email template without editing its HTML".',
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

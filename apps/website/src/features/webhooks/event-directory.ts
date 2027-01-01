import { eventMetadata } from "#src/contracts/core/tool-metadata/event-directory";
import type { WebhookEventEnvelope } from "@jini-ai/integrations/webhooks";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { HOOK_POINTS, type ContentEntryDraft } from "@tovu/sdk";
import { FORM_SUBMISSION_RECEIVED_EVENT } from "@jini-ai/cms/forms";
import { adaptLegacyAuthorize, requireToolPermission, buildDomainRegistrations, indexCatalogById, type AgentToolDefinition, type DerivedRiskByToolId, type ToolContributor } from "@jini-ai/core";
import type { IntegrationsToolDeps } from "./tool-registrations.js";

const draft = {
  workspaceId: "string", ext: "object", id: "string", title: "string", metaDescription: "optional string", slug: "string",
  status: "draft or published", bodyJson: "object",
} satisfies Record<keyof ContentEntryDraft, string>;

// The delivery subscriber iterates these same topics. Only public envelope fields belong here.
export const webhookEvents = [{
  name: FORM_SUBMISSION_RECEIVED_EVENT, sender: "forms", channel: "webhook",
  meaning: "A visitor submitted a form and the site stored the submission.",
  payload: {
    deliveryId: "string", topic: FORM_SUBMISSION_RECEIVED_EVENT, eventId: "string", workspaceId: "string", occurredAt: "ISO timestamp",
    data: { workspaceId: "string", formDefinitionId: "string", submissionId: "string" },
  } satisfies Record<keyof WebhookEventEnvelope, unknown>,
}] as const;

export function eventDirectory(query = "") {
  const hooks = HOOK_POINTS.map(hook => ({
    name: hook.name, channel: "plugin", sender: hook.owner, meaning: hook.description,
    payload: { signature: hook.signature, entry: draft },
  }));
  const terms = query.toLowerCase().split(/\s+/u);
  const events = [...hooks, ...webhookEvents].filter(event => {
    const text = JSON.stringify(event).toLowerCase();
    return terms.every(term => text.includes(term));
  });
  return { events };
}

const id = "integrations_list_events";
export const eventCatalog: AgentToolDefinition[] = [{
  name: id,
  description: "Search plugin hooks and webhook events by name, meaning, sender or payload field. Omit query to list all.",
  sideEffects: "none",
  authorization: { permission: "admin.integrations.manage" },
  inputExample: { query: "forms" },
  inputSchema: { type: "object", additionalProperties: false, properties: { query: { type: "string" } } },
}];

export function contributeEventDirectory(): ToolContributor<IntegrationsToolDeps, AssistantSurfaceDeps> {
  const domain = "integration-events";
  const risk: DerivedRiskByToolId = new Map([[id, "none"]]);
  return {
    domain, risk,
    build: deps => buildDomainRegistrations({
      metadata: eventMetadata, domain, derivedRisk: risk, catalogModule: "features/webhooks/event-directory.ts",
      catalog: indexCatalogById({ catalog: eventCatalog }),
      handlers: {
        [id]: async ctx => {
          await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
            principalId: ctx.principal.id, permission: "admin.integrations.manage" }, { entityType: "webhook_subscription" });
          return eventDirectory((ctx.input as { query?: string })?.query);
        },
      },
    }),
  };
}

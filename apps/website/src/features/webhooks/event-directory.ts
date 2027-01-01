import { eventDirectoryMetadata } from "#src/contracts/core/tool-metadata/admin-parity";
import type { WebhookEventEnvelope } from "@jini-ai/integrations/webhooks";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { HOOK_POINTS, type ContentEntryDraft } from "@tovu/sdk";
import { FORM_SUBMISSION_RECEIVED_EVENT } from "@jini-ai/cms/forms";
import { adaptLegacyAuthorize, requireToolPermission, type AgentToolDefinition, type ToolContributor } from "@jini-ai/core";
import type { AuthorizeFn } from "@jini-ai/core/contracts/events";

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
export const eventDirectoryTool = {
  name: id, sideEffects: "none", authorization: { permission: "admin.integrations.manage" },
  description: "Search plugin hooks and webhook events by name, meaning, sender or payload field. Omit query to list all.",
  inputSchema: { type: "object", additionalProperties: false, properties: { query: { type: "string" } } },
} satisfies AgentToolDefinition;

export function contributeEventDirectory(): ToolContributor<{ authorize: AuthorizeFn; workspaceId: string }, AssistantSurfaceDeps> {
  return {
    domain: "integration-events",
    risk: new Map([[id, "none"]]),
    build: deps => [{
      descriptor: {
        id, readOnly: true, sideEffects: eventDirectoryTool.sideEffects,
        description: eventDirectoryTool.description,
        inputSchema: eventDirectoryTool.inputSchema,
        metadata: eventDirectoryMetadata[id],
      },
      policy: { authorize: () => "allow" },
      handler: async ctx => {
        await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
          principalId: ctx.principal.id, permission: "admin.integrations.manage" }, { entityType: "webhook_subscription" });
        return eventDirectory((ctx.input as { query?: string })?.query);
      },
    }],
  };
}

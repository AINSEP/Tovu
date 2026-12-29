/**
 * @file The assistant's `newsletter_import_subscriptions`: the admin's "import subscribers"
 * action over the same `importSubscriptions` service. It emails every new subscriber a
 * confirmation link, so a person approves a card showing how many are affected.
 */
import {
  adaptLegacyAuthorize, buildDomainRegistrations, indexCatalogById, refuseUnexpectedKeys, requireInputRecord, requireString,
  requireToolPermission, ToolInputError, ToolPermissionDeniedError,
  type AgentToolDefinition, type DerivedRiskByToolId, type ToolContributor, type ToolExecutionContext, type ToolRegistration,
} from "@jini-ai/core";
import { forbiddenRule, withModelFacingErrors } from "@jini-ai/core/model-facing-tool-errors";
import { NewsletterListNotFoundError, NewsletterValidationError } from "@jini-ai/user-management/newsletter/errors";
import { redactDiagnosticDetail } from "@jini-ai/core/redaction";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { importSubscriptions } from "@jini-ai/user-management/newsletter/subscriptions";
import { approvalToolHandler } from "#src/contracts/core/human-confirm";
import { newsletterImportMetadata } from "../../contracts/core/tool-metadata/admin-parity.js";
import { buildSubscriptionsDeps } from "./deps-builders.js";
import type { NewsletterToolDeps } from "./tool-registrations.js";

const IMPORT = "newsletter_import_subscriptions";
/** The service's own batch bound, stated in the schema so a model splits a longer list up front. */
const BATCH_MAX = 500;

export const newsletterImportCatalog: readonly AgentToolDefinition[] = [
  { name: IMPORT, sideEffects: "mutates-durable-state", authorization: { permission: "admin.newsletter.subscriber.manage" },
    description: `Add up to ${BATCH_MAX} existing members to one subscriber list at once. Arguments: listId (from newsletter_list_lists) and ` +
      "subscriberIds (existing Members subscriber ids). A human confirms a card showing the count. Each new subscription is pending and is " +
      "emailed a confirmation link; no newsletter is sent. Returns createdCount and a failed row for each id that could not be added.",
    inputExample: { listId: "list-id", subscriberIds: ["member-id-1", "member-id-2"] },
    inputSchema: { type: "object", additionalProperties: false, required: ["listId", "subscriberIds"], properties: {
      listId: { type: "string", minLength: 1 },
      subscriberIds: { type: "array", minItems: 1, maxItems: BATCH_MAX, items: { type: "string", minLength: 1 } },
    } } },
];
export const newsletterImportRisk: DerivedRiskByToolId = new Map([[IMPORT, "mutates-durable-state"]]);

function parseInput({ ctx }: { ctx: ToolExecutionContext }): { listId: string; subscriberIds: string[] } {
  const input = requireInputRecord({ input: ctx.input });
  refuseUnexpectedKeys({ input, allowed: ["listId", "subscriberIds"] });
  const ids: unknown = input.subscriberIds;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > BATCH_MAX || !ids.every(id => typeof id === "string" && id !== "")) {
    throw new ToolInputError({ message: `${IMPORT}: subscriberIds must be a list of 1 to ${BATCH_MAX} member ids. Nothing was imported.` });
  }
  return { listId: requireString({ input, key: "listId" }), subscriberIds: ids as string[] };
}

/** Each new row sends one email, and the service takes no abort signal, so rows go in small
 *  chunks and Stop is honoured between them. @complexity O(n) for n subscriber ids. */
const CHUNK_SIZE = 10;

async function importInChunks(
  { deps, ctx, listId, subscriberIds }: { deps: NewsletterToolDeps; ctx: ToolExecutionContext; listId: string; subscriberIds: readonly string[] },
  _optional = {},
) {
  let createdCount = 0;
  let processedCount = 0;
  const failed: { subscriberId: string | undefined; code: string; message: string }[] = [];
  const undelivered: { subscriberId: string | undefined }[] = [];
  while (processedCount < subscriberIds.length && !ctx.signal.aborted) {
    const chunk = subscriberIds.slice(processedCount, processedCount + CHUNK_SIZE);
    const result = await importSubscriptions({
      deps: buildSubscriptionsDeps({ deps }),
      input: { workspaceId: deps.workspaceId, listId, subscribers: chunk.map(subscriberId => ({ subscriberId, source: "import" as const })) },
    });
    createdCount += result.created.length;
    failed.push(...result.failed.map(row => ({ subscriberId: chunk[row.index], code: row.code, message: redactDiagnosticDetail({ input: row.message }) })));
    // A refused confirmation email leaves a saved, pending subscription, so it is not a failed row.
    undelivered.push(...(result.undelivered ?? []).map(({ index, ...refusal }) => ({ ...refusal, subscriberId: chunk[index] })));
    processedCount += chunk.length;
  }
  return {
    imported: true, createdCount, failed,
    ...(undelivered.length > 0 ? { undelivered, note: `The mail provider refused ${undelivered.length} confirmation email(s). Those subscribers stay pending and did not receive a link.` } : {}),
    ...(processedCount < subscriberIds.length ? { stopped: true, notProcessedCount: subscriberIds.length - processedCount } : {}),
  };
}

export function buildNewsletterImportRegistrations(
  { deps, surfaces }: { deps: NewsletterToolDeps; surfaces: AssistantSurfaceDeps }, _optional = {},
): ToolRegistration[] {
  const handler = approvalToolHandler({ surfaces,
    prepare: async ({ ctx }) => {
      const input = parseInput({ ctx });
      await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
        principalId: ctx.principal.id, permission: "admin.newsletter.subscriber.manage" }, { entityType: "newsletter_subscription" });
      await deps.newsletterReady;
      // Refused before the card: nobody should approve an import the service will reject.
      const list = await deps.newsletterListRepo.findById({ workspaceId: deps.workspaceId, id: input.listId });
      if (list?.status !== "active") {
        throw new ToolInputError({ message: `${IMPORT}: there is no active subscriber list with that listId. Nothing was imported. Use newsletter_list_lists to pick one.` });
      }
      return { ...input, listName: list.name };
    },
    describe: ({ prepared }) => ({ toolId: IMPORT, errorCode: "NEWSLETTER_IMPORT", title: "Import these subscribers?",
      details: [
        { label: "Subscriber list", value: prepared.listName },
        { label: "Subscribers to import", value: String(prepared.subscriberIds.length) },
      ],
      warning: "Each new subscriber is emailed a confirmation link and stays pending until they click it.",
      danger: false, confirmLabel: "Import subscribers",
    }),
    run: async ({ ctx, prepared }) => {
      ctx.signal.throwIfAborted();
      return importInChunks({ deps, ctx, ...prepared });
    },
  }, { flag: "imported" });
  return buildDomainRegistrations({
    domain: "newsletter", catalogModule: "features/newsletter/import-tool.ts", metadata: newsletterImportMetadata,
    catalog: indexCatalogById({ catalog: newsletterImportCatalog }), derivedRisk: newsletterImportRisk,
    handlers: withModelFacingErrors({ handlers: { [IMPORT]: handler }, rules: [
      forbiddenRule({ domainPrefix: "NEWSLETTER", error: ToolPermissionDeniedError }),
      { error: NewsletterListNotFoundError, code: "NEWSLETTER_LIST_NOT_FOUND" },
      { error: NewsletterValidationError, code: "NEWSLETTER_VALIDATION_FAILED" },
    ] }),
  });
}

/** Its own contributor, so this module alone claims the import's handler and risk entry. */
/** Its own contributor: the package's newsletter builder and risk map stay exactly as shipped. */
export function contributeNewsletterImportTools(): ToolContributor<NewsletterToolDeps, AssistantSurfaceDeps> {
  return { domain: "newsletter-import", risk: newsletterImportRisk,
    build: (deps, surfaces) => buildNewsletterImportRegistrations({ deps, surfaces }) };
}

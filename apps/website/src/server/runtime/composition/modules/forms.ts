import { notificationPorts } from "#src/features/forms/notification-routing";
import type { Request } from "express";
/**
 * @file `registerFormNotifySubscriber` — the Forms-owned outbox subscriber (SPEC-010 REQ-12,
 * ADR-PIPE-010 C-009).
 *
 * Purpose:
 * Subscribes `form.submission.received`; on a notify-enabled definition, calls `MailerPort.send()`
 * per configured recipient through an isolated durable job. The one piece of Forms-owned business logic riding the outbox — kept
 * separate from the webhook-fanout forwarding (which is not Forms-owned logic; see
 * `apps/website/src/server/runtime/composition/app.ts`'s wiring). Legacy hosts log failures; durable recipient jobs propagate
 * failures to their own outbox row, outside the source `EventBusPort.publish()` subscriber loop (`core/events/memory-bus.ts`'s `publish`
 * does not catch handler errors itself — a subscriber that fails to catch its own errors would
 * break every OTHER subscriber to the same event, including the webhook fan-out). Recipient jobs
 * keep those failures separate while preserving retry and terminal status.
 *
 * Deliberately duplicates the `'form.submission.received'` topic-name literal rather than
 * importing it from `./manifest` — see `types.ts`'s file header for why domain code never reads
 * the manifest back.
 */
import { registerFormAttachmentCleanup, registerFormNotifySubscriber, type FormSubmissionRepoPort } from "@jini-ai/cms/forms";
import type { FormDefinitionRepoPort } from "@jini-ai/core/contracts/site/cms-forms";
import type { Tracker } from "@jini-ai/core/contracts/site/diagnostics-observability";
import type { EventBusPort } from "@jini-ai/core/contracts/events";
import { mailSenderIdentityFor } from "#src/platform/mail/index";
import type { PositionalMailer as MailerPort, MailSenderIdentityPort } from "@jini-ai/platform/mail";
import type { ServerModuleHandle } from "./types.js";

interface FormsModuleDeps {
  bus: EventBusPort;
  outbox?: import("@jini-ai/core/contracts/events").OutboxPort;
  fileCleanup?: Omit<Parameters<typeof registerFormAttachmentCleanup>[0], "bus">;
  tracker: Tracker;
  mailer: MailerPort;
  formDefinitionRepo: FormDefinitionRepoPort;
  formSubmissionRepo: FormSubmissionRepoPort;
  visitorAnalyticsDeliveryAllowed?: import('@jini-ai/analytics/site/contracts').VisitorAnalyticsDeps<Request>['visitorAnalyticsDeliveryAllowed'];
  /** Resolves each notification's From (`platform/mail/sender-identity.ts`); absent, the placeholder
   *  is used only while `mailer` is non-delivering. */
  senderIdentity?: MailSenderIdentityPort;
}

/** Placeholder From for a non-delivering mailer; real providers get the site's configured sender. */
const FORMS_FALLBACK_SENDER = { email: "no-reply@forms.local", name: "Forms" } as const;

/**
 * @file ADR-046 Phase 3 (SPEC-031) — the `forms` module: owns starting the C-009 notify
 * subscriber (`registerFormNotifySubscriber`, SPEC-010/ADR-PIPE-010 W-004) — Forms' own,
 * business-logic subscription to `form.submission.received`. The SIBLING webhook-fanout
 * subscription to the same event is deliberately NOT here — see `modules/integrations.ts`'s file
 * header for why cross-feature integration is Integrations' job, not Forms'.
 */
export function createFormsModule(deps: FormsModuleDeps): ServerModuleHandle {
  return {
    name: "forms",
    start: () => {
      if (deps.fileCleanup) void registerFormAttachmentCleanup({ bus: deps.bus, ...deps.fileCleanup });
      void deps.bus.subscribe<{ workspaceId: string; formDefinitionId: string; deliveryMode?: string;
        analyticsProvenance?: import('@jini-ai/cms/forms/site/analytics-provenance').FormAnalyticsProvenance }>({
        eventName: "form.submission.received",
        handler: async (event) => {
          const proof = event.payload.analyticsProvenance;
          if (proof?.granted !== true || !proof.subjectId) return;
          const definition = await deps.formDefinitionRepo.findById({ workspaceId: event.payload.workspaceId, id: event.payload.formDefinitionId });
          if (!definition) return;
          // The definition read can yield; recheck visitor consent immediately before delivery.
          if (!proof.consentProof || !await deps.visitorAnalyticsDeliveryAllowed?.({ proof: proof.consentProof })) return;
          // The provider dedupes retries with this committed domain event id; no form answers leave.
          void deps.tracker.capture({ name: "form_submitted", userId: proof.subjectId }, { properties: {
            eventId: event.id, formId: definition.id, formSlug: definition.slug,
            deliveryMode: event.payload.deliveryMode === "remote_import" ? "remote_import" : "live",
          } });
        },
      });
      const senderIdentity = mailSenderIdentityFor({ mailer: deps.mailer }, { senderIdentity: deps.senderIdentity });
      void registerFormNotifySubscriber({
        ...deps,
        ...notificationPorts(deps),
        // The Jini subscriber takes one fixed sender, but the From is per workspace and read fresh
        // per send, so the mailer seam below replaces it. A `SenderIdentityNotConfiguredError` thrown
        // there is logged by the subscriber as a failed send, like any other send failure.
        sender: FORMS_FALLBACK_SENDER,
        logger: { warn: ({ message }, { error } = {}) => console.warn(message, ...(error === undefined ? [] : [error])) },
        mailer: {
          send: async ({ message, options }) => {
            const from = await senderIdentity.resolve({ workspaceId: message.workspaceId, fallback: FORMS_FALLBACK_SENDER });
            return deps.mailer.send({ ...message, from }, options);
          },
        },
      }, {});
    },
  };
}

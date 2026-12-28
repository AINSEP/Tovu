# Forms — Tovu host wiring

The forms domain lives in `@jini-ai/cms/forms` (`Jini/packages/cms/src/forms/**`).
The universal entry owns rules, records, services, attempts and rendering; `/html` owns authoring
and the submission view, `/sql` owns queries, and `/express` owns the public HTTP handler.
Tovu imports those owners directly. The original architecture notes below are historical.

| Tovu file | Host responsibility |
| --- | --- |
| `index.ts` | Permission/reserved-slug binding, authoring, email validation, SHA-256 attempts and background dispatch. |
| `platform/db/content-tables.ts` | The unchanged definition/submission table names (host schema); repos are built with `@jini-ai/cms/forms/sql` `formDefinitionRepoFor`/`formSubmissionRepoFor`. |
| `submission-ip-expiry-sweep.ts` | Boot pass, daily timer and shutdown. |
| `publish-content.ts` | Tovu publication resource registration. |
| `tool-registrations.ts`, `agent-tools.ts` | Tovu tool IDs, policy and model-facing catalog. |
| `slug-conflict-hint.ts` | The assistant's create path names a free slug when its slug is taken; the admin form keeps its plain message. |

Routes, permission strings, stored fields_json (including mode/html), cookie/query names and the
_attempt 60-second window are unchanged. No schema or migration changes are part of this switch.

# forms Overview

Owns the Contact Form — AW-7's Tier-1 ("declarative, zero-code") sample plugin (SPEC-010,
ADR-PIPE-010). An operator declares a form definition (name, workspace-unique slug, a closed
field-type vocabulary — text/email/textarea/checkbox), the public site accepts submissions against
that declaration, submissions land in an admin-viewable log, and every accepted submission can
trigger an email notification (`MailerPort`, ADR-037) and/or a webhook fan-out (the existing
ADR-036 subsystem — Forms adds zero webhook-dispatch code, only the event).

## Responsibilities

- Own `form_definitions`/`form_submissions` (two new, core-owned, bespoke tables — not the generic
  ADR-022 `entries` model, which doesn't exist in this repo).
- Validate the closed field-type vocabulary and a submission payload against a definition's
  declared fields (`forms.ts` — the pure "one evaluator").
- Admin definition CRUD (create/update/setStatus) through the existing `executeCommand` gateway
  (`write-service.ts`), mirroring `posts`/every other gateway-routed admin mutation.
- The sole public submission write path (`submit-service.ts`'s `submitForm`), deliberately
  bypassing `executeCommand` (no actor/permission fits an anonymous visitor) — mirrors
  `routes/site/analytics-ingest.ts`'s precedent.
- Enqueue `form.submission.received` on the core outbox for every accepted submission, consumed by
  both `notify-subscriber.ts` (Forms-owned) and `integrations`' `enqueueDelivery` (forwarded from
  one line in `server/runtime/composition/app.ts` — zero Forms-owned webhook logic).
- Reuse the existing `server/middleware/rate-limit.ts` fixed-window limiter (`rate-limit-profile.ts`
  wraps it with a `(sourceIp, formDefinitionId)` composite key) rather than hand-rolling a second one.

## Rules

- A form definition is deleted like everything else — through the Trash (owner ruling 2026-09-21,
  superseding the original INV-08 "never deleted" wording): deleting moves it to the Trash, and it
  is removed permanently only by a Trash purge (a human on the Trash screen, or the 60-day
  sweeper), which removes its submissions with it; restore brings it back with its submissions.
  `FormDefinitionRepoPort` structurally has no delete method — that path is the Trash, not this
  port. A submission's own delete (REQ-14) likewise moves it to the Trash; only a purge deletes it
  permanently.
- `slug` is set once at creation and is never accepted from an `UPDATE_FORM_DEFINITION` patch
  (behavior.spec.md §1.1) — enforced in `write-service.ts`'s `updateFormDefinition`.
- An update patch may never omit a field id present in the current definition (behavior.spec.md
  §1.2) — historical `form_submissions.data_json` rows reference field ids by key (INV-01).
- A honeypot-tripped submission (`_hp` present and non-empty after trim) never persists a row,
  never emits the event, never triggers notification/webhook — but returns the identical `201`
  response as a genuine accept (REQ-08/INV-04) — see `isHoneypotTripped`/`submitForm`.
- A double submit stores ONE row and answers both requests `accepted`. Every served form carries a
  fresh hidden `_attempt` token (`injectFormAttemptTokens`, `http/site/form-render.ts`, applied by
  `routes/site/pages.ts`); a repeat of one token (or, with no token, of the same IP and body) within
  60s of its acceptance is answered without a row. The claim is atomic in process memory and never
  persisted; submission ids are random; the row and its outbox event commit in one transaction, so
  a failed enqueue leaves nothing behind and its retry is stored — see `submission-attempts.ts`.
- `submit-service.ts` never `await`s `processOutbox(...)` or any mail/webhook-adjacent call inline
  — always `void`, so a slow/broken mail provider can never block the public response (REQ-16/
  INV-05, AC-24). This is a standing Code Review gate (ADR-PIPE-010 Enforcement).
- `manifest.ts` is plain, JSON-serializable data only — zero functions/closures, never imported by
  `forms.ts`/`write-service.ts`/`submit-service.ts`/`notify-subscriber.ts` (the OQ-01 seam that
  keeps a future real Tier-1 loader retrofit a wiring change, not a rewrite).
- No import of `repo.memory.ts`/`repo.sqlite.ts` from outside `write-service.ts`/`submit-service.ts`
  (the chokepoint boundary is a review-time architecture check, mirroring ADR-022's CI-canary
  pattern).

## Key Files

| File | Purpose |
|---|---|
| `manifest.ts` | THE OQ-01 seam — plain data declaration of Forms' Tier-1-shaped surface. |
| `types.ts` | Shared record/DTO shapes. |
| `forms.ts` | Pure validation core: `validateFieldDescriptors`, `validateSubmissionPayload`, `isHoneypotTripped`. |
| `write-service.ts` | Admin definition mutations, wraps `executeCommand`. |
| `submit-service.ts` | The public submission write path (`submitForm`), fire-and-forget outbox drain. |
| `notify-subscriber.ts` | Outbox subscriber: `MailerPort.send()` per configured recipient. |
| `@jini-ai/cms/forms/site/rate-limit-profile` | `FORMS_SUBMIT_PROFILE` (moved to Jini); the composite key builder is `@jini-ai/cms/forms`. |
| `ports.ts` | `FormDefinitionRepoPort`, `FormSubmissionRepoPort` (rule-of-two). |
| `repo.memory.ts` / `@jini-ai/cms/forms/sql` | The two adapters. |
| `errors.ts` | Typed domain errors mapped 1:1 to `errors.spec.md` §2. |

## Out of Scope (this pass)

- A real Tier-1 plugin-manifest loader/registry — `manifest.ts` is the seam, not the loader.
- `webhookSigner`/`KeyringPort` production wiring, and a SQLite adapter for
  `webhook_subscriptions`/`webhook_deliveries` — pre-existing `integrations` gaps, unaffected by Forms.
- A drag-and-drop form builder, file-upload fields, CAPTCHA, multi-step forms.

## Wiring

- `FORMS_SUBMIT_PROFILE` comes from `@jini-ai/cms/forms/site/rate-limit-profile`; the host builds the
  limiter (`createRateLimiter({ profile: FORMS_SUBMIT_PROFILE, clock })`) in its route-deps composition
  and injects it as `formsRateLimiter`.
- `FormAnalyticsProvenance` comes from `@jini-ai/cms/forms/site/analytics-provenance`; the host's
  consent layer builds the value and passes it as the `analyticsProvenance` option of the submit path.
- Form slugs come from `toSlug`, imported directly from `@jini-ai/cms/html/site/slug` in
  `index.ts` (P12 cut #7). No host slug copy remains.

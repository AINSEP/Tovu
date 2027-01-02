import type { DomainEvent } from "@jini-ai/core/contracts/events";
import { AsyncLocalStorage } from "node:async_hooks";
import { FORM_SUBMISSION_RECEIVED_EVENT, FormFieldValidationError, MAX_NOTIFY_RECIPIENTS,
  type FormDefinitionRecord, type NotifyConfig, type RegisterFormNotifySubscriberDeps } from "@jini-ai/cms/forms";
import type { FormDefinitionRepoPort } from "@jini-ai/core/contracts/site/cms-forms";
import type { ToolDescriptor } from "@jini-ai/core";
import { answers, InvalidCondition, matches, validateCondition, type Condition } from "./conditions.js";

type Route = { when: Condition; recipients: string[] };
export type RoutedNotify = NotifyConfig & { routes?: Route[] };
const comparisons = ["equals", "notEquals"];
const presence = ["empty", "notEmpty"];

function invalid(): never {
  const reason = "Use declared fields, valid conditions and recipient addresses within the form recipient limit.";
  throw new FormFieldValidationError({ message: reason, fieldErrors: [{ field: "notify.routes", reason }] });
}

/** Conditions also run where the forms package is absent. Name the field here, at the write boundary. */
export function withFieldErrors<T>(check: () => T): T {
  try { return check(); }
  catch (error) {
    if (!(error instanceof InvalidCondition)) throw error;
    throw new FormFieldValidationError({ message: error.message, fieldErrors: [{ field: error.field, reason: error.message }] });
  }
}

function unique(addresses: string[]) {
  const distinct = new Map<string, string>();
  for (const address of addresses) {
    if (typeof address !== "string" || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) invalid();
    const key = address.toLowerCase();
    if (!distinct.has(key)) distinct.set(key, address);
  }
  return [...distinct.values()];
}

export function validateRoutes({ notify, fields }: Pick<FormDefinitionRecord, "fields"> & { notify: RoutedNotify }) {
  if (notify.routes === undefined) return;
  if (!Array.isArray(notify.routes)) invalid();
  if (!notify.routes.length) return;
  const ids = new Set(fields.map(field => field.id));
  for (const route of notify.routes) {
    withFieldErrors(() => validateCondition(route?.when, "notify.routes", ids));
    if (!Array.isArray(route.recipients) || !route.recipients.length) invalid();
  }
  if (unique(notify.routes.flatMap(route => route.recipients)).length > MAX_NOTIFY_RECIPIENTS) invalid();
  unique(notify.recipients);
}

// Validate the final authored fields inside the audited write, including fields-only edits.
export function routingRepo(repo: FormDefinitionRepoPort, findById: FormDefinitionRepoPort["findById"] = input => repo.findById(input)): FormDefinitionRepoPort {
  return {
    findById: async input => remember(await findById(input)),
    findBySlug: async input => remember(await repo.findBySlug(input)),
    list: async input => (await repo.list(input)).map(remember),
    isSlugTaken: input => repo.isSlugTaken(input),
    create(record) { validateRoutes(record); remember(record); return repo.create(record); },
    update(record, options) { validateRoutes(record); remember(record); return repo.update(record, options); },
  };
}

export function recipients(notify: RoutedNotify, data: Record<string, unknown>) {
  if (!notify.routes?.length) return notify.recipients;
  const selected = notify.routes.filter(route => matches(route.when, id => answers(Object.hasOwn(data, id) ? data[id] : undefined)));
  return unique(selected.length ? selected.flatMap(route => route.recipients) : notify.recipients);
}

type Ports = Pick<RegisterFormNotifySubscriberDeps, "bus" | "formDefinitionRepo" | "formSubmissionRepo">;

type RoutedRead = { repo: FormDefinitionRepoPort; formSubmissionRepo: Ports["formSubmissionRepo"];
  input: Parameters<FormDefinitionRepoPort["findById"]>[0]; id: string | undefined };

const routed = (notify: RoutedNotify | undefined): notify is RoutedNotify => Boolean(notify?.enabled && notify.routes?.length);

/** The form as its notification sees it: the recipients this submission's answers select. */
async function routedDefinition({ repo, formSubmissionRepo, input, id }: RoutedRead) {
  if (!id) return repo.findById(input);
  const definition = await repo.findById(input);
  const notify: RoutedNotify | undefined = definition?.notify;
  if (!definition || !routed(notify)) return definition;
  validateRoutes(definition);
  const submission = await formSubmissionRepo.findById({ workspaceId: input.workspaceId, id });
  if (!submission || submission.formDefinitionId !== definition.id || submission.validation) return null;
  return { ...definition, notify: { ...notify, recipients: recipients(notify, submission.data) } };
}

// Only the source subscription needs the submission id. Keep concurrent events isolated and
// leave the engine's per-recipient outbox jobs, retries and sender resolution untouched.
export function notificationPorts({ bus, formDefinitionRepo: repo, formSubmissionRepo }: Ports): Ports {
  const source = new AsyncLocalStorage<string>();
  return {
    formSubmissionRepo,
    bus: {
      publish: event => bus.publish(event),
      publishBatch: input => bus.publishBatch(input),
      subscribeAll: input => bus.subscribeAll(input),
      subscribe: <T>({ eventName, handler }: { eventName: string; handler: (event: DomainEvent<T>) => Promise<void> }) => bus.subscribe<T>({
        eventName,
        handler: event => eventName === FORM_SUBMISSION_RECEIVED_EVENT
          ? source.run((event.payload as { submissionId: string }).submissionId, () => handler(event))
          : handler(event),
      }),
    },
    formDefinitionRepo: routingRepo(repo, input => routedDefinition({ repo, formSubmissionRepo, input, id: source.getStore() })),
  };
}

export function routingDescriptor(descriptor: ToolDescriptor): ToolDescriptor {
  if (!["forms_create_definition", "forms_update_definition"].includes(descriptor.id)) return descriptor;
  const schema = structuredClone(descriptor.inputSchema) as { properties: { notify: { properties: Record<string, unknown> } } };
  const properties = schema.properties.notify.properties;
  properties.routes = {
    type: "array", description: "Send to all matching routes once per address. notify.recipients is the fallback. Clear with [].",
    items: { type: "object", required: ["when", "recipients"], additionalProperties: false, properties: {
      recipients: properties.recipients,
      when: { type: "object", required: ["match", "rules"], additionalProperties: false, properties: {
        match: { type: "string", enum: ["all", "any"] },
        rules: { type: "array", minItems: 1, items: {
          type: "object", required: ["field", "op"], additionalProperties: false, properties: {
            field: { type: "string" }, op: { type: "string", enum: [...comparisons, ...presence] },
            value: { type: "string", description: "Required for equals and notEquals." },
          },
        } },
      } },
    } },
  };
  return { ...descriptor, inputSchema: schema };
}

// Engine views project only enabled/recipients. Restore routes from the same authorized
// read or write, never from a second (potentially newer) version or a public request.
const views = new AsyncLocalStorage<Map<string, Route[]>>();
function remember<T extends FormDefinitionRecord | null>(record: T): T {
  const notify: RoutedNotify | undefined = record?.notify;
  if (record && notify?.routes) views.getStore()?.set(record.id, notify.routes);
  return record;
}

export async function ownerRoutingView<T>(run: () => T | Promise<T>): Promise<T> {
  const routes = new Map<string, Route[]>();
  const result = await views.run(routes, run);
  if (!routes.size) return result;
  type View = { id: string; notify: RoutedNotify };
  const body = result as { value?: { data?: View | View[] }; definition?: View; definitions?: View[] };
  const data = body.value?.data ?? body.definition ?? body.definitions;
  for (const item of Array.isArray(data) ? data : [data]) {
    if (!item?.notify) continue;
    const saved = routes.get(item.id);
    if (saved) item.notify.routes = structuredClone(saved);
  }
  return result;
}

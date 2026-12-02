import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { NO_INCIDENT_REPORTER } from "#src/server/__tests__/helpers/composed-reporter-probe";
import assert from "node:assert/strict";
import test from "node:test";

import type { ToolExecutionContext } from "@jini-ai/core";

import { InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import { READ_ONLY_WIDGET_POST_WRITES } from "#src/features/widgets/deps";
import { InMemoryChangeSetRepo } from "@jini-ai/cms/core/commands";
import { InMemoryEntryRefsRepo } from "@jini-ai/cms/widgets";
import { InMemoryContentTypeRepo } from "@jini-ai/cms/content-types";
import { InMemoryEntryRepo } from "@jini-ai/cms/entries";
import { InMemoryPostRepo } from "../../features/post/index.js";
import { PRE_AUTHORIZED } from "@jini-ai/cms/widgets";
import { WidgetEmbedGuardrailError, WidgetEmbedReorderCountMismatchError, WidgetReferencedError } from "@jini-ai/cms/widgets";
import { WidgetAreaConflictError, WidgetAreaNotFoundError, WidgetEmbedHostNotFoundError, WidgetEmbedHostUnsupportedError, WidgetEmbedPlacementNotFoundError, WidgetForbiddenError, WidgetInstanceNotFoundError, WidgetVersionConflictError } from "@jini-ai/cms/widgets";
import { InMemoryWidgetRegionBindingRepo } from "@jini-ai/cms/widgets";
import { buildWidgetsRegistrations } from "../../features/widgets/tool-registrations.js";
import type { WidgetsRouteDeps } from "../../features/widgets/deps.js";
import { widgetErrorToResponse } from "../inbound/admin-http/http/widgets.js";
import { createFakeClock } from "#src/__tests__/support/fake-clock";

/**
 * @file RED regression test (`2026-09-15-widgets-insert-embed-PLAN.md` T4): pins that the
 * HTTP-facing mapper (`widgetErrorToResponse`, `server/inbound/admin-http/http/widgets.ts`) and the
 * model-facing mapper (`toModelFacingWidgetsError`, `features/widgets/tool-registrations.ts`) never
 * drift onto two different codes for the same typed error. Both mappers are private/unexported by
 * design (`toModelFacingWidgetsError` is a local helper, not part of this module's public surface),
 * so each error here is thrown from a stubbed `entryRepo.findById` through a REAL wired
 * registration (`widgets_get_instance`) rather than importing the model-facing mapper directly —
 * the same "drive it through the real seam" discipline `tool-registrations.delegated-error-status
 * .test.ts` (T2) uses.
 *
 * RED today: the new error classes did not exist yet, and the tool path was not reclassified — a
 * `WidgetEmbedHostNotFoundError`/`WidgetEmbedHostUnsupportedError` case could not even be
 * constructed, and every other case's caught error was `INTERNAL_ERROR`-shaped internally (no
 * `CODE:` prefix at all to compare).
 */

const WORKSPACE_ID = "ws-1";
const NOW = "2026-09-15T00:00:00.000Z";

test("WidgetForbiddenError: an unrecognized message keeps empty permission and reason details", () => {
  const message = "widget access was refused";
  assert.deepEqual(widgetErrorToResponse({ err: new WidgetForbiddenError({ message }) }, { reporter: NO_INCIDENT_REPORTER }), {
    status: 403,
    body: {
      error: message,
      code: "WIDGETS_FORBIDDEN",
      details: { permission: "", reason: "" },
    },
  });
});

// The embed insert/reorder and trash paths raise these three; each keeps its structured detail
// on the HTTP body so the admin client can explain the refusal without parsing the message.
test("widgetErrorToResponse maps embed-reorder, embed-guardrail and referenced errors with their details", () => {
  assert.deepEqual(
    widgetErrorToResponse({ err: new WidgetEmbedReorderCountMismatchError({ message: "expected 3 placements, got 2", expectedCount: 3, actualCount: 2 }) }, { reporter: NO_INCIDENT_REPORTER }),
    { status: 400, body: { error: "expected 3 placements, got 2", code: "WIDGETS_EMBED_REORDER_COUNT_MISMATCH", details: { expectedCount: 3, actualCount: 2 } } },
  );
  assert.deepEqual(
    widgetErrorToResponse({ err: new WidgetEmbedGuardrailError({ message: "a widget cannot embed itself", reason: "recursion" }) }, { reporter: NO_INCIDENT_REPORTER }),
    { status: 400, body: { error: "a widget cannot embed itself", code: "WIDGETS_EMBED_GUARDRAIL_VIOLATION", details: { reason: "recursion" } } },
  );
  const referencingLocations = [{ kind: "region" as const, entryId: "area-1" }, { kind: "embed" as const, entryId: "post-2" }];
  assert.deepEqual(
    widgetErrorToResponse({ err: new WidgetReferencedError({ message: "widget 'w' is still referenced", referencingLocations }) }, { reporter: NO_INCIDENT_REPORTER }),
    { status: 409, body: { error: "widget 'w' is still referenced", code: "WIDGETS_REFERENCED", details: { referencingLocations } } },
  );
});

function makeRouteDeps(entryRepo: WidgetsRouteDeps["entryRepo"]): WidgetsRouteDeps {
  let counter = 0;
  return {
    workspaceId: WORKSPACE_ID,
    clock: createFakeClock({ startIso: NOW }),
    idGen: { newId: () => `id-${++counter}` },
    outbox: new InMemoryOutbox(),
    entryRepo,
    contentTypeRepo: new InMemoryContentTypeRepo(),
    entryRefsRepo: new InMemoryEntryRefsRepo(),
    widgetBindingRepo: new InMemoryWidgetRegionBindingRepo(),
    postRepo: new InMemoryPostRepo({}),
    changeSets: new InMemoryChangeSetRepo(),
    pluginBeforeSaveHook: async () => assert.fail("widgets_get_instance must not run the write hook"),
    widgetPostWrites: READ_ONLY_WIDGET_POST_WRITES,
    authorize: PRE_AUTHORIZED,
    // Only the read path (`widgets_get_instance`) is driven here; a trash call would be a contract change.
    removeWidget: async () => { throw new Error("widgets_get_instance is not expected to remove a widget"); },
    forgetRemovedPost: async () => { throw new Error("widgets_get_instance is not expected to forget a removed post"); },
  };
}

function executionContext(input: unknown): ToolExecutionContext {
  return { executionId: "exec-1", principal: { id: "principal-1" }, run: { id: "run-1" }, input, signal: new AbortController().signal };
}

/** Throws `toThrow` from `entryRepo.findById` and reaches the model-facing mapper through the real
 *  `widgets_get_instance` registration — `getWidgetInstance` (`read-service.ts:62`) calls
 *  `entryRepo.findById` unconditionally right after its permission check, so this seam is generic
 *  across every error class under test here, not specific to widget-instance lookups. */
async function throwThroughRealRegistration(toThrow: Error): Promise<unknown> {
  const entryRepo = new InMemoryEntryRepo();
  entryRepo.findById = async (input) => {
    assert.deepEqual(input, { workspaceId: WORKSPACE_ID, id: "whatever" });
    throw toThrow;
  };
  const deps = makeRouteDeps(entryRepo);
  const registration = buildWidgetsRegistrations(deps).find((r) => r.descriptor.id === "widgets_get_instance");
  assert.ok(registration, "expected widgets_get_instance to be wired");

  try {
    await registration.handler(executionContext({ widgetInstanceId: "whatever" }));
    throw new Error("expected the stubbed entryRepo.findById error to propagate, but the call succeeded");
  } catch (err) {
    return err;
  }
}

const CASES: ReadonlyArray<{ name: string; make: () => Error }> = [
  { name: "WidgetInstanceNotFoundError", make: () => new WidgetInstanceNotFoundError({ message: "widget instance 'x' was not found" }) },
  { name: "WidgetAreaNotFoundError", make: () => new WidgetAreaNotFoundError({ message: "region 'x' is not bound" }) },
  {
    name: "WidgetEmbedHostNotFoundError",
    make: () => new WidgetEmbedHostNotFoundError({ message: `host entry 'x' was not found in workspace '${WORKSPACE_ID}' (it must be the id of an existing, non-trashed post, page, or content entry)` }),
  },
  {
    name: "WidgetEmbedHostUnsupportedError",
    make: () => new WidgetEmbedHostUnsupportedError({ message: "host 'x' is an HTML-format page, which has no rich-text body for widgetEmbed nodes", reason: "html-page" }),
  },
  {
    name: "WidgetEmbedPlacementNotFoundError",
    make: () => new WidgetEmbedPlacementNotFoundError({ message: "no widget embed with placementId 'x' was found in host 'y'" }),
  },
  { name: "WidgetVersionConflictError", make: () => new WidgetVersionConflictError({ message: "post 'x' was modified by another save (expected version 1, current version 2)", currentVersion: 2 }) },
  { name: "WidgetAreaConflictError", make: () => new WidgetAreaConflictError({ message: "widget_area 'x' was modified by another save (expected version 1, current version 2)", currentVersion: 2 }) },
  {
    name: "WidgetForbiddenError",
    // Real message shape from `authorize-helper.ts`'s `requireWidgetPermission`, which is what
    // `widgetForbiddenToResponse` (`widgets.ts`) parses for its `details.permission`/`details.reason`.
    make: () => new WidgetForbiddenError({ message: "principal 'x' lacks permission 'widgets.read' (not granted)" }),
  },
];

for (const { name, make } of CASES) {
  test(`${name}: the model-facing code prefix and the HTTP-facing widgetErrorToResponse code agree`, async () => {
    const httpCode = widgetErrorToResponse({ err: make() }, { reporter: NO_INCIDENT_REPORTER }).body.code;

    const modelFacingErr = await throwThroughRealRegistration(make());
    assert.ok(modelFacingErr instanceof Error, `expected an Error, got ${String(modelFacingErr)}`);
    const message = (modelFacingErr as Error).message;
    const colonIndex = message.indexOf(":");
    assert.ok(colonIndex > 0, `expected a 'CODE: ...' shaped message, got ${JSON.stringify(message)}`);
    const modelCode = message.slice(0, colonIndex);

    assert.equal(modelCode, httpCode, `model-facing code '${modelCode}' must match HTTP code '${httpCode}' for ${name}`);
  });
}

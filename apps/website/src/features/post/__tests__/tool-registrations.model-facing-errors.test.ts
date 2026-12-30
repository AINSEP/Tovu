/**
 * @file RED regression suite for the Posts/Pages half of the 2026-09-16 "always say the real
 * reason" sweep, modelled on `features/members/__tests__/tool-registrations.model-facing-errors.
 * test.ts`: it drives the REAL delegated-tool-call transport (`delegatedToolExecuteRoute` over a
 * real `ToolRegistry`/`ToolExecutor`/`RunLifecycle`) so what is asserted is literally the payload a
 * spawned agent CLI receives.
 *
 * That seam is the whole point. The redaction lives in the TRANSPORT, not in the handler: a
 * handler-level `assert.rejects` passes against this bug, because the handler does throw the right
 * class — it is `ToolExecutor` (anything not `instanceof ToolInputError` => `errorKind: 'internal'`)
 * and then `delegatedToolExecuteRoute`'s SEC-005 redaction that turn it into
 * `{ code: "INTERNAL_ERROR", message: "an internal error occurred" }`.
 *
 * RED before the fix, for every case below except the two non-interference guards:
 * `{ ok: false, error: { code: "INTERNAL_ERROR", message: "an internal error occurred", requestId }}`.
 * Posts/Pages had a CORRECT reclassifier (`toModelFacingUpdateError`) wired at exactly ONE of six
 * handlers, so `PostNotFoundError`, `PostConflictError`, `PostValidationError`, the kit's
 * `ForbiddenError` and `content_post_delete`'s own version re-check all reached the model as the
 * same opaque 500 a crash produces.
 *
 * The ordering case is the one that could regress silently: `PostVersionConflictError extends
 * PostConflictError`, so a list that puts the superclass first still answers every conflict — with
 * the WRONG code and without the re-read guidance.
 *
 * `content_post_delete`'s no-emitSurface guard case left this file with the guard itself: since
 * 6eac86229 (owner, 2026-10-01) a soft delete runs with no confirmation channel, which
 * `agent-tools.delete-confirmation.test.ts` ("n06") asserts.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { createToolRegistry, ToolInputError } from "@jini-ai/core";
import { createInMemoryEventLog, createRunLifecycle, createToolExecutor } from "@jini-ai/daemon";
import { delegatedToolExecuteRoute } from "@jini-ai/daemon/http";

import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { InMemoryChangeSetRepo } from "@jini-ai/cms/core/commands";
import { InMemoryEventBus, InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import { postAgentToolCatalog } from "#src/features/post/post-catalog-host";
import { InMemoryPostRepo } from "../repo.memory.js";
import { buildPostRegistrations } from "../tool-registrations.js";
import { type PostToolDeps } from "../tool-registrations.js";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { InMemoryPresentationSettingsRepo } from "../../presentation/index.js";
import type { DiscoveredTheme } from "../../theme/index.js";
import { createRouteIncidentReporter } from "../../../server/__tests__/helpers/route-incident-reporter.js";


const WORKSPACE_ID = "ws-post-model-facing";
const PRINCIPAL_ID = "principal-under-test";
const NOW = "2026-09-16T00:00:00.000Z";
const EMPTY_DOC = { type: "doc", content: [] };

function makeRouteDeps(options: { allow?: boolean } = {}) {
  const allow = options.allow ?? true;
  let counter = 0;
  const postRepo = new InMemoryPostRepo({});
  const deps = {
    workspaceId: WORKSPACE_ID,
    clock: { nowMs: () => Date.parse(NOW) },
    idGen: { newId: () => `id-${++counter}` },
    changeSets: new InMemoryChangeSetRepo(),
    outbox: new InMemoryOutbox(),
    bus: new InMemoryEventBus(),
    postRepo,
    postSearch: { search: async () => [] },
    authorize: async () =>
      allow ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" },
  } as unknown as PostToolDeps;
  return { deps, postRepo };
}

async function buildHarness(deps: PostToolDeps) {
  const registry = createToolRegistry({});
  for (const registration of buildPostRegistrations(deps, { surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }) })) {
    registry.register(registration);
  }
  const toolExecutor = createToolExecutor({ registry });
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef: "ctx-1" });
  return { run, lifecycle, toolExecutor, resolvePrincipal: () => ({ id: PRINCIPAL_ID }) };
}

type Harness = Awaited<ReturnType<typeof buildHarness>>;

/** The contract's refusal names each bad field (never its value) and what was wrong with it. */
const invalidArguments = (issue: string) => `Invalid command arguments. ${issue} Resend the corrected input shown in the command contract.`;
const EXPECTED_VERSION_NOT_AN_INTEGER = invalidArguments('Field "/expectedVersion" has the wrong type. Expected integer and received string.');

/** The field paths a contract refusal names. */
function refusedFields(error: unknown) {
  return (error as { details?: { issues: { path: string }[] } }).details?.issues.map(issue => issue.path);
}

async function handlerRejection({ deps, toolId, input }: { deps: PostToolDeps; toolId: string; input: unknown }) {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const registration = buildPostRegistrations(deps, { surfaceExchanges }).find(({ descriptor }) => descriptor.id === toolId);
  assert.ok(registration, `expected '${toolId}' to be wired`);
  const ctx = { principal: { id: PRINCIPAL_ID }, run: { id: "run-direct" }, input, signal: new AbortController().signal };
  try {
    await registration.handler(ctx as never);
  } catch (error) {
    return (error as Error).message;
  }
  return assert.fail(`${toolId} accepted the input`);
}

test("authorized content_post_search forwards normalized options and returns complete hits through the real tool harness", async () => {
  const { deps } = makeRouteDeps();
  const requests: unknown[] = [];
  const hit = {
    id: "match-1", kind: "page" as const, title: "Coffee plans", slug: "coffee-plans",
    status: "published" as const, updatedAt: NOW, snippet: "Espresso pricing", score: 7.25,
  };
  deps.postSearch = { search: async (request) => { requests.push(request); return [hit]; } };
  const result = await call(await buildHarness(deps), "content_post_search", {
    query: "Coffee ESPRESSO", kind: "page", status: "published", limit: 3,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.deepEqual(requests, [{ workspaceId: WORKSPACE_ID, terms: ["coffee", "espresso"], kind: "page", status: "published", limit: 3 }]);
  assert.equal(result.value.result.status, "completed");
  assert.deepEqual(result.value.result.output, { hits: [hit] });
});

let toolUseCounter = 0;

async function call(harness: Harness, toolId: string, input: unknown, incidents = createRouteIncidentReporter()) {
  return delegatedToolExecuteRoute.handle({
    input: { runId: harness.run.id, toolUseId: `tu-${++toolUseCounter}`, toolId, input },
    deps: { ...harness, reportInternalError: incidents.reportInternalError } as never,
  });
}

async function seedPost(postRepo: InMemoryPostRepo, overrides: Record<string, unknown> = {}) {
  await postRepo.save({
    id: "p1",
    workspaceId: WORKSPACE_ID,
    title: "Shared Post",
    slug: "shared-post",
    bodyJson: EMPTY_DOC,
    status: "draft",
    kind: "post",
    updatedAt: NOW,
    version: 1,
    ...overrides,
  } as never);
}

function updateInput(overrides: Record<string, unknown>): Record<string, unknown> {
  return { id: "p1", kind: "post", title: "Untitled", slug: "shared-post", bodyJson: EMPTY_DOC, status: "draft", ...overrides };
}

test("invalid templates reach the model as BAD_REQUEST with valid choices and no writes", async () => {
  const { deps, postRepo } = makeRouteDeps();
  await seedPost(postRepo, { kind: "page", templateChoice: "shared.html" });
  deps.presentationRepo = new InMemoryPresentationSettingsRepo({}, { initialRows: [{ workspaceId: WORKSPACE_ID, activeThemeId: "chosen", updatedAt: NOW }] });
  deps.themes = [{ status: "valid", manifest: { id: "chosen", templates: ["post.html", "page.html", "shared.html"], templateFor: { "post.html": ["post"], "page.html": ["page"] } } } as unknown as DiscoveredTheme];
  const before = await postRepo.findById({ workspaceId: WORKSPACE_ID, id: "p1" });
  const harness = await buildHarness(deps);
  for (const template of ["post.html", "../page.html", "missing.html", 7, {}]) {
    // kind:'post' can address a page, so validation must use the stored kind, not the caller's hint.
    const result = await call(harness, "content_post_update", { id: "p1", kind: "post", expectedVersion: 1, template });
    assert.equal(result.ok, false, JSON.stringify(result));
    if (result.ok) return;
    assert.equal(result.error.code, "BAD_REQUEST");
    if (typeof template === "string") {
      assert.match(result.error.message, /template/);
      assert.match(result.error.message, /Nothing was changed/);
      assert.match(result.error.message, /Valid templates: \["page.html","shared.html"\]/);
    } else {
      // A value outside the published type is refused by the contract, before the handler runs.
      assert.equal(result.error.message, invalidArguments(`Field "/template" has the wrong type. Expected the type declared in the schema and received ${typeof template}.`));
      assert.deepEqual(refusedFields(result.error), ["/template"]);
    }
    assert.deepEqual(await postRepo.findById({ workspaceId: WORKSPACE_ID, id: "p1" }), before);
    assert.deepEqual(await deps.changeSets.listByWorkspace({ workspaceId: WORKSPACE_ID }), []);
  }
});

test("a named template with no active theme reports an empty valid list to the model", async () => {
  const { deps, postRepo } = makeRouteDeps();
  await seedPost(postRepo, { kind: "page" });
  deps.presentationRepo = new InMemoryPresentationSettingsRepo({}, { initialRows: [{ workspaceId: WORKSPACE_ID, activeThemeId: "none", updatedAt: NOW }] });
  deps.themes = [];
  const result = await call(await buildHarness(deps), "content_post_update", { id: "p1", kind: "page", expectedVersion: 1, template: "page.html" });
  assert.equal(result.ok, false, JSON.stringify(result));
  if (result.ok) return;
  assert.equal(result.error.code, "BAD_REQUEST");
  assert.match(result.error.message, /Valid templates: \[\]/);
  assert.equal((await postRepo.findById({ workspaceId: WORKSPACE_ID, id: "p1" }))?.version, 1);
});

test("template permission denial prevents presentation lookup and any saved change", async () => {
  const { deps, postRepo } = makeRouteDeps({ allow: false });
  await seedPost(postRepo);
  deps.presentationRepo = { findByWorkspaceId: async () => { assert.fail("permission must be checked before theme lookup"); } } as never;
  deps.themes = [];
  const result = await call(await buildHarness(deps), "content_post_update", { id: "p1", kind: "post", expectedVersion: 1, template: "page.html" });
  assert.equal(result.ok, false, JSON.stringify(result));
  if (result.ok) return;
  assert.match(result.error.message, /not authorized/);
  assert.equal((await postRepo.findById({ workspaceId: WORKSPACE_ID, id: "p1" }))?.version, 1);
});

/* ------------------------------------------------------------------------------------------------
 * Not-found: the arm that used to be redacted on every read and on delete
 * ---------------------------------------------------------------------------------------------- */

test("content_post_get for an unknown id is BAD_REQUEST with the real not-found reason, not a redacted 500", async () => {
  const { deps } = makeRouteDeps();
  const harness = await buildHarness(deps);

  const result = await call(harness, "content_post_get", { id: "nope", kind: "post" });

  assert.equal(result.ok, false, JSON.stringify(result));
  if (result.ok) return;
  assert.deepEqual(result.error, {
    code: "BAD_REQUEST",
    message: "CONTENT_POST_NOT_FOUND: post 'nope' was not found. Use content_post_list to find the right id, then try again.",
  });
});

test("a missing page is called a page, not a post", async () => {
  const { deps } = makeRouteDeps();
  const harness = await buildHarness(deps);

  const result = await call(harness, "content_post_get", { id: "999999", kind: "page" });

  assert.equal(result.ok, false, JSON.stringify(result));
  if (result.ok) return;
  assert.deepEqual(result.error, {
    code: "BAD_REQUEST",
    message: "CONTENT_POST_NOT_FOUND: page '999999' was not found. Use content_post_list to find the right id, then try again.",
  });
});

test("content_post_delete for an unknown id says not-found rather than 'an internal error occurred'", async () => {
  const { deps } = makeRouteDeps();
  const harness = await buildHarness(deps);

  const result = await call(harness, "content_post_delete", { id: "ghost", kind: "page" });

  assert.equal(result.ok, false, JSON.stringify(result));
  if (result.ok) return;
  assert.deepEqual(result.error, {
    code: "BAD_REQUEST",
    message: "CONTENT_POST_NOT_FOUND: page 'ghost' was not found. Use content_post_list to find the right id, then try again.",
  });
});

/* ------------------------------------------------------------------------------------------------
 * The ORDERING proof — `PostVersionConflictError extends PostConflictError`
 *
 * These two tests only both pass when the subclass rule is listed FIRST. Swap the two entries in
 * `POST_MODEL_FACING_ERRORS` and the version conflict below answers `CONTENT_POST_CONFLICT` with
 * no re-read guidance: still a BAD_REQUEST, still "an error", and materially WORSE for the model
 * than before this sweep, because the one instruction it needs is gone. An "an error came back"
 * assertion would not notice.
 * ---------------------------------------------------------------------------------------------- */

test("a version conflict keeps its re-read guidance and answers CONFLICT — the subclass rule is matched FIRST", async () => {
  const { deps, postRepo } = makeRouteDeps();
  await seedPost(postRepo);
  const harness = await buildHarness(deps);

  const first = await call(harness, "content_post_update", updateInput({ title: "Operator A's document", expectedVersion: 1 }));
  assert.equal(first.ok, true, JSON.stringify(first));

  const stale = await call(harness, "content_post_update", updateInput({ title: "Operator B's document", expectedVersion: 1 }));

  assert.equal(stale.ok, false, JSON.stringify(stale));
  if (stale.ok) return;
  // Jini's delegated-tool route answers a version conflict with the CONFLICT code and the text after the `VERSION_CONFLICT:` prefix.
  assert.equal(stale.error.code, "CONFLICT");
  assert.equal(
    stale.error.message,
    "post 'p1' was modified by another save (expected version 1, current version 2). " +
      "Someone else saved this post after you read it, so your edit was NOT applied and nothing was overwritten. " +
      "Re-read the post with content_post_get, reapply your change on top of the body you get back, and resend with " +
      "that row's `version` as `expectedVersion`. Do not resend this call unchanged."
  );
  assert.equal((stale.error as { details?: { kind?: string } }).details?.kind, "conflict");
  // The failure mode a superclass-first list produces, named explicitly so the diagnosis is in the
  // assertion rather than in someone's head.
  assert.ok(
    !stale.error.message.startsWith("CONTENT_POST_CONFLICT"),
    "the generic conflict arm swallowed the version conflict — PostVersionConflictError must be listed before PostConflictError"
  );
});

test("a plain slug conflict still answers on the GENERIC conflict arm, so the subclass rule is not shadowing it", async () => {
  const { deps, postRepo } = makeRouteDeps();
  await seedPost(postRepo, { slug: "taken" });
  const harness = await buildHarness(deps);

  const result = await call(harness, "content_post_create", { kind: "post", title: "Another", slug: "taken" });

  assert.equal(result.ok, false, JSON.stringify(result));
  if (result.ok) return;
  assert.deepEqual(result.error, {
    code: "BAD_REQUEST",
    message: "CONTENT_POST_CONFLICT: slug 'taken' already exists",
  });
});

/* ------------------------------------------------------------------------------------------------
 * Authorization — the arm `requireToolPermission`/`executeCommand` share with 47 other files
 * ---------------------------------------------------------------------------------------------- */

test("a denied principal gets the real authorization reason, naming the permission", async () => {
  const { deps } = makeRouteDeps({ allow: false });
  const harness = await buildHarness(deps);

  const result = await call(harness, "content_post_list", { kind: "post" });

  assert.equal(result.ok, false, JSON.stringify(result));
  if (result.ok) return;
  assert.deepEqual(result.error, {
    code: "BAD_REQUEST",
    message: `CONTENT_POST_FORBIDDEN: principal '${PRINCIPAL_ID}' is not authorized for 'content.read' (insufficient_permission)`,
  });
});

test("EVERY wired Posts/Pages tool surfaces the denial, not just the first one — the sibling-arm check", async () => {
  const inputs: Record<string, Record<string, unknown>> = {
    content_post_search: { query: "anything" },
    content_post_list: { kind: "post" },
    content_post_get: { id: "p1", kind: "post" },
    content_post_create: { kind: "post", title: "Nope" },
    content_post_update: updateInput({ expectedVersion: 1 }),
    content_post_delete: { id: "p1", kind: "post" },
  };

  // Driven off the CATALOG, not a hand-written list: a seventh tool added without a wrap fails here
  // rather than shipping a silently redacted denial.
  const toolIds = postAgentToolCatalog.map((entry) => entry.name);
  assert.deepEqual([...toolIds].sort(), Object.keys(inputs).sort(), "every catalog tool needs a denial input above");

  for (const toolId of toolIds) {
    const { deps, postRepo } = makeRouteDeps({ allow: false });
    await seedPost(postRepo);
    const harness = await buildHarness(deps);

    const result = await call(harness, toolId, inputs[toolId]);

    assert.equal(result.ok, false, `${toolId}: expected a refusal`);
    if (result.ok) continue;
    assert.equal(result.error.code, "BAD_REQUEST", `${toolId}: still redacted — ${JSON.stringify(result.error)}`);
    assert.match(result.error.message, /^CONTENT_POST_FORBIDDEN: principal /, `${toolId}: ${result.error.message}`);
  }
});

/* ------------------------------------------------------------------------------------------------
 * Non-interference with the schema decoration that already shipped
 * ---------------------------------------------------------------------------------------------- */

test("a shape rejection keeps its schema decoration and gains no second code prefix", async () => {
  const { deps, postRepo } = makeRouteDeps();
  await seedPost(postRepo);
  const harness = await buildHarness(deps);

  // Numeric strings normalize at the execution gate (13138e356); this is still malformed.
  const input = updateInput({ expectedVersion: "not-a-version" });
  const result = await call(harness, "content_post_update", input);

  assert.equal(result.ok, false, JSON.stringify(result));
  if (result.ok) return;
  assert.deepEqual([result.error.code, result.error.message], ["BAD_REQUEST", EXPECTED_VERSION_NOT_AN_INTEGER]);
  assert.deepEqual(refusedFields(result.error), ["/expectedVersion"]);

  // The contract stops this value first; the handler's own wrapping is exercised directly.
  const message = await handlerRejection({ deps, toolId: "content_post_update", input });
  assert.ok(
    message.startsWith("'expectedVersion' must be a non-negative integer when present"),
    `the map wrap must pass an existing ToolInputError through untouched: ${message}`
  );
  assert.ok(
    !message.startsWith("CONTENT_POST_VALIDATION_FAILED"),
    "listing PostValidationError must not re-prefix a message withSchemaOnRejection already shaped"
  );
  const schemaText = message.split("Schema for 'content_post_update': ")[1];
  assert.ok(schemaText, "the model must receive the input schema with the rejection");
  const schema = JSON.parse(schemaText);
  assert.deepEqual(schema.required, ["id", "expectedVersion"]);
  assert.equal(schema.properties.expectedVersion.type, "integer");
  assert.equal(schema.properties.expectedVersion.minimum, 0);
});

test("an UNLISTED failure stays redacted — the allowlist is not a blanket unwrap", async () => {
  const { deps } = makeRouteDeps();
  // A repo that fails the way a real outage fails: an internal error with an internal message. It
  // must NOT reach the model, or "say the real reason" would have become "leak the internals".
  (deps as { postRepo: unknown }).postRepo = {
    findById: async () => {
      throw new Error("SQLITE_IOERR: disk I/O error at /var/tovu/sites/tovu-com/content.db");
    },
  };
  const harness = await buildHarness(deps as PostToolDeps);
  const incidents = createRouteIncidentReporter();

  const result = await call(harness, "content_post_get", { id: "p1", kind: "post" }, incidents);

  assert.equal(result.ok, false, JSON.stringify(result));
  if (result.ok) return;
  assert.equal(result.error.code, "INTERNAL_ERROR");
  // The route's one incident: one host record, whose ERR- id is the request id and closes the fixed server-fault guidance.
  assert.equal(incidents.entries.length, 1, "exactly one host record");
  const incidentId = incidents.entries[0]!.meta?.["errorId"];
  assert.match(String(incidentId), /^ERR-[0-9A-F]{4}(-[0-9A-F]{4}){3}$/);
  assert.equal(result.error.requestId, incidentId);
  // Jini daemon delegated-tools.ts (44ae8070): an unlisted fault now answers with this fixed server-fault guidance.
  assert.equal(result.error.message, `The tool could not run because of a server fault. Do not retry the same call; tell the user to copy the request ID and report this problem. (error ${String(incidentId)})`);
  assert.ok(!JSON.stringify(result).includes("content.db"), "an unlisted error must not disclose an internal path");
});

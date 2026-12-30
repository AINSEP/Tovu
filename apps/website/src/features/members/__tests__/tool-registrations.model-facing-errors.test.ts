/**
 * @file RED regression suite for the Members half of the 2026-09-16 "always say the real reason"
 * sweep, modelled on `features/widgets/__tests__/integration/tool-registrations.delegated-error-
 * status.test.ts`: it drives the REAL delegated-tool-call transport (`delegatedToolExecuteRoute`
 * over a real `ToolRegistry`/`ToolExecutor`/`RunLifecycle`) so what is asserted is literally the
 * payload a spawned agent CLI receives, not a service-level approximation of it.
 *
 * RED before the fix, for every case below: `{ ok: false, error: { code: "INTERNAL_ERROR", message:
 * "an internal error occurred" } }`. Members had NO error reclassification of any kind — all four
 * wired tools sent every typed domain error (`MemberNotFoundError`, `MemberValidationError`, the
 * kit's `ForbiddenError`) into the SEC-005 redactor.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { createToolRegistry } from "@jini-ai/core";
import { createInMemoryEventLog, createRunLifecycle, createToolExecutor } from "@jini-ai/daemon";
import { delegatedToolExecuteRoute } from "@jini-ai/daemon/http";

import {
  InMemoryMagicLinkTokenRepo,
  InMemoryMemberRepo,
  InMemoryMemberSessionRepo,
  InMemoryMemberSubscriptionRepo,
  InMemoryMemberTierRepo,
} from "@jini-ai/user-management/members/repo.memory";
import { buildMembersRegistrations, type MembersToolRuntimeDeps as MembersToolDeps } from "@jini-ai/user-management/members/tool-registrations";
import { membersAgentToolCatalog } from "@jini-ai/user-management/members/agent-tools";
import { contentReadVocabulary } from "#src/contracts/core/tool-metadata/content-read";
import { approvedToolExchange } from "#src/assistant/__tests__/fixtures/approved-tool-exchange";
import { applyToolApprovalPolicy } from "#src/assistant/tool-approval-policy";
import { membersMailTransport } from "../mail-transport.js";
import { InMemoryPrincipalRepo } from "@jini-ai/user-management/server";
import { MemberConflictError, MemberAuthError } from "@jini-ai/user-management/members/types";
import { createRouteIncidentReporter } from "../../../server/__tests__/helpers/route-incident-reporter.js";

const WORKSPACE_ID = "ws-members-errors";
const PRINCIPAL_ID = "principal-1";
const NOW = "2026-09-16T00:00:00.000Z";

function makeRouteDeps(options: { allow?: boolean; allowEveryRequest?: boolean } = {}): MembersToolDeps & { principalRepo: InMemoryPrincipalRepo } {
  const allow = options.allow ?? true;
  let counter = 0;
  return {
    workspaceId: WORKSPACE_ID,
    clock: { nowMs: () => Date.parse(NOW) },
    idGen: { newId: () => `id-${++counter}` },
    memberRepo: new InMemoryMemberRepo(),
    memberTierRepo: new InMemoryMemberTierRepo(),
    memberSubscriptionRepo: new InMemoryMemberSubscriptionRepo(),
    memberSessionRepo: new InMemoryMemberSessionRepo(),
    magicLinkRepo: new InMemoryMagicLinkTokenRepo(),
    principalRepo: new InMemoryPrincipalRepo({}),
    mailer: {
      capabilities: () => ({ driver: "smtp", maxBatchSize: 1, supportsIdempotencyKey: false, supportsWebhookFeedback: false, supportsAttachments: true }),
      send: async () => ({ ok: true, providerMessageId: "message", acceptedAt: NOW }),
      sendBatch: async () => [],
    },
    // A delivering driver needs the site's configured sender (`platform/mail/sender-identity.ts`).
    originRegistry: { canonicalOrigin: async () => ({ scheme: "https", host: "localhost", port: 3000, verifiedAt: NOW, source: "dev-capability" }), isAllowedRedirectTarget: async () => false, isAllowedEgressTarget: async () => false },
    mailSenderIdentity: { resolve: async () => ({ email: "hello@example.com", name: "Example Site" }) },
    magicLinkPerEmailLimiter: {
      check: async ({ key: _key }) => (options.allowEveryRequest === false ? { allowed: false, retryAfterSeconds: 42 } : { allowed: true }),
    },
    authorize: async () => (allow ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" }),
  };
}

async function buildHarness(routeDeps: MembersToolDeps) {
  const registry = createToolRegistry({});
  const { approvalToolHandler, surfaces, confirm } = approvedToolExchange({ principalId: PRINCIPAL_ID, toolId: "members_request_magic_link" });
  for (const built of buildMembersRegistrations({ ...routeDeps, approvalToolHandler, catalog: membersAgentToolCatalog, hostReads: contentReadVocabulary, mailTransport: membersMailTransport }, surfaces)) {
    // Retain the real bridge emission before the fixture answers the parked exchange.
    // The host wrapper, as the product composes it: it drops the engine's unanswerable executor gate.
    const registration = applyToolApprovalPolicy({ registration: built, surfaces });
    registry.register({ ...registration, handler: (ctx, options) => registration.handler(ctx, {
      ...options, emitSurface: async surface => { await options?.emitSurface?.(surface); await confirm(surface); },
    }) });
  }
  const toolExecutor = createToolExecutor({ registry });
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef: "ctx-1" });
  return { run, lifecycle, toolExecutor, resolvePrincipal: () => ({ id: PRINCIPAL_ID }) };
}

type Harness = Awaited<ReturnType<typeof buildHarness>>;

async function call(harness: Harness, toolId: string, input: unknown, incidents = createRouteIncidentReporter()) {
  return delegatedToolExecuteRoute.handle({ input: { runId: harness.run.id, toolUseId: `tu-${toolId}`, toolId, input }, deps: { ...harness, reportInternalError: incidents.reportInternalError } });
}

test("members_get_by_id for an unknown member is BAD_REQUEST with the real not-found reason, not a redacted 500", async () => {
  const harness = await buildHarness(makeRouteDeps());

  const result = await call(harness, "members_get_by_id", { memberId: "nope" });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.deepEqual(result.error, {
    code: "BAD_REQUEST",
    message: "MEMBERS_NOT_FOUND: member 'nope' was not found",
  });
});

test("members_disable for an unknown member is BAD_REQUEST with the real not-found reason", async () => {
  const harness = await buildHarness(makeRouteDeps());

  const result = await call(harness, "members_disable", { memberId: "ghost" });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.deepEqual(result.error, {
    code: "BAD_REQUEST",
    message: "MEMBERS_NOT_FOUND: member 'ghost' was not found",
  });
});

test("a denied principal gets the real authorization reason, naming the permission — not 'an internal error occurred'", async () => {
  const harness = await buildHarness(makeRouteDeps({ allow: false }));

  const result = await call(harness, "members_list", {});

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.deepEqual(result.error, {
    code: "BAD_REQUEST",
    message: `MEMBERS_FORBIDDEN: principal '${PRINCIPAL_ID}' is not authorized for 'member.manage' (insufficient_permission)`,
  });
});

test("every Members tool surfaces the denial, not just the first one — the sibling-arm check", async () => {
  for (const [toolId, input] of [
    ["members_list", {}],
    ["members_get_by_id", { memberId: "m-1" }],
    ["members_disable", { memberId: "m-1" }],
    ["members_request_magic_link", { email: "someone@example.com" }],
  ] as const) {
    const harness = await buildHarness(makeRouteDeps({ allow: false }));

    const result = await call(harness, toolId, input);

    assert.equal(result.ok, false, `${toolId}: expected a refusal`);
    if (result.ok) continue;
    assert.equal(result.error.code, "BAD_REQUEST", `${toolId}: still redacted — ${JSON.stringify(result.error)}`);
    assert.match(result.error.message, /^MEMBERS_FORBIDDEN: /, `${toolId}: ${result.error.message}`);
  }
});

test("members_request_magic_link with a malformed email says which value was rejected", async () => {
  const harness = await buildHarness(makeRouteDeps());

  const result = await call(harness, "members_request_magic_link", { email: "not-an-email" });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.deepEqual(result.error, {
    code: "BAD_REQUEST",
    message: "MEMBERS_VALIDATION_FAILED: 'not-an-email' is not a valid email address",
  });
});

test("members_request_magic_link over the per-email rate limit says so, with the retry delay", async () => {
  const harness = await buildHarness(makeRouteDeps({ allowEveryRequest: false }));

  const result = await call(harness, "members_request_magic_link", { email: "someone@example.com" });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.deepEqual(result.error, {
    code: "BAD_REQUEST",
    message: "MEMBERS_RATE_LIMITED: too many sign-in requests for 'someone@example.com' — retry after 42s",
  });
});


const MEMBER_VIEW = {
  id: "m-1", email: "alice@example.com", name: "Alice", status: "active" as const,
  emailVerifiedAt: "2026-09-15T00:00:00.000Z", createdAt: "2026-09-14T00:00:00.000Z", updatedAt: "2026-09-15T00:00:00.000Z", version: 3,
};

async function seedMember(deps: MembersToolDeps) {
  await deps.memberRepo.save({ ...MEMBER_VIEW, workspaceId: WORKSPACE_ID, note: "operator-only", fields: { private: "hidden" } });
}

function output(result: Awaited<ReturnType<typeof call>>) {
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) throw new Error("expected success");
  return result.value.result.output;
}

test("all Members tools require member.manage and accept a principal with exactly that permission", async () => {
  for (const [toolId, input] of [
    ["members_list", {}], ["members_get_by_id", { memberId: "m-1" }],
    ["members_disable", { memberId: "m-1" }], ["members_request_magic_link", { email: "alice@example.com" }],
  ] as const) {
    for (const heldPermission of ["member.manage", "admin.menus.update"]) {
      const deps = makeRouteDeps();
      deps.authorize = async ({ permission }) => ({ allowed: permission === heldPermission, reason: permission === heldPermission ? "matched" : "insufficient_permission" });
      await seedMember(deps);
      const result = await call(await buildHarness(deps), toolId, input);
      if (heldPermission === "member.manage") {
        output(result);
      } else {
        assert.equal(result.ok, false, toolId);
        if (result.ok) throw new Error("expected refusal");
        assert.deepEqual(result.error, { code: "BAD_REQUEST", message: `MEMBERS_FORBIDDEN: principal '${PRINCIPAL_ID}' is not authorized for 'member.manage' (insufficient_permission)` });
      }
    }
  }
});

const APPROVED_DELIVERY = {
  delivered: true, mailDeliveryAvailable: true,
  approvalCard: {
    decision: "confirmed", buttons: ["Send sign-in link", "Cancel"], pressed: "Send sign-in link",
    note: "This approval card is closed. Do not ask the person to press a button on it.",
  },
};

test("list, get, disable and magic-link success preserve the model-facing payloads", async () => {
  const deps = makeRouteDeps();
  await seedMember(deps);
  const harness = await buildHarness(deps);
  assert.deepEqual(output(await call(harness, "members_list", {})), { members: [MEMBER_VIEW], nextCursor: null });
  assert.deepEqual(output(await call(harness, "members_get_by_id", { memberId: "m-1" })), { member: MEMBER_VIEW });
  const disabled = { ...MEMBER_VIEW, status: "disabled", updatedAt: NOW, version: 4 };
  assert.deepEqual(output(await call(harness, "members_disable", { memberId: "m-1" })), { member: disabled });
  assert.equal((await deps.memberRepo.findById({ workspaceId: WORKSPACE_ID, id: "m-1" }))?.status, "disabled");
  assert.deepEqual(output(await call(harness, "members_request_magic_link", { email: "other@example.com" })), APPROVED_DELIVERY);
  assert.equal(await deps.memberRepo.findByEmail({ workspaceId: WORKSPACE_ID, email: "other@example.com" }), null, "no member before the link is used");
});

test("magic-link limiter shares normalized email budget and authorization denial spends none", async () => {
  const deps = makeRouteDeps();
  const keys: string[] = [];
  const counts = new Map<string, number>();
  deps.magicLinkPerEmailLimiter = { async check({ key }) {
    keys.push(key);
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return count > 1 ? { allowed: false, retryAfterSeconds: 42 } : { allowed: true };
  } };
  let allowed = false;
  deps.authorize = async () => ({ allowed, reason: allowed ? "matched" : "insufficient_permission" });
  const harness = await buildHarness(deps);
  assert.equal((await call(harness, "members_request_magic_link", { email: "  ALICE@example.com  " })).ok, false);
  assert.deepEqual(keys, []);
  allowed = true;
  assert.deepEqual(output(await call(harness, "members_request_magic_link", { email: "  ALICE@example.com  " })), APPROVED_DELIVERY);
  const limited = await call(harness, "members_request_magic_link", { email: "alice@example.com" });
  assert.equal(limited.ok, false);
  if (limited.ok) throw new Error("expected rate limit");
  assert.deepEqual(limited.error, { code: "BAD_REQUEST", message: "MEMBERS_RATE_LIMITED: too many sign-in requests for 'alice@example.com' — retry after 42s" });
  assert.deepEqual(keys, ["alice@example.com", "alice@example.com"]);
  assert.deepEqual(output(await call(harness, "members_request_magic_link", { email: "bob@example.com" })), APPROVED_DELIVERY);
});

test("a repository conflict is model-facing while an unexpected auth error remains redacted", async () => {
  for (const [error, expected] of [
    [new MemberConflictError("member update conflicted"), { code: "BAD_REQUEST", message: "MEMBERS_CONFLICT: member update conflicted" }],
    [new MemberAuthError("sign-in link was already used"), { code: "INTERNAL_ERROR", message: "The tool could not run because of a server fault. Do not retry the same call; tell the user to copy the request ID and report this problem." }], // Jini daemon delegated-tools.ts (44ae8070): fixed server-fault guidance; the reporter appends ` (error ERR-…)`
  ] as const) {
    const deps = makeRouteDeps();
    deps.memberRepo.findById = async () => { throw error; };
    const incidents = createRouteIncidentReporter();
    const result = await call(await buildHarness(deps), "members_get_by_id", { memberId: "m-1" }, incidents);
    assert.equal(result.ok, false);
    if (result.ok) throw new Error("expected failure");
    // A model-facing error records no incident; the redacted fault is one record whose ERR- id closes the fixed guidance.
    const incidentIds = incidents.entries.map((entry) => entry.meta?.["errorId"]);
    if (expected.code === "INTERNAL_ERROR") {
      assert.equal(incidentIds.length, 1, "exactly one host record");
      assert.match(String(incidentIds[0]), /^ERR-[0-9A-F]{4}(-[0-9A-F]{4}){3}$/);
      assert.deepEqual({ code: result.error.code, message: result.error.message }, { code: expected.code, message: `${expected.message} (error ${String(incidentIds[0])})` });
      assert.equal(result.error.requestId, incidentIds[0]);
    } else {
      assert.deepEqual(incidentIds, []);
      assert.deepEqual({ code: result.error.code, message: result.error.message }, expected);
    }
  }
});

// REGRESSION (fix-plan C6b): `limit` went to the repo unchecked (-5 read as an empty page) and an
// `afterId` naming no member silently restarted from the first page.
test("members_list refuses a bad limit and an unknown afterId with the real reason; a valid afterId pages", async () => {
  const deps = makeRouteDeps();
  await seedMember(deps);
  const harness = await buildHarness(deps);

  // -5 and 0 are repaired to the nearest bound by the declared clamp (below); only a non-integer is refused.
  // -0.5 is also under the declared minimum of 1, so its refusal names that second fault too.
  const wrongType = 'Field "/limit" has the wrong type. Expected integer and received number.';
  for (const [limit, faults] of [[1.5, wrongType], [2.5, wrongType], [-0.5, `${wrongType} Field "/limit" does not meet the input requirements: it must be at least 1.`]] as const) {
    const result = await call(harness, "members_list", { limit });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.error.code, "BAD_REQUEST");
    assert.equal(result.error.message, `Invalid command arguments. ${faults} Resend the corrected input shown in the command contract.`);
    const { command: _command, ...perField } = (result.error as unknown as { details: { command: unknown } }).details;
    assert.match(JSON.stringify(perField), /"path":"\/limit"/, "the refusal names the bad field");
  }
  const unknown = await call(harness, "members_list", { afterId: "ghost" });
  assert.equal(unknown.ok, false);
  if (unknown.ok) return;
  assert.equal(unknown.error.code, "BAD_REQUEST");
  assert.equal(unknown.error.message, "unknown afterId 'ghost'");

  assert.deepEqual(output(await call(harness, "members_list", { afterId: "m-1" })), { members: [], nextCursor: null });
  // Declared clamp: an out-of-range page size runs at the nearest bound and says so, instead of being refused
  // (the original fault was `-5 reads as an empty page`; it now reads as a page of one).
  // The note sits beside the output, so it can never be read as a field of the page itself.
  for (const [limit, note] of [[500, "limit was lowered to its maximum, 100"], [-5, "limit was raised to its minimum, 1"], [0, "limit was raised to its minimum, 1"]] as const) {
    const result = await call(harness, "members_list", { limit });
    assert.deepEqual(output(result), { members: [MEMBER_VIEW], nextCursor: null });
    assert.deepEqual(result.ok && (result.value.result as { normalizationNotes?: unknown }).normalizationNotes, [note]);
  }
});

// REGRESSION (refactor pattern list-cursor): a full page came back as a bare array, so the model read
// the first 100 members as "all members" and could not reach the rest.
test("members_list says when the list is incomplete and its nextCursor reaches the rest", async () => {
  const deps = makeRouteDeps();
  await seedMember(deps);
  await deps.memberRepo.save({ ...MEMBER_VIEW, id: "m-2", email: "bob@example.com", workspaceId: WORKSPACE_ID, note: "", fields: {} });
  const harness = await buildHarness(deps);

  const first = output(await call(harness, "members_list", { limit: 1 })) as { members: { id: string }[]; nextCursor: string | null; more?: string };
  assert.deepEqual(first.members.map((member) => member.id), ["m-1"]);
  assert.equal(typeof first.nextCursor, "string");
  assert.match(first.more ?? "", /NOT the full list.*members_list.*nextCursor/);
  const second = output(await call(harness, "members_list", { limit: 1, cursor: first.nextCursor })) as { members: { id: string }[]; nextCursor: string | null; more?: string };
  assert.deepEqual(second.members.map((member) => member.id), ["m-2"]);
  assert.equal(second.nextCursor, null);
  assert.equal(second.more, undefined);
});


test("members_create creates only a pending member and member principal, with no authentication or mail", async () => {
  const deps = makeRouteDeps();
  let mailCalls = 0;
  let tokenCalls = 0;
  deps.mailer.send = async () => { mailCalls++; throw new Error("creation must not send mail"); };
  deps.magicLinkRepo.save = async () => { tokenCalls++; throw new Error("creation must not mint a token"); };
  const harness = await buildHarness(deps);
  assert.deepEqual(output(await call(harness, "members_create", { email: " NEW@Example.com ", name: " New " })), {
    member: { id: "id-1", email: "new@example.com", name: "New", status: "pending", version: 1, createdAt: NOW, updatedAt: NOW },
  });
  const principal = await deps.principalRepo.findById({ workspaceId: WORKSPACE_ID, id: "id-1" });
  assert.equal(principal?.kind, "member");
  assert.equal(mailCalls, 0);
  assert.equal(tokenCalls, 0);
  assert.deepEqual((await deps.memberRepo.findById({ workspaceId: WORKSPACE_ID, id: "id-1" }))?.emailVerifiedAt, undefined);
  const duplicate = await call(harness, "members_create", { email: "new@example.com" });
  assert.equal(duplicate.ok, false);
  if (!duplicate.ok) assert.deepEqual(duplicate.error, { code: "BAD_REQUEST", message: "MEMBERS_CONFLICT: member with email 'new@example.com' already exists" });
});

test("members_create explains when the reserved email belongs to a member in Trash", async () => {
  const deps = makeRouteDeps();
  await seedMember(deps);
  const existing = await deps.memberRepo.findById({ workspaceId: WORKSPACE_ID, id: "m-1" });
  assert.ok(existing);
  await deps.memberRepo.save({ ...existing, status: "trash", version: existing.version + 1 });
  const result = await call(await buildHarness(deps), "members_create", { email: existing.email });
  assert.equal(result.ok, false);
  if (!result.ok) assert.deepEqual(result.error, {
    code: "BAD_REQUEST",
    message: `MEMBERS_CONFLICT: member with email '${existing.email}' is in Trash; restore it from the admin Trash screen`,
  });
  assert.deepEqual(await deps.memberRepo.findByEmail({ workspaceId: WORKSPACE_ID, email: existing.email }), {
    ...existing, status: "trash", version: existing.version + 1,
  });
});

test("members_update_profile persists the public name and preserves private fields and verification", async () => {
  const deps = makeRouteDeps();
  await seedMember(deps);
  const harness = await buildHarness(deps);
  assert.deepEqual(output(await call(harness, "members_update_profile", { memberId: "m-1", name: " Renamed " })), {
    member: { ...MEMBER_VIEW, name: "Renamed", updatedAt: NOW, version: 4 },
  });
  const stored = await deps.memberRepo.findById({ workspaceId: WORKSPACE_ID, id: "m-1" });
  assert.equal(stored?.note, "operator-only");
  assert.deepEqual(stored?.fields, { private: "hidden" });
  const missing = await call(harness, "members_update_profile", { memberId: "missing", name: "Ada" });
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.deepEqual(missing.error, { code: "BAD_REQUEST", message: "MEMBERS_NOT_FOUND: member 'missing' was not found" });
});

test("member create and update reject invalid input and denied permission without writes", async () => {
  for (const [toolId, input, message] of [
    ["members_create", { email: "bad" }, "MEMBERS_VALIDATION_FAILED: 'bad' is not a valid email address"],
    ["members_create", { email: "new@example.com", name: "   " }, "MEMBERS_VALIDATION_FAILED: name must not be blank when provided"],
    ["members_update_profile", { memberId: "m-1", name: "   " }, "MEMBERS_VALIDATION_FAILED: name must not be blank when provided"],
  ] as const) {
    const deps = makeRouteDeps();
    await seedMember(deps);
    const result = await call(await buildHarness(deps), toolId, input);
    assert.equal(result.ok, false);
    if (!result.ok) assert.deepEqual(result.error, { code: "BAD_REQUEST", message });
    assert.deepEqual((await deps.memberRepo.list({ workspaceId: WORKSPACE_ID })).items.map(member => member.id), ["m-1"]);
    assert.equal((await deps.memberRepo.findById({ workspaceId: WORKSPACE_ID, id: "m-1" }))?.version, 3);
    deps.authorize = async () => ({ allowed: false, reason: "insufficient_permission" });
    const denied = await call(await buildHarness(deps), toolId, input);
    assert.equal(denied.ok, false);
    if (!denied.ok) assert.equal(denied.error.message, "MEMBERS_FORBIDDEN: principal 'principal-1' is not authorized for 'member.manage' (insufficient_permission)");
  }
});

// REGRESSION (Stop before write): Stop pressed while the permission check is in flight used to let
// the rename go through while the executor reported the call as cancelled.
test("members_update_profile leaves the member unchanged when Stop lands during the permission check", async () => {
  const controller = new AbortController();
  const deps: MembersToolDeps = {
    ...makeRouteDeps(),
    authorize: async () => { controller.abort(); return { allowed: true, reason: "matched" }; },
  };
  await seedMember(deps);
  const { run, toolExecutor } = await buildHarness(deps);
  const result = await toolExecutor.execute(
    { principal: { id: PRINCIPAL_ID }, run, toolId: "members_update_profile", input: { memberId: "m-1", name: "Renamed after Stop" } },
    { signal: controller.signal },
  );
  assert.equal(result.status, "cancelled");
  const stored = await deps.memberRepo.findById({ workspaceId: WORKSPACE_ID, id: "m-1" });
  assert.equal(stored?.name, MEMBER_VIEW.name, "a stopped call must not have renamed the member");
});

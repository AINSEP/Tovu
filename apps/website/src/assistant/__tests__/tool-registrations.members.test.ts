import { executeRegisteredTool } from "./fixtures/execute-registered-tool.js";
import { createContributionRegistry } from "@jini-ai/core";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "#src/assistant/index";
/**
 * @file Covers the 4 Members tools: catalog completeness, published contracts, risk cross-check,
 * the ADR-021 authorization half (explicit-handler style — Members' `write-service.ts` has no
 * `authorize` in its deps at all, so `tool-registrations.ts` calls `authorize()` itself, mirroring
 * every `routes/admin/members/*.ts` registrar), and a multi-tool workflow test proving the tools
 * compose correctly in sequence.
 *
 * Uses the REAL `InMemoryMemberRepo`/`InMemoryMemberSessionRepo`/`InMemoryMagicLinkTokenRepo` and the
 * real `requestSignInLink`/`disableMember` write-service functions, so "nothing was written" /
 * "sessions were revoked" is asserted against real repo state, not a spy.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createRandomUuidGenerator, createSystemClock } from "@jini-ai/platform/system";

import { ToolInputError, type ToolExecutionContext, type ToolRegistration } from "@jini-ai/core";

import { type AgentToolDefinition } from "@jini-ai/core";
import { decodeListCursor } from "@jini-ai/core/list-page";
import { membersAgentToolCatalog } from "@jini-ai/user-management/members/agent-tools";
import { InMemoryMagicLinkTokenRepo, InMemoryMemberRepo, InMemoryMemberSessionRepo } from "@jini-ai/user-management/members/repo.memory";
import { type MemberRecord } from "@jini-ai/user-management/members/types";
import { InMemoryPrincipalRepo } from "@jini-ai/user-management/server";
import { createRateLimiter } from "#src/contracts/core/rate-limit/rate-limit";
import { buildAssistantToolRegistrations } from "../tool-registrations.js";
import { assertRiskMetadataIsWirable } from "./fixtures/risk-metadata.js";
import { type RegistryDepsWithoutLimiter, toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";

import { createMembersToolContributor } from "@jini-ai/user-management/members/tool-registrations";
import { contentReadVocabulary } from "#src/contracts/core/tool-metadata/content-read";
import { membersMailTransport } from "#src/features/members/mail-transport";
import { publishedCatalogDescriptor } from "./fixtures/published-catalog-descriptor.js";

const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor }) => contribution.domain }),
};


// Explicit contributor installation: see ../tool-contribution-registry.ts.
contributions.contributors.clear({});
contributions.contributors.register({ contribution: createMembersToolContributor({ catalog: membersAgentToolCatalog, hostReads: contentReadVocabulary, mailTransport: membersMailTransport }, {}) });

const WORKSPACE_ID = "ws-members-tools";
const PRINCIPAL_ID = "principal-under-test";
const NOW = "2026-07-29T00:00:00.000Z";

function counterIdGen() {
  let n = 0;
  return { newId: () => `id-${++n}` };
}

function seedMember(overrides: Partial<MemberRecord> = {}): MemberRecord {
  return {
    id: overrides.id ?? "member-1",
    workspaceId: WORKSPACE_ID,
    email: "member@example.test",
    status: "active",
    createdAt: NOW,
    updatedAt: NOW,
    version: 1,
    ...overrides,
  };
}

function fakeRouteDeps(options: { allow?: boolean; seed?: MemberRecord[] } = {}) {
  const allow = options.allow ?? true;
  const memberRepo = new InMemoryMemberRepo({}, { initialRows: options.seed ?? [] });
  const memberSessionRepo = new InMemoryMemberSessionRepo();
  const magicLinkRepo = new InMemoryMagicLinkTokenRepo();
  const principalRepo = new InMemoryPrincipalRepo({});
  const clock = { nowMs() { return Date.parse(this.nowIso()); }, nowIso: () => NOW };
  const idGen = counterIdGen();
  const sentMail: unknown[] = [];

  const authorizeCalls: Array<Record<string, unknown>> = [];
  const authorize = async (params: Record<string, unknown>) => {
    authorizeCalls.push(params);
    return allow ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" };
  };

  const mailer = {
    capabilities: () => ({ driver: "smtp", maxBatchSize: 1, supportsIdempotencyKey: false, supportsWebhookFeedback: false, supportsAttachments: true }),
    send: async (message: unknown) => {
      sentMail.push(message);
      return { ok: true, providerMessageId: "message-1", acceptedAt: NOW };
    },
    sendBatch: async () => [],
  };

  const magicLinkPerEmailLimiter = createRateLimiter({ profile: { windowSeconds: 3600, max: 3, burst: 0 }, clock });

  const deps = {
    workspaceId: WORKSPACE_ID,
    clock,
    idGen,
    authorize,
    memberRepo,
    memberTierRepo: { findById: async () => null, findBySlug: async () => null, list: async () => [], save: async () => {} },
    memberSubscriptionRepo: { findById: async () => null, listByMember: async () => [], listActiveByMember: async () => [], save: async () => {} },
    memberSessionRepo,
    magicLinkRepo,
    principalRepo,
    mailer,
    // The fake is an SMTP driver, so a send needs the site's configured sender.
    mailSenderIdentity: { resolve: async () => ({ email: "hello@example.test", name: "Example Site" }) },
    // Sign-in links are absolute: the write service refuses without a trusted site origin.
    originRegistry: { canonicalOrigin: async () => ({ scheme: "https", host: "localhost", port: 3000, verifiedAt: NOW, source: "dev-capability" }), isAllowedRedirectTarget: async () => false, isAllowedEgressTarget: async () => false },
    magicLinkPerEmailLimiter,
  };

  return { deps: deps as unknown as RegistryDepsWithoutLimiter, memberRepo, memberSessionRepo, magicLinkRepo, principalRepo, authorizeCalls, sentMail };
}

function executionContext(input: Record<string, unknown>): ToolExecutionContext {
  return { executionId: "exec-1", principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, input, signal: new AbortController().signal };
}

function catalogEntry(toolId: string): AgentToolDefinition {
  const entry = membersAgentToolCatalog.find((tool) => tool.name === toolId);
  assert.ok(entry, `catalog has no entry for '${toolId}'`);
  return entry;
}

function membersRegistrations(deps: RegistryDepsWithoutLimiter, surfaces?: NonNullable<Parameters<typeof buildAssistantToolRegistrations>[1]>["surfaces"]): Map<string, ToolRegistration> {
  return new Map(
    buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps }), { surfaces, options: { contributions } })
      .filter((r) => r.descriptor.id.startsWith("members_") || r.descriptor.id === "content_read.member")
      .map((r) => [r.descriptor.id, r]),
  );
}

function wired(toolId: string, deps: RegistryDepsWithoutLimiter): ToolRegistration {
  const found = membersRegistrations(deps).get(toolId);
  assert.ok(found, `expected '${toolId}' to be wired`);
  return found;
}

function magicLinkStore() {
  return createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
}

function answerMagicLink(store: ReturnType<typeof magicLinkStore>, surface: unknown, decision: "confirm" | "decline") {
  const card = surface as { payload: { resource: { resource: { text: string } } } };
  const exchangeId = card.payload.resource.resource.text.match(/__exchangeId"\s*:\s*"([^"]+)"/)?.[1];
  assert.ok(exchangeId, "the rendered approval contains its exchange id");
  store.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { decision } }, { toolId: "members_request_magic_link" });
}

function approvedMagicLink(deps: RegistryDepsWithoutLimiter, input: Record<string, unknown>) {
  const store = magicLinkStore();
  const tool = membersRegistrations(deps, { surfaceExchanges: store }).get("members_request_magic_link");
  assert.ok(tool, "the host registered the member sign-in tool");
  return tool.handler(executionContext(input), { emitSurface: async surface => { answerMagicLink(store, surface, "confirm"); } });
}

function signInUrl(message: unknown): URL {
  const mail = message as { text?: string };
  const link = mail.text?.match(/(?:https?:\/\/[^\s]+)?\/signin#magic=[^\s]+/);
  assert.ok(link, "mail must contain a sign-in URL");
  return new URL(link[0], "https://members.example.test");
}

/** The shipped link carries its token and redirect in the fragment (`write-service.ts` signInPath), never the query. */
function linkParams(url: URL): URLSearchParams {
  return new URLSearchParams(url.hash.slice(1));
}

// ---------------------------------------------------------------------------
// 1. Catalog completeness
// ---------------------------------------------------------------------------

test("owner-approved Members create/profile tools are wired alongside the existing roster tools", () => {
  const { deps } = fakeRouteDeps();
  assert.deepEqual(
    [...membersRegistrations(deps).keys()].sort(),
    // members_get_by_id and members_list MERGE into this single card (2026-09-08,
    // assistant/content-read-tool.ts): one wired tool, dispatching on whether memberId was supplied.
    // members_enable (Jini user-management) is members_disable's undo: the same member.manage permission and direct
    // edit approval, mirroring Jini's admin enable route.
    ["content_read.member", "members_create", "members_delete", "members_disable", "members_enable", "members_request_magic_link", "members_update_profile"],
  );
});

test("billing and consent transitions remain absent after the approved profile addition", () => {
  const { deps } = fakeRouteDeps();
  for (const id of membersRegistrations(deps).keys()) {
    assert.equal(/subscription|consent|comp/i.test(id), false, `'${id}' exposes a write-service capability with no admin HTTP route to mirror`);
  }
});

// ---------------------------------------------------------------------------
// 2. Published contracts + risk metadata
// ---------------------------------------------------------------------------

test("every wired Members registration publishes its catalog entry's inputSchema and description", () => {
  const { deps } = fakeRouteDeps();
  for (const [id, registration] of membersRegistrations(deps)) {
    // A `content_read.*` card's catalog entry lives in assistant/content-read-tool.ts, not this
    // domain's own static catalog, so `catalogEntry(id)` has nothing to cross-check it against.
    // Not a coverage gap: `deriveContentReadRegistrations` runs the IDENTICAL
    // `buildDomainRegistrations` gate against its OWN catalog at construction time, and this
    // file could not have built its registrations at all had that thrown.
    if (id === "content_read.member") continue;
    assert.ok(registration.descriptor.inputSchema);
    assert.deepEqual(registration.descriptor.inputSchema, publishedCatalogDescriptor({ registration, entry: catalogEntry(id) }).inputSchema);
    assert.equal(registration.descriptor.description, publishedCatalogDescriptor({ registration, entry: catalogEntry(id) }).description);
  }
});

test("the real Members catalog and tool-registrations' independent risk classification agree", () => {
  const { deps } = fakeRouteDeps();
  for (const id of membersRegistrations(deps).keys()) {
    // A `content_read.*` card's catalog entry lives in assistant/content-read-tool.ts, not this
    // domain's own static catalog, so `catalogEntry(id)` has nothing to cross-check it against.
    // Not a coverage gap: `deriveContentReadRegistrations` runs the IDENTICAL
    // `buildDomainRegistrations` gate against its OWN catalog at construction time, and this
    // file could not have built its registrations at all had that thrown.
    if (id === "content_read.member") continue;
    assert.doesNotThrow(() => assertRiskMetadataIsWirable({ toolId: id, catalogEntry: catalogEntry(id) }, { contributions: contributions }));
  }
});

test("a Members catalog entry cannot downgrade its own risk", () => {
  assert.throws(
    () => assertRiskMetadataIsWirable({ toolId: "members_disable", catalogEntry: { ...catalogEntry("members_disable"), sideEffects: "none" } }, { contributions: contributions }),
    /declares sideEffects 'none' but this layer derives 'mutates-durable-state'/,
  );
});

test("the ToolPolicy layer is a pass-through 'allow' for every Members registration", () => {
  const { deps } = fakeRouteDeps();
  for (const [toolId, registration] of membersRegistrations(deps)) {
    const decision = registration.policy.authorize({ principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, tool: registration.descriptor, input: {} });
    assert.equal(decision, "allow", `${toolId}'s ToolPolicy is documented as a pass-through`);
  }
});

// ---------------------------------------------------------------------------
// 3. Authorization
// ---------------------------------------------------------------------------

test("members_list: authorize() is called with 'member.manage', no entityId", async () => {
  const { deps, authorizeCalls } = fakeRouteDeps({ seed: [seedMember()] });
  await wired("content_read.member", deps).handler(executionContext({}));
  assert.equal(authorizeCalls.length, 1);
  assert.equal(authorizeCalls[0].permission, "member.manage");
  assert.equal(authorizeCalls[0].entityType, "member");
  assert.equal(authorizeCalls[0].entityId, undefined);
});

test("members_list: a denied caller is refused and gets no rows back", async () => {
  const { deps } = fakeRouteDeps({ allow: false, seed: [seedMember()] });
  // ec0845db7 (2026-09-16) wraps every Members handler with `withModelFacingErrors` so the model sees
  // the real reason instead of a redacted `INTERNAL_ERROR`; the raw `ForbiddenError` is reclassified
  // into a `ToolInputError` with a `MEMBERS_FORBIDDEN:` prefix.
  await assert.rejects(
    () => wired("content_read.member", deps).handler(executionContext({})),
    (error: unknown) => {
      assert.ok(error instanceof ToolInputError);
      assert.match((error as Error).message, /^MEMBERS_FORBIDDEN: /);
      return true;
    },
  );
});

test("members_get_by_id: authorize() is called with entityId set to the requested member", async () => {
  const { deps, authorizeCalls } = fakeRouteDeps({ seed: [seedMember()] });
  await wired("content_read.member", deps).handler(executionContext({ memberId: "member-1" }));
  assert.equal(authorizeCalls[0].entityId, "member-1");
});

test("members_get_by_id: an unknown member id throws ToolInputError('MEMBERS_NOT_FOUND: ...'), not a silent null", async () => {
  const { deps } = fakeRouteDeps();
  // ec0845db7 (2026-09-16) reclassifies the raw `MemberNotFoundError` into a `ToolInputError` with a
  // `MEMBERS_NOT_FOUND:` prefix so the model sees the real reason.
  await assert.rejects(
    () => wired("content_read.member", deps).handler(executionContext({ memberId: "nope" })),
    (error: unknown) => {
      assert.ok(error instanceof ToolInputError);
      assert.match((error as Error).message, /^MEMBERS_NOT_FOUND: member 'nope' was not found/);
      return true;
    },
  );
});

test("members_get_by_id: a member WITH name and emailVerifiedAt set surfaces both fields in the tool view", async () => {
  const { deps } = fakeRouteDeps({ seed: [seedMember({ name: "Jane Doe", emailVerifiedAt: NOW })] });
  const result = (await wired("content_read.member", deps).handler(executionContext({ memberId: "member-1" }))) as {
    member: { name?: string; emailVerifiedAt?: string };
  };
  assert.equal(result.member.name, "Jane Doe");
  assert.equal(result.member.emailVerifiedAt, NOW);
});

test("members_list: afterId and limit are threaded through from tool input when provided", async () => {
  const { deps, memberRepo } = fakeRouteDeps({
    seed: [seedMember({ id: "member-a" }), seedMember({ id: "member-b" })],
  });
  let observed: { cursor?: string | null; limit?: number } = {};
  const originalList = memberRepo.list.bind(memberRepo);
  // list-cursor contract: list({ workspaceId }, { limit, cursor }) and afterId travels as an encoded keyset cursor.
  memberRepo.list = (async (required: { workspaceId: string }, optional: { limit?: number; cursor?: string | null } = {}) => {
    observed = { cursor: optional.cursor, limit: optional.limit };
    return originalList(required, optional);
  }) as typeof memberRepo.list;

  await wired("content_read.member", deps).handler(executionContext({ afterId: "member-a", limit: 5 }));
  assert.deepEqual(decodeListCursor({ cursor: observed.cursor ?? "", shape: ["string"] }), ["member-a"]);
  assert.equal(observed.limit, 5);
});

test("members_disable: a denied caller is refused and the member is left unchanged", async () => {
  const { deps, memberRepo } = fakeRouteDeps({ allow: false, seed: [seedMember()] });
  // ec0845db7 (2026-09-16) reclassifies the raw `ForbiddenError` into a `ToolInputError` with a
  // `MEMBERS_FORBIDDEN:` prefix; the permission name still appears in the message.
  await assert.rejects(
    () => wired("members_disable", deps).handler(executionContext({ memberId: "member-1" })),
    (error: unknown) => {
      assert.ok(error instanceof ToolInputError);
      assert.match((error as Error).message, /^MEMBERS_FORBIDDEN: /);
      assert.match((error as Error).message, /member\.manage/);
      return true;
    },
  );
  const stillActive = await memberRepo.findById({ workspaceId: WORKSPACE_ID, id: "member-1" });
  assert.equal(stillActive?.status, "active");
});

test("members_disable: authorize() runs before the write, and disabling revokes every live session", async () => {
  const { deps, memberRepo, memberSessionRepo } = fakeRouteDeps({ seed: [seedMember()] });
  await memberSessionRepo.save({
    id: "session-1",
    workspaceId: WORKSPACE_ID,
    memberId: "member-1",
    tokenHash: "hash-1",
    createdAt: NOW,
    expiresAt: "2027-01-01T00:00:00.000Z",
  });

  const result = (await wired("members_disable", deps).handler(executionContext({ memberId: "member-1" }))) as { member: { id: string; status: string } };
  assert.equal(result.member.status, "disabled");

  const stored = await memberRepo.findById({ workspaceId: WORKSPACE_ID, id: "member-1" });
  assert.equal(stored?.status, "disabled");
  const session = await memberSessionRepo.findByTokenHash({ workspaceId: WORKSPACE_ID, tokenHash: "hash-1" });
  assert.ok(session?.revokedAt, "disabling a member must revoke its live sessions");
});

test("members_request_magic_link: authorize() is checked strictly BEFORE the rate limiter is consulted (INV-NEW-03) — a denied call spends no rate-limit budget", async () => {
  const { deps: deniedDeps } = fakeRouteDeps({ allow: false });
  for (let i = 0; i < 5; i += 1) {
    await wired("members_request_magic_link", deniedDeps).handler(executionContext({ email: "target@example.test" })).catch(() => undefined);
  }
  // Same email, fresh ALLOWED deps (a different limiter instance) proves nothing about ordering by
  // itself — the real proof is that a denied call, viewed alone, never reaches `.check()`. Assert
  // that directly against a spy limiter.
  const denials: string[] = [];
  const spyLimiter = { check: async ({ key }: { key: string }) => { denials.push(key); return { allowed: true } as const; } };
  const deps2 = { ...deniedDeps, magicLinkPerEmailLimiter: spyLimiter } as unknown as RegistryDepsWithoutLimiter;
  await wired("members_request_magic_link", deps2).handler(executionContext({ email: "target@example.test" })).catch(() => undefined);
  assert.equal(denials.length, 0, "a denied caller must never reach the rate limiter");
});

test("members_request_magic_link: delivers {delivered:true} for a valid email and sends mail", async () => {
  const { deps, sentMail, magicLinkRepo } = fakeRouteDeps({ seed: [seedMember()] });
  const result = await approvedMagicLink(deps, { email: "member@example.test" });
  assert.deepEqual(result, { delivered: true, mailDeliveryAvailable: true });
  assert.equal(sentMail.length, 1);
  assert.deepEqual((sentMail[0] as { to: unknown }).to, { email: "member@example.test" });
  assert.deepEqual((sentMail[0] as { from: unknown }).from, { email: "hello@example.test", name: "Example Site" }, "the tool path must send from the site's configured sender");
  const url = signInUrl(sentMail[0]);
  assert.equal(url.pathname, "/signin");
  assert.equal(linkParams(url).has("redirect"), false);
  const token = linkParams(url).get("magic");
  assert.ok(token, "the link needs a token the member can redeem");
  const stored = await magicLinkRepo.findByTokenHash({ workspaceId: WORKSPACE_ID, tokenHash: createHash("sha256").update(token).digest("hex") });
  assert.equal(stored?.memberId, "member-1", "the emailed token must sign in the intended member");
});

for (const status of ["unknown", "disabled"] as const) {
  test(`members_request_magic_link: a ${status} email reports the actual send to the operator`, async () => {
    const { deps, sentMail, memberRepo, principalRepo } = fakeRouteDeps({ seed: status === "disabled" ? [seedMember({ status: "disabled" })] : [] });
    const result = await approvedMagicLink(deps, { email: "member@example.test" });
    // The privileged tool gets the real outcome; public HTTP alone hides it behind `{ accepted: true }`.
    assert.deepEqual(result, { delivered: status === "unknown", mailDeliveryAvailable: true });
    assert.equal(sentMail.length, status === "disabled" ? 0 : 1);
    if (status === "unknown") {
      // An unverified address creates no member or principal until its link is used; the member-kind
      // principal (F3144) is written at completion, covered by the write-service tests.
      assert.equal(await memberRepo.findByEmail({ workspaceId: WORKSPACE_ID, email: "member@example.test" }), null);
      assert.deepEqual(await principalRepo.list({ workspaceId: WORKSPACE_ID }), []);
    }
  });
}

test("members_request_magic_link: a string redirectPath in the input is threaded through to the write service", async () => {
  const { deps, sentMail } = fakeRouteDeps({ seed: [seedMember()] });
  // No direct spy seam on requestSignInLink from here -- assert indirectly via the sent mail body,
  // which embeds the redirect query param when redirectPath is honored.
  const result = await approvedMagicLink(deps, { email: "member@example.test", redirectPath: "/welcome" });
  assert.deepEqual(result, { delivered: true, mailDeliveryAvailable: true });
  assert.equal(sentMail.length, 1);
  assert.equal(linkParams(signInUrl(sentMail[0])).get("redirect"), "/welcome");
  const withoutRedirect = await approvedMagicLink(deps, { email: "member@example.test" });
  assert.deepEqual(withoutRedirect, { delivered: true, mailDeliveryAvailable: true });
  assert.equal(sentMail.length, 2);
  assert.equal(linkParams(signInUrl(sentMail[1])).has("redirect"), false);
});

test("members_request_magic_link: exceeding the per-email rate limit throws, naming the email and a retry-after", async () => {
  const { deps } = fakeRouteDeps({ seed: [seedMember()] });
  // The fixture limiter allows 3 requests per window (see fakeRouteDeps) -- the 4th must throw.
  for (let i = 0; i < 3; i += 1) {
    await approvedMagicLink(deps, { email: "limited@example.test" });
  }
  await assert.rejects(
    () => approvedMagicLink(deps, { email: "limited@example.test" }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /too many sign-in requests for 'limited@example\.test' — retry after \d+s/);
      return true;
    },
  );
});

// ---------------------------------------------------------------------------
// 4. Multi-tool workflow: list -> get_by_id -> disable, id flowing through each call
// ---------------------------------------------------------------------------

test("workflow: members_list -> members_get_by_id -> members_disable chains correctly and leaves consistent state", async () => {
  const { deps, memberRepo } = fakeRouteDeps({
    seed: [seedMember({ id: "member-a", email: "a@example.test" }), seedMember({ id: "member-b", email: "b@example.test" })],
  });

  // Step 1: list, as a real caller would to discover a member's id.
  const listResult = (await wired("content_read.member", deps).handler(executionContext({}))) as { members: { id: string; email: string }[] };
  assert.equal(listResult.members.length, 2);
  const target = listResult.members.find((m) => m.email === "b@example.test");
  if (!target) throw new Error("the seeded member must be present in the list");

  // Step 2: fetch full details using EXACTLY the id the list call returned.
  const getResult = (await wired("content_read.member", deps).handler(executionContext({ memberId: target.id }))) as { member: { id: string; status: string } };
  assert.equal(getResult.member.id, "member-b");
  assert.equal(getResult.member.status, "active");

  // Step 3: disable that same member, using the id threaded through both prior calls.
  const disableResult = (await wired("members_disable", deps).handler(executionContext({ memberId: getResult.member.id }))) as {
    member: { id: string; status: string };
  };
  assert.equal(disableResult.member.status, "disabled");

  // Step 4: confirm end-to-end consistency — a fresh list call shows member-b disabled and
  // member-a untouched.
  const finalList = (await wired("content_read.member", deps).handler(executionContext({}))) as { members: { id: string; status: string }[] };
  const a = finalList.members.find((m) => m.id === "member-a");
  const b = finalList.members.find((m) => m.id === "member-b");
  assert.equal(a?.status, "active", "member-a must be untouched by member-b's disable");
  assert.equal(b?.status, "disabled");

  const stored = await memberRepo.findById({ workspaceId: WORKSPACE_ID, id: "member-b" });
  assert.equal(stored?.status, "disabled");
});

for (const decision of ["confirm", "decline"] as const) {
  test(`the host waits for ${decision} before sending a member sign-in link`, async () => {
    const { deps, sentMail } = fakeRouteDeps({ seed: [seedMember()] });
    const store = magicLinkStore();
    const toolId = "members_request_magic_link";
    const tool = membersRegistrations(deps, { surfaceExchanges: store }).get(toolId);
    assert.ok(tool, "the host registered the member sign-in tool");
    let emit!: (surface: unknown) => void;
    const shown = new Promise(resolve => { emit = resolve; });
    const pending = tool.handler(executionContext({ email: "member@example.test" }), { emitSurface: async surface => { emit(surface); } });
    const surface = await Promise.race([shown, pending.then(() => assert.fail("Magic link completed without a card"))]);
    assert.deepEqual(sentMail, []);
    answerMagicLink(store, surface, decision);
    await pending;
    assert.equal(sentMail.length, Number(decision === "confirm"));
  });
}

test("the host confirms each member email in a batch before sending it", async () => {
  const { deps, sentMail } = fakeRouteDeps({ seed: [
    seedMember({ id: "member-a", email: "a@example.test" }),
    seedMember({ id: "member-b", email: "b@example.test" }),
  ] });
  const store = magicLinkStore();
  const tool = membersRegistrations(deps, { surfaceExchanges: store }).get("members_request_magic_link");
  assert.ok(tool, "the host registered the member sign-in tool with a batch input");
  const decisions = ["decline", "confirm"] as const;
  let cards = 0;
  const result = await executeRegisteredTool({ registration: tool, input: { items: [{ email: "a@example.test" }, { email: "b@example.test" }] } }, {
    principalId: PRINCIPAL_ID,
    async emitSurface(surface) {
      assert.deepEqual(sentMail, [], "neither item may have sent before this approval");
      const decision = decisions[cards++];
      assert.ok(decision, "each batch item needs exactly one card");
      answerMagicLink(store, surface, decision);
    },
  });
  assert.equal(result.status, "completed", JSON.stringify(result));
  assert.equal(cards, 2);
  assert.deepEqual(sentMail.map(mail => (mail as { to: unknown }).to), [{ email: "b@example.test" }]);
});

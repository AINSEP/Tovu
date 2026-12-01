import assert from "node:assert/strict";
import test from "node:test";
import { openContentDb } from "#src/platform/db/sqlite/content-db";
import { memberSqlDeps } from "../repo.sqlite.js";
import { SqlMemberConsentRepo } from "@jini-ai/user-management/members/repo";

import type { IdGenerator as IdGeneratorPort } from "@jini-ai/core/primitives";
import { InMemoryMemberConsentRepo, InMemoryMemberRepo } from "@jini-ai/user-management/members/repo.memory";
import { checkConsent, confirmConsent, requestConsent, revokeConsent } from "@jini-ai/user-management/members/consent-service";
import { MemberNotFoundError } from "@jini-ai/user-management/members/types";
import type { ConsentServiceDeps } from "@jini-ai/user-management/members/consent-service";
import { createFakeClock, type FakeClock } from "#src/__tests__/support/fake-clock";

/**
 * @file FEAT-013 Phase 3 (ADR-PIPE-013 Decision §4, D1c) — the consent
 * chokepoint. INV-NEW-02: `member_consents.status` may only become `'granted'`
 * via `confirmConsent`, and only when an existing `'pending'` row for that
 * `(memberId, purpose)` exists.
 */

const WORKSPACE_ID = "ws-1";
const MEMBER_ID = "member-1";
const PURPOSE = "newsletter:list-1";

function makeClock(initialIso: string): FakeClock {
  return createFakeClock({ startIso: initialIso });
}

function makeIds(prefix: string): IdGeneratorPort {
  let counter = 0;
  return { newId: () => `${prefix}-${++counter}` };
}

function makeDeps(overrides: Partial<ConsentServiceDeps> = {}): ConsentServiceDeps {
  const clock = makeClock("2026-07-13T00:00:00.000Z");
  const ids = makeIds("id");
  const members = new InMemoryMemberRepo({}, { initialRows: [
    {
      id: MEMBER_ID,
      workspaceId: WORKSPACE_ID,
      email: "member@example.com",
      status: "active",
      createdAt: "2026-07-01T00:00:00.000Z",
      updatedAt: "2026-07-01T00:00:00.000Z",
      version: 1,
    },
  ] });
  const consents = new InMemoryMemberConsentRepo();
  return { clock, ids, members, consents, ...overrides };
}

test("T028/INV-NEW-02: requestConsent creates exactly one pending value row + one same-tx revision row", async () => {
  const deps = makeDeps();

  const { consent } = await requestConsent({
    deps,
    input: {
      workspaceId: WORKSPACE_ID,
      memberId: MEMBER_ID,
      purpose: PURPOSE,
      evidence: { source: "newsletter-signup-form" },
      originModule: "newsletter",
    },
  });

  assert.equal(consent.status, "pending");

  const found = await deps.consents.findByMemberAndPurpose({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE });
  assert.ok(found);
  assert.equal(found!.status, "pending");

  const revisions = await deps.consents.listRevisions({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE });
  assert.equal(revisions.length, 1);
  assert.equal(revisions[0].op, "consent_request");
  assert.equal(revisions[0].originModule, "newsletter");
});

test("requestConsent re-requesting a GRANTED purpose resets it to pending (existing-row branch), clearing grantedAt and bumping version", async () => {
  const deps = makeDeps();
  const { consent: firstRequest } = await requestConsent({
    deps,
    input: { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE, evidence: { source: "form" }, originModule: "newsletter" },
  });
  const { consent: granted } = await confirmConsent({
    deps,
    input: { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE, evidence: { source: "form" }, originModule: "newsletter" },
  });
  assert.equal(granted.status, "granted");
  assert.ok(granted.grantedAt);

  const { consent: reReq } = await requestConsent({
    deps,
    input: { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE, evidence: { source: "form-again" }, originModule: "newsletter" },
  });
  assert.equal(reReq.status, "pending");
  assert.equal(reReq.id, firstRequest.id, "resets the SAME row, does not create a second one");
  assert.equal(reReq.grantedAt, undefined, "grantedAt must be cleared on a reset");
  assert.equal(reReq.version, granted.version + 1);

  const revisions = await deps.consents.listRevisions({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE });
  assert.equal(revisions.length, 3);
  assert.equal(revisions[2].op, "consent_request");
  assert.deepEqual(revisions[2].beforeJson, { status: "granted" }, "the reset revision's beforeJson must reflect the prior granted state");
});

test("requestConsent throws MemberNotFoundError for an unknown memberId and creates no row", async () => {
  const deps = makeDeps();

  await assert.rejects(
    () =>
      requestConsent({
        deps,
        input: {
          workspaceId: WORKSPACE_ID,
          memberId: "no-such-member",
          purpose: PURPOSE,
          evidence: { source: "newsletter-signup-form" },
          originModule: "newsletter",
        },
      }),
    MemberNotFoundError
  );

  const found = await deps.consents.findByMemberAndPurpose({ workspaceId: WORKSPACE_ID, memberId: "no-such-member", purpose: PURPOSE });
  assert.equal(found, null);
});

test("T029/INV-NEW-02: confirmConsent transitions pending -> granted", async () => {
  const clock = makeClock("2026-07-13T00:00:00.000Z");
  const deps = makeDeps({ clock });
  await requestConsent({
    deps,
    input: { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE, evidence: { source: "form" }, originModule: "newsletter" },
  });

  clock.set("2026-07-14T12:34:56.000Z");
  const { consent } = await confirmConsent({
    deps,
    input: {
      workspaceId: WORKSPACE_ID,
      memberId: MEMBER_ID,
      purpose: PURPOSE,
      evidence: { source: "confirm-click", confirmTokenId: "tok-1" },
      originModule: "newsletter",
    },
  });

  assert.equal(consent.status, "granted");
  assert.equal(consent.grantedAt, "2026-07-14T12:34:56.000Z");
  assert.equal((await deps.consents.findByMemberAndPurpose({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE }))?.grantedAt, "2026-07-14T12:34:56.000Z");

  const revisions = await deps.consents.listRevisions({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE });
  assert.equal(revisions.length, 2);
  assert.equal(revisions[1].op, "consent_confirm");
});

test("T029/INV-NEW-02: confirmConsent with no prior requestConsent throws MemberNotFoundError and creates no row", async () => {
  const deps = makeDeps();

  await assert.rejects(
    () =>
      confirmConsent({
        deps,
        input: {
          workspaceId: WORKSPACE_ID,
          memberId: MEMBER_ID,
          purpose: PURPOSE,
          evidence: { source: "confirm-click" },
          originModule: "newsletter",
        },
      }),
    MemberNotFoundError
  );

  const found = await deps.consents.findByMemberAndPurpose({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE });
  assert.equal(found, null);
  const revisions = await deps.consents.listRevisions({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE });
  assert.equal(revisions.length, 0);
});

test("confirmConsent on an already-granted purpose (no fresh pending request) throws MemberNotFoundError, never re-grants", async () => {
  const deps = makeDeps();
  await requestConsent({
    deps,
    input: { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE, evidence: { source: "form" }, originModule: "newsletter" },
  });
  await confirmConsent({
    deps,
    input: { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE, evidence: { source: "confirm" }, originModule: "newsletter" },
  });

  await assert.rejects(
    () =>
      confirmConsent({
        deps,
        input: { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE, evidence: { source: "confirm-again" }, originModule: "newsletter" },
      }),
    MemberNotFoundError
  );
});

test("T030: revokeConsent is idempotent — revoking an already-revoked purpose is a no-op", async () => {
  const clock = makeClock("2026-07-13T00:00:00.000Z");
  const deps = makeDeps({ clock });
  await requestConsent({
    deps,
    input: { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE, evidence: { source: "form" }, originModule: "newsletter" },
  });
  await confirmConsent({
    deps,
    input: { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE, evidence: { source: "confirm" }, originModule: "newsletter" },
  });

  clock.set("2026-07-15T12:00:00.000Z");
  const first = await revokeConsent({ deps, input: { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE } });
  assert.equal(first.consent.status, "revoked");
  const revisionsAfterFirst = await deps.consents.listRevisions({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE });
  assert.equal(revisionsAfterFirst.length, 3); // request, confirm, revoke
  assert.equal(revisionsAfterFirst[2].op, "consent_revoke");
  assert.equal(revisionsAfterFirst[2].originModule, "members");
  assert.deepEqual(revisionsAfterFirst[2].beforeJson, { status: "granted" });
  assert.deepEqual(revisionsAfterFirst[2].afterJson, { status: "revoked" });
  const stored = await deps.consents.findByMemberAndPurpose({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE });
  assert.equal(stored?.revokedAt, "2026-07-15T12:00:00.000Z");
  assert.equal(stored?.grantedAt, "2026-07-13T00:00:00.000Z");
  clock.set("2026-07-16T12:00:00.000Z");

  const second = await revokeConsent({ deps, input: { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE } });
  assert.equal(second.consent.status, "revoked");
  assert.equal(second.consent.version, first.consent.version, "no-op must not bump version");

  const revisionsAfterSecond = await deps.consents.listRevisions({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE });
  assert.equal(revisionsAfterSecond.length, 3, "no-op revoke must not append a new revision row");
  assert.deepEqual(revisionsAfterSecond, revisionsAfterFirst);
  assert.deepEqual(await deps.consents.findByMemberAndPurpose({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE }), stored);
});

test("revokeConsent on a purpose with no prior consent record throws MemberNotFoundError", async () => {
  const deps = makeDeps();
  await assert.rejects(
    () => revokeConsent({ deps, input: { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE } }),
    MemberNotFoundError
  );
});

test("T031: checkConsent returns {status:'none'} (total function, never throws) when no row exists", async () => {
  const deps = makeDeps();
  const result = await checkConsent({ deps, input: { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE } });
  assert.deepEqual(result, { status: "none" });
});

test("T031: checkConsent reflects the current status once a request exists", async () => {
  const deps = makeDeps();
  await requestConsent({
    deps,
    input: { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE, evidence: { source: "form" }, originModule: "newsletter" },
  });
  const result = await checkConsent({ deps, input: { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE } });
  assert.deepEqual(result, { status: "pending" });
  await confirmConsent({ deps, input: { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE, evidence: { source: "confirm" }, originModule: "newsletter" } });
  assert.deepEqual(await checkConsent({ deps, input: { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE } }), { status: "granted" });
  await revokeConsent({ deps, input: { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE } });
  assert.deepEqual(await checkConsent({ deps, input: { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE } }), { status: "revoked" });
});


test("confirmConsent refuses revoked consent without changing the value or ledger", async () => {
  const deps = makeDeps();
  const input = { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE, evidence: { source: "form" }, originModule: "newsletter" };
  await requestConsent({ deps, input });
  await confirmConsent({ deps, input });
  await revokeConsent({ deps, input });
  const before = await deps.consents.findByMemberAndPurpose(input);
  const revisions = await deps.consents.listRevisions(input);
  await assert.rejects(() => confirmConsent({ deps, input }), MemberNotFoundError);
  assert.deepEqual(await deps.consents.findByMemberAndPurpose(input), before);
  assert.deepEqual(await deps.consents.listRevisions(input), revisions);
});

test("requestConsent rolls back its durable value when revision insertion fails", async () => {
  const db = openContentDb({ filePath: ":memory:" });
  try {
    const consents = new SqlMemberConsentRepo(memberSqlDeps({ store: db }));
    const deps = makeDeps({ consents });
    const input = { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, purpose: PURPOSE, evidence: { source: "form" }, originModule: "newsletter" };
    db.$client.exec("CREATE TRIGGER reject_consent_revision BEFORE INSERT ON member_revisions BEGIN SELECT RAISE(ABORT, 'revision rejected'); END");
    await assert.rejects(() => requestConsent({ deps, input }), /revision rejected/);
    assert.equal(await consents.findByMemberAndPurpose(input), null);
    assert.deepEqual(await consents.listRevisions(input), []);
  } finally {
    db.$client.close();
  }
});

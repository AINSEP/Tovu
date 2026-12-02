import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryFormDefinitionRepo, InMemoryFormSubmissionRepo } from "@jini-ai/cms/forms";
import { sniffContentType } from "@jini-ai/cms/media";
import { InMemoryEventBus, InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import { createRateLimiter } from "#src/contracts/core/rate-limit/rate-limit";
import { FORMS_SUBMIT_PROFILE } from "@jini-ai/cms/forms/site/rate-limit-profile";
import { submitForm, type SubmitFormDeps } from "../index.js";

const NOW = "2026-11-04T00:00:00.000Z";

async function submissionFixture(_required: Record<string, never>, _optional = {}): Promise<SubmitFormDeps> {
  const definitionRepo = new InMemoryFormDefinitionRepo();
  await definitionRepo.create({
    id: "contact", workspaceId: "w", name: "Contact", slug: "contact", status: "active", version: 1,
    fields: [{ id: "name", type: "text", label: "Name", required: true }],
    notify: { enabled: false, recipients: [] }, createdAt: NOW, updatedAt: NOW,
  });
  const clock = { nowMs: () => Date.parse(NOW) };
  let nextId = 0;
  return {
    crypto: globalThis.crypto, definitionRepo, submissionRepo: new InMemoryFormSubmissionRepo(),
    outbox: new InMemoryOutbox(), bus: new InMemoryEventBus(), clock,
    idGen: { newId: () => `submission-${++nextId}` },
    rateLimiter: createRateLimiter({ profile: FORMS_SUBMIT_PROFILE, clock }),
  };
}

test("a submission store without transactions fails before storing answers or enqueueing an event", async () => {
  const deps = await submissionFixture({});
  const submissionRepo = new Proxy(deps.submissionRepo, {
    get: (target, key, receiver) => key === "transaction" ? undefined : Reflect.get(target, key, receiver),
  });
  await assert.rejects(submitForm({ deps: { ...deps, submissionRepo }, input: {
    workspaceId: "w", slug: "contact", sourceIp: "203.0.113.7", body: { name: "Ada" },
  } }), { name: "Error", message: "Form submission repository has no transaction" });
  assert.equal(await submissionRepo.findById({ workspaceId: "w", id: "submission-1" }), null);
  assert.deepEqual(await deps.outbox.claimPending({ batchSize: 10, nowIso: NOW }), []);
});

test("default logger handles an unavailable disk probe without refusing the attachment", async t => {
  const deps = await submissionFixture({});
  await deps.definitionRepo.create({
    id: "photos", workspaceId: "w", name: "Photos", slug: "photos", status: "active", version: 1,
    fields: [{ id: "photo", type: "file", label: "Photo", required: true, accept: ["image/*"], maxFileSize: 20 }],
    notify: { enabled: false, recipients: [] }, createdAt: NOW, updatedAt: NOW,
  });
  const file = { filename: "photo.png", contentType: "image/png", bytes: Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10) };
  const reference = { mediaId: "private-photo", filename: "photo.png", contentType: "image/png", byteSize: 8 };
  const stored: unknown[] = [];
  const warnings: unknown[][] = [];
  const probes: unknown[][] = [];
  deps.files = {
    detectContentType: sniffContentType,
    store: async input => { stored.push(input); return reference; },
    discard: async () => { throw new Error("a successful submission must keep its attachment"); },
  };
  deps.readUploadFreeBytes = async (...args) => { probes.push(args); throw new Error("disk probe unavailable"); };
  t.mock.method(console, "warn", (...args: unknown[]) => { warnings.push(args); });
  assert.deepEqual(await submitForm({ deps, input: { workspaceId: "w", slug: "photos", sourceIp: "203.0.113.7", body: { photo: file } } }), { status: "accepted" });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(probes, [[{}, {}]]);
  assert.deepEqual(warnings, [["form upload free-disk check unavailable; allowing attachments", undefined]]);
  assert.deepEqual(stored, [{ workspaceId: "w", submissionId: "submission-1", fieldId: "photo", file }]);
  assert.deepEqual((await deps.submissionRepo.findById({ workspaceId: "w", id: "submission-1" }))?.data, { photo: reference });
});

for (const failure of [new Error("outbox unavailable"), "outbox unavailable"]) {
  test(`default logger reports a ${typeof failure === "string" ? "non-Error" : "Error"} dispatch failure without losing the accepted submission`, async t => {
    const deps = await submissionFixture({});
    const warnings: unknown[][] = [];
    const requests: unknown[] = [];
    t.mock.method(console, "warn", (...args: unknown[]) => { warnings.push(args); });
    const claim = t.mock.method(deps.outbox, "claimPending", async (input: Parameters<typeof deps.outbox.claimPending>[0]) => {
      requests.push(input);
      throw failure;
    });

    assert.deepEqual(await submitForm({ deps, input: { workspaceId: "w", slug: "contact", sourceIp: "203.0.113.7", body: { name: "Ada" } } }), { status: "accepted" });
    // Drain queued promise reactions, including the background rejection handler, without a timed sleep.
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(requests, [{ batchSize: 20, nowIso: NOW }]);
    assert.deepEqual(warnings, [["form outbox dispatch failed", failure]]);
    assert.equal(warnings[0]![1], failure);
    const saved = await deps.submissionRepo.findById({ workspaceId: "w", id: "submission-1" });
    assert.equal(saved?.formDefinitionId, "contact");
    assert.deepEqual(saved?.data, { name: "Ada" });
    claim.mock.restore();
    const pending = await deps.outbox.claimPending({ batchSize: 10, nowIso: NOW });
    assert.deepEqual(pending.map(row => ({ name: row.event.name, aggregateId: row.event.aggregateId, attempts: row.attempts })), [
      { name: "form.submission.received", aggregateId: "submission-1", attempts: 1 },
    ]);
  });
}

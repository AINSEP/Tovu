import assert from "node:assert/strict";
import test from "node:test";

import { InMemoryRedirectRepo, type RedirectRecord } from "@jini-ai/cms/redirects";
import { removeVia, restoreVia } from "./remove-redirect-double.js";

const AT = "2026-11-29T12:34:56.000Z";
const LATER = "2026-11-29T13:34:56.000Z";

/** Contract pins keep the shared double from silently masking redirect lifecycle regressions. */
function makeFixture(
  { status }: { status: RedirectRecord["status"] },
  _optional: Record<string, never> = {},
) {
  const record: RedirectRecord = {
    id: "redirect-under-test", workspaceId: "workspace-under-test", matchType: "prefix",
    fromPattern: "/legacy", toTarget: "/current", statusCode: 307, status,
    override: true, priority: 23, source: "auto_slug_change", sourceEntryId: "entry-9",
    fromPathAtCapture: "/legacy", toPathAtCapture: "/current", createdByPrincipal: "creator-2",
    createdByPluginId: "plugin-3", createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z", version: 7,
  };
  const repo = new InMemoryRedirectRepo({ seed: [record] });
  const input = { workspaceId: record.workspaceId, id: record.id, at: AT,
    actor: { principalId: "removing-owner" }, display: { title: "Legacy redirect" }, expectedVersion: 7 };
  return { repo, record, input, remove: removeVia(repo), restore: restoreVia(repo) };
}

test("removeVia persists the disabled marker, caller timestamp and next version without changing the payload", async () => {
  const h = makeFixture({ status: "active" });

  assert.deepEqual(await h.remove(h.input), { ok: true, version: 8 });

  assert.deepEqual(await h.repo.findById(h.input), {
    ...h.record, status: "disabled", updatedAt: AT, version: 8,
  });
  assert.deepEqual(await h.repo.lookupLongestPrefix({
    workspaceId: h.input.workspaceId, path: "/legacy/child", includeOverrideOnly: false,
  }), null);
});

test("removeVia repeated removal preserves the first removal timestamp and version", async () => {
  const h = makeFixture({ status: "active" });
  await h.remove(h.input);

  const repeated = await h.remove({ ...h.input, at: LATER, expectedVersion: 8 });

  assert.ok(repeated.ok, "repeating a removal must succeed");
  assert.equal(repeated.version, 8);
  assert.deepEqual(await h.repo.findById(h.input), {
    ...h.record, status: "disabled", updatedAt: AT, version: 8,
  });
});

test("removeVia refuses a stale version without writing and permits a retry with the current version", async () => {
  const h = makeFixture({ status: "active" });

  assert.deepEqual(await h.remove({ ...h.input, expectedVersion: 6 }), {
    ok: false, reason: "version-changed",
  });
  assert.deepEqual(await h.repo.findById(h.input), h.record);

  assert.deepEqual(await h.remove(h.input), { ok: true, version: 8 });
  assert.deepEqual(await h.repo.findById(h.input), {
    ...h.record, status: "disabled", updatedAt: AT, version: 8,
  });
});

test("restoreVia reactivates the stored payload once and makes the rule routable again", async () => {
  const h = makeFixture({ status: "disabled" });

  assert.equal(await h.restore(h.input), "restored");
  assert.deepEqual(await h.repo.findById(h.input), {
    ...h.record, status: "active", updatedAt: AT, version: 8,
  });
  assert.deepEqual(await h.repo.lookupLongestPrefix({
    workspaceId: h.input.workspaceId, path: "/legacy/child", includeOverrideOnly: true,
  }), { ...h.record, status: "active", updatedAt: AT, version: 8 });

  assert.equal(await h.restore({ ...h.input, at: LATER }), "restored");
  assert.deepEqual(await h.repo.findById(h.input), {
    ...h.record, status: "active", updatedAt: AT, version: 8,
  });
});

for (const { label, identity } of [
  { label: "an unknown id", identity: { workspaceId: "workspace-under-test", id: "missing" } },
  { label: "another workspace", identity: { workspaceId: "foreign-workspace", id: "redirect-under-test" } },
]) {
  test(`removeVia and restoreVia refuse ${label} without changing the stored rule`, async () => {
    const h = makeFixture({ status: "disabled" });
    const input = { ...h.input, ...identity };

    assert.deepEqual(await h.remove(input), { ok: false, reason: "not-found" });
    assert.deepEqual(await h.repo.findById(h.input), h.record);
    assert.equal(await h.restore(input), "not-found");
    assert.deepEqual(await h.repo.findById(h.input), h.record);
  });
}

for (const operation of ["remove", "restore"] as const) {
  test(`${operation}Via propagates a failed store write, preserves the rule and allows retry`, async () => {
    const h = makeFixture({ status: operation === "remove" ? "active" : "disabled" });
    const failure = new Error("redirect store write refused");
    const insert = h.repo.insertRedirect.bind(h.repo);
    let failWrite = true;
    // Inject only the persistence failure; both marker adapters and repository reads stay real.
    h.repo.insertRedirect = (record) => {
      if (failWrite) throw failure;
      insert(record);
    };

    await assert.rejects(() => h[operation](h.input), failure);
    assert.deepEqual(await h.repo.findById(h.input), h.record);

    failWrite = false;
    const retried = await h[operation](h.input);
    assert.deepEqual(retried, operation === "remove" ? { ok: true, version: 8 } : "restored");
    assert.deepEqual(await h.repo.findById(h.input), {
      ...h.record, status: operation === "remove" ? "disabled" : "active", updatedAt: AT, version: 8,
    });
  });
}

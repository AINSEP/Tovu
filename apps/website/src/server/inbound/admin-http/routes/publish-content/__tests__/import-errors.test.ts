import { assertAdminResponse } from "#src/server/inbound/admin-http/http/__tests__/assert-admin-response";
/**
 * @file Coverage for `import-errors.ts`: each gateway/import error maps to its own HTTP status and
 * stable code with the error's own message; anything else is a 500 `INTERNAL_ERROR` with fixed text
 * (its message can carry a path, SQL or a credential) and the full error in the server log.
 */
import { NO_INCIDENT_REPORTER, assertReporterDiagnostics, recordingComposedReporter } from "#src/server/__tests__/helpers/composed-reporter-probe";
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { openContentDb } from "#src/platform/db/sqlite/content-db";
import { SqliteDbOpsAdapter } from "#src/platform/db/sqlite/db-ops";

import { ForbiddenError, PlanStaleError, TokenAlreadyRedeemedError, TokenExpiredError } from "@jini-ai/core/gated-mutations";
import { PluginHookFailedError } from "@jini-ai/plugins/host";
import { RestorePointUnavailableError } from "@jini-ai/cms/publish/content/execute-import";
import { PublishContentBundleNotFoundError } from "@jini-ai/cms/publish/content/gated-hooks";
import { dispatchMountedAdminError } from "#src/server/__tests__/helpers/mounted-admin-error";
import { DatabaseDiskSpaceError } from "@jini-ai/db/sqlite";
import { sendAdminFailure } from "#src/server/inbound/shared/admin-failure";
import { createCopyCoordinator } from "../../../../../../platform/db/sqlite/copy-coordinator.js";

type Reply = { status: number; body: Record<string, unknown> };
function capturingResponse(): { res: { status(status: number): { json(body: unknown): void } }; replies: Reply[] } {
  const replies: Reply[] = [];
  return { replies, res: { status(status: number) { return { json(body: unknown) { replies.push({ status, body: body as Record<string, unknown> }); } }; } } };
}

// C115: a full disk is an owner-facing refusal with its own plain fix, not a server incident, so it
// is classified before anything is logged or reported, and carries no error ID that points nowhere.
test("the shared backup-route failure sender returns a typed disk refusal as a plain 507, with no incident logged or reported", async t => {
  const logged = t.mock.method(console, "error", () => {});
  const { reporter, records, reports: tracked } = recordingComposedReporter();
  const error = new DatabaseDiskSpaceError({ freeBytes: 0, requiredBytes: 50 * 1024 * 1024 });
  const { res, replies } = capturingResponse();
  sendAdminFailure({ res, error, reporter }, { code: "BACKUP_FAILED", field: "message" });
  assert.deepEqual(replies, [{ status: 507, body: { code: "INSUFFICIENT_STORAGE", message: error.message } }]);
  assert.equal(logged.mock.callCount(), 0, "no incident in the local log");
  assert.deepEqual(records, []);
  assert.deepEqual(tracked, [], "no incident in the tracker");
});

for (const order of [["disk", "crash"], ["crash", "disk"]] as const) {
  test(`disk refusal and a real failure through the same sender (${order.join(" then ")}): only the real failure is an incident`, async t => {
    const logged = t.mock.method(console, "error", () => {});
    const { reporter, records, reports: tracked } = recordingComposedReporter();
    const disk = new DatabaseDiskSpaceError({ freeBytes: 1024 * 1024, requiredBytes: 60 * 1024 * 1024 });
    const byKind = Object.fromEntries(order.map(kind => {
      const { res, replies } = capturingResponse();
      sendAdminFailure({ res, error: kind === "disk" ? disk : new Error("database is locked"), reporter });
      assert.equal(replies.length, 1);
      return [kind, replies[0]];
    }));
    assert.deepEqual(byKind.disk, { status: 507, body: { code: "INSUFFICIENT_STORAGE", error: disk.message } });
    assert.ok(byKind.crash);
    assert.equal(byKind.crash.status, 500);
    assert.match(String(byKind.crash.body.errorId), /^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/);
    assert.equal(logged.mock.callCount(), 0);
    assert.equal(records.length, 1, "exactly one incident logged: the real failure");
    assert.equal(tracked.length, 1, "exactly one incident reported: the real failure");
    assert.match(JSON.stringify(records[0]), new RegExp(String(byKind.crash.body.errorId)));
  });
}

test("disk budget refusal is HTTP 507 with its actionable typed message and no incident", async t => {
  const logged = t.mock.method(console, "error", () => {});
  const err = new DatabaseDiskSpaceError({ freeBytes: 12 * 1024 * 1024, requiredBytes: 62 * 1024 * 1024 });
  const response = await dispatchMountedAdminError({ surface: "import", error: err }, { reporter: NO_INCIDENT_REPORTER });
  assert.deepEqual(response, { status: 507, body: { error: err.message, code: "INSUFFICIENT_STORAGE" } });
  assert.equal(logged.mock.callCount(), 0);
});

test("the real pre-publish SQLite capture reaches HTTP 507 before writing, including a separate destination folder", async t => {
  t.mock.method(console, "error", () => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "publish-disk-budget-"));
  const filePath = path.join(dir, "content.db");
  const db = openContentDb({ filePath });
  t.after(() => { db.$client.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const directory = path.join(dir, "copies");
  fs.mkdirSync(directory);
  const space = await fsp.statfs(directory);
  const probe = t.mock.method(fsp, "statfs", async () => ({ ...space, bavail: 0 }));
  const adapter = new SqliteDbOpsAdapter({ db, filePath, copies: createCopyCoordinator({}, {}) });
  const error = await adapter.captureRestorePoint({ scopeId: "s" }, { directory }).then(
    () => assert.fail("a nearly full disk must refuse the restore-point capture"),
    (reason: unknown) => reason,
  );
  const refusal = await dispatchMountedAdminError({ surface: "import", error }, { reporter: NO_INCIDENT_REPORTER });
  assert.equal(refusal.status, 507);
  assert.equal(refusal.body.code, "INSUFFICIENT_STORAGE");
  assert.match(refusal.body.error, /disk is almost full \(0 MB free, needs \d+ MB\)/);
  assert.equal(probe.mock.calls[0]?.arguments[0], directory);
  assert.deepEqual(fs.readdirSync(directory), []);
});

test("each known import error maps to its status and code, keeping its message", async () => {
  const cases: Array<[Error, number, string]> = [
    [new ForbiddenError({ message: "not allowed", reasonCode: "NOT_AUTHORIZED" }), 403, "NOT_AUTHORIZED"],
    [new PlanStaleError({ message: "plan changed" }), 409, "PLAN_STALE"],
    [new TokenExpiredError({ message: "token expired" }), 409, "TOKEN_EXPIRED"],
    [new TokenAlreadyRedeemedError({ message: "token used" }), 409, "TOKEN_ALREADY_REDEEMED"],
    [new RestorePointUnavailableError({ message: "no restore point" }), 409, "RESTORE_POINT_UNAVAILABLE"],
    [new PublishContentBundleNotFoundError({ message: "bundle gone" }), 404, "BUNDLE_NOT_FOUND"],
  ];
  for (const [err, status, code] of cases) {
    assert.deepEqual(await dispatchMountedAdminError({ surface: "import", error: err }, { reporter: NO_INCIDENT_REPORTER }), { status, body: { error: err.message, code } }, code);
  }
});

test("a plugin save-hook refusal mid-import is a 500 PLUGIN_HOOK_FAILED naming the plugin, like the posts routes", async () => {
  const err = new PluginHookFailedError("seo", "plugin 'seo' filter failed: password=hunter2", { refusedItemRef: "post:p-2" });
  assert.deepEqual(await dispatchMountedAdminError({ surface: "import", error: err }, { reporter: NO_INCIDENT_REPORTER }), {
    status: 500,
    body: {
      error: "a site plugin (seo) refused item post:p-2; items applied before it stay saved, so check the import history before retrying",
      code: "PLUGIN_HOOK_FAILED",
      pluginId: "seo",
    },
  });
});

test("an unrecognised error is a 500 with fixed text; its own message goes only to the server log", async (t) => {
  const logged = t.mock.method(console, "error", () => undefined);
  const host = recordingComposedReporter();
  const err = new Error("SQLITE_CANTOPEN: unable to open /srv/tovu/site.db (password=hunter2)");
  assertAdminResponse({ actual: await dispatchMountedAdminError({ surface: "import", error: err }, { reporter: host.reporter }), expected: { status: 500, body: { error: "The content import could not finish. Check import history for content already applied before trying again. Copy details and report this problem.", code: "INTERNAL_ERROR" } } }, { failure: {"message":"The content import could not finish. Check import history for content already applied before trying again. Copy details and report this problem.","action":"Check the result before repeating this operation. Copy details and report this problem.","step":"publishing operation"} });
  assertReporterDiagnostics({ records: host.records, operation: "routes/publish-content/import-errors", diagnostics: [/SQLITE_CANTOPEN: unable to open \/srv\/tovu\/site.db/] });
  assert.equal(logged.mock.callCount(), 0);
  assert.equal(JSON.stringify([host.records, host.reports.map(([report]) => report.error.message)]).includes("hunter2"), false);
});

test("a non-Error throw is a 500 with the generic message, logged the same way", async (t) => {
  const logged = t.mock.method(console, "error", () => undefined);
  const host = recordingComposedReporter();
  assertAdminResponse({ actual: await dispatchMountedAdminError({ surface: "import", error: "secret detail" }, { reporter: host.reporter }), expected: { status: 500, body: { error: "The content import could not finish. Check import history for content already applied before trying again. Copy details and report this problem.", code: "INTERNAL_ERROR" } } }, { failure: {"message":"The content import could not finish. Check import history for content already applied before trying again. Copy details and report this problem.","action":"Check the result before repeating this operation. Copy details and report this problem.","step":"publishing operation"} });
  assertReporterDiagnostics({ records: host.records, operation: "routes/publish-content/import-errors", diagnostics: [/^secret detail$/] });
  assert.equal(logged.mock.callCount(), 0);
});

test("an explicit 503 override preserves default 507 behavior for other admin callers", async t => {
  t.mock.method(console, "error", () => {});
  const error = new DatabaseDiskSpaceError({ freeBytes: 0, requiredBytes: 100 });
  const { reporter, records, reports } = recordingComposedReporter();
  const override = capturingResponse();
  sendAdminFailure({ res: override.res, error, reporter }, { status: 503, code: "CONSENT_UNAVAILABLE", message: "Published enforcement remains in place." });
  assert.equal(override.replies.length, 1);
  assert.equal(override.replies[0]?.status, 503);
  assert.equal(override.replies[0]?.body.code, "CONSENT_UNAVAILABLE");
  assert.equal(records.length, 1);
  assert.equal(reports.length, 1);

  const fallback = capturingResponse();
  sendAdminFailure({ res: fallback.res, error, reporter });
  assert.deepEqual(fallback.replies, [{ status: 507, body: { code: "INSUFFICIENT_STORAGE", error: error.message } }]);
  assert.equal(records.length, 1);
  assert.equal(reports.length, 1);
});

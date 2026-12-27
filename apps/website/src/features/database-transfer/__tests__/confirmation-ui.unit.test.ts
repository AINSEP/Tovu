import { renderHumanApproval } from "../../../__tests__/support/render-human-approval.js";
import assert from "node:assert/strict";
import test from "node:test";
import { MCP_UI_EXPIRES_AT_META_KEY } from "@jini-ai/protocol/mcp-ui";

import { describeTransferApproval, formatSnapshotTime } from "@jini-ai/db/transfer/confirmation-ui";
import type { DatabaseTransferPlan } from "@jini-ai/db/tools";

// The reasons Jini's table catalog gives; only the secret one is worded as "Logins and saved keys".
const SECRET_REASON = "tables holding passwords, keys or sign-in tokens are not copied";
const DERIVED_REASON = "search indexes are rebuilt from the content, not copied";

function plan(overrides: Partial<DatabaseTransferPlan> = {}): DatabaseTransferPlan {
  return { planId: "plan", workspaceId: "ws", principalId: "owner", expiresAtMs: 10_000, connectionString: "postgres://user:SECRET@db.example/catalog", destination: { host: "db.example", port: "5432", database: "catalog", user: "user" }, snapshot: Buffer.from("SECRET SNAPSHOT"), snapshotAt: "snapshot-one", site: "site", schema: "tovu_site", replaces: null, tableCount: 1, rowCount: 1, leftOut: [{ table: "users", rows: 2, reason: SECRET_REASON }, { table: "keys", rows: 5, reason: SECRET_REASON }, { table: "post_search", rows: 1, reason: DERIVED_REASON }], ...overrides };
}

test("first-copy card pluralizes counts and sums every left-out table without exposing secrets", async () => {
  const ui = await renderHumanApproval({ spec: describeTransferApproval({ plan: plan() }), exchangeId: "ex" });
  assert.equal(ui.resource.uri, "ui://tovu/database-transfer-run/ex");
  assert.equal(ui.resource._meta?.[MCP_UI_EXPIRES_AT_META_KEY], 1_300_000);
  assert.match(ui.resource.text, /<dt>Destination<\/dt><dd>catalog on db\.example<\/dd>/);
  assert.match(ui.resource.text, /<dt>Copies<\/dt><dd>1 table, 1 row, as of snapshot-one<\/dd>/);
  assert.match(ui.resource.text, /<dt>Replaces<\/dt><dd>Nothing\. This is the first copy\.<\/dd>/);
  // A value over 80 characters is wrapped in the card's line-keeping span; this one lists two reasons, so it is.
  assert.match(ui.resource.text, /<dt>Left out<\/dt><dd><span class="mcpui-detail-text" style="white-space:pre-wrap">Logins and saved keys \(7 rows\); 1 row \(search indexes are rebuilt from the content, not copied\)\. Photos and files stay where they are\.<\/span><\/dd>/);
  assert.doesNotMatch(ui.resource.text, /SECRET|postgres:\/\//);
  const match = ui.resource.text.match(/var PLAN = (.+);/);
  assert.ok(match);
  assert.deepEqual(JSON.parse(match[1]), {
    confirm: { toolName: "database_transfer_run", params: { __exchangeId: "ex", decision: "confirm" } },
    cancel: { toolName: "database_transfer_run", params: { __exchangeId: "ex", decision: "cancel" } },
  });
});

test("replacement card names the previous snapshot and formats large counts", async () => {
  // F6.2/F4.3: the warning branch must run; invalid dates deliberately take the literal fallback.
  const ui = await renderHumanApproval({ spec: describeTransferApproval({ plan: plan({ replaces: "previous-snapshot", tableCount: 12, rowCount: 1234, leftOut: [{ table: "keys", rows: 1, reason: SECRET_REASON }] }) }), exchangeId: "replacement" });
  assert.match(ui.resource.text, /<dt>Copies<\/dt><dd>12 tables, 1,234 rows, as of snapshot-one<\/dd>/);
  assert.match(ui.resource.text, /<dt>Replaces<\/dt><dd>The earlier copy from previous-snapshot<\/dd>/);
  assert.match(ui.resource.text, /The earlier copy from previous-snapshot is replaced once this copy has been checked\./);
  assert.match(ui.resource.text, /Logins and saved keys \(1 row\)/);
});

test("snapshot time uses English formatting in an explicitly pinned timezone and preserves invalid input", (t) => {
  const prior = process.env.TZ;
  process.env.TZ = "UTC";
  t.after(async () => { if (prior === undefined) delete process.env.TZ; else process.env.TZ = prior; });
  assert.equal(formatSnapshotTime({ iso: "2026-09-27T15:41:00Z" }), "Sep 27, 3:41 PM UTC");
  assert.equal(formatSnapshotTime({ iso: "not-a-date" }), "not-a-date");
});

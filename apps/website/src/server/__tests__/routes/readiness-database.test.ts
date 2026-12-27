/** @file `/readyz` notices a database that cannot be read, and does not give up on one that is only slow. */
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import { createDatabaseProbe } from "../../inbound/public-http/routes/ops/database-probe.js";
import { createApp, createRouteDeps } from "../../runtime/composition/app.js";
import { setReadinessSnapshot } from "../../runtime/lifecycle/readiness-state.js";
import { startTestServer } from "../helpers/http-test-server.js";

test("/readyz 503s with a reason code and no detail when the database cannot be read", async (t) => {
  setReadinessSnapshot({ ok: true, modules: [] });
  const deps = createRouteDeps();
  const baseUrl = await startTestServer(createApp(deps), t);
  // Broken only after the app is built: a database that failed while the site was running.
  deps.workspaceRepo.findById = async () => { throw new Error("disk image is malformed at /private/content.db"); };
  t.mock.method(console, "error", () => {});

  const res = await fetch(`${baseUrl}/readyz`);
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { ready: false, failures: [{ name: "database", reasonCode: "database_unreadable" }] });
});

test("one late read stays ready; a read still unanswered much later does not", async () => {
  let clock = 0;
  let reads = 0;
  let answer = () => {};
  const readable = createDatabaseProbe(
    { read: () => { reads += 1; return new Promise<void>((resolve) => { answer = resolve; }); } },
    { waitMs: 5, stuckMs: 100, now: () => clock },
  );

  assert.deepEqual(await Promise.all([readable(), readable()]), [true, true]);
  clock = 100;
  assert.equal(await readable(), false);
  assert.equal(reads, 1, "a hung database is not piled onto");

  answer();
  await new Promise((resolve) => setImmediate(resolve));
  const next = readable();
  await Promise.resolve();
  answer();
  assert.equal(await next, true, "it recovers with the next read");
  assert.equal(reads, 2);
});

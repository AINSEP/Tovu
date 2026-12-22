import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createTracker } from "@jini-ai/diagnostics/observability/node";
import { createNoopObservabilityPort, type ErrorReport } from "@jini-ai/core/contracts/observability";
import { createApp, createRouteDeps } from "../../runtime/composition/app.js";
import { createTovuErrorReporter } from "../../runtime/composition/error-reporter.js";
import { ensureToolExecToken } from "#src/assistant/daemon-access";
import { startSiteDaemonListener } from "../../runtime/boot/site-daemon-listener.js";
import { NO_THEME_ID } from "#src/contracts/core/theme-ids";
import { loginAsOwner, startTestServer } from "../helpers/http-test-server.js";

const CANARY = "private-presentation-diagnostic";
const ID = /ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}/;

async function fixture(t: TestContext, configure?: (deps: ReturnType<typeof createRouteDeps>) => void) {
  const deps = createRouteDeps();
  await deps.identityReady;
  await deps.presentationRepo.save({ workspaceId: deps.workspaceId, activeThemeId: NO_THEME_ID, updatedAt: deps.clock.nowIso() });
  configure?.(deps);
  const reports: ErrorReport[] = [];
  const records: unknown[] = [];
  const observability = { ...createNoopObservabilityPort({}), reportError: (report: ErrorReport) => { reports.push(report); } };
  deps.observability = observability;
  deps.tracker = createTracker({ observability });
  const reporter = createTovuErrorReporter({
    clock: deps.clock, tracker: deps.tracker, versions: { app: "test", jini: "test" },
    logger: { warn: () => {}, error: (...args: unknown[]) => { records.push(args); } },
  });
  const app = createApp(deps, { errorReporter: reporter });
  const base = await startTestServer(app, t);
  return { deps, base, app, records, reports };
}

test("home, slug and member rendering faults return the recorded reference in safe visitor HTML", async t => {
  const { deps, base, records, reports } = await fixture(t);
  const missing = await fetch(base + "/page-that-is-not-published");
  assert.equal(missing.status, 404);
  await missing.text();
  const signedOut = await fetch(base + "/account", { redirect: "manual" });
  assert.equal(signedOut.status, 303);
  assert.equal(signedOut.headers.get("location"), "/signin#redirect=%2Faccount");
  assert.equal(reports.length, 0);
  assert.equal(records.length, 0);

  const getEffective = deps.getEffective;
  // Fail inside the renderers so presentation middleware can still select the theme.
  const readSetting: typeof getEffective = async (input, options) => {
    if (input.namespace === "site.assistant" && input.key === "widget") throw new Error(CANARY);
    return getEffective(input, options);
  };
  t.mock.method(deps, "getEffective", readSetting);
  const cases = [["/", "public.home.render"], ["/private-slug-canary", "public.slug.render"], ["/signin", "public.member.render"]] as const;
  for (const [index, [url, operation]] of cases.entries()) {
    const response = await fetch(base + url);
    const wire = await response.text();
    assert.equal(response.status, 500);
    assert.match(response.headers.get("content-type") ?? "", /^text\/html/);
    assert.match(wire, /Reload this page/);
    assert.doesNotMatch(wire, new RegExp(CANARY));
    const id = wire.match(ID)?.[0];
    assert.ok(id);
    assert.equal(records.length, index + 1);
    assert.equal(reports.length, index + 1);
    const report = reports[index];
    assert.equal(report?.context.operation, operation);
    assert.equal(report?.context.attributes?.incidentId, id);
    assert.ok(JSON.stringify(records[index]).includes(id));
    assert.doesNotMatch(JSON.stringify(report?.context), /private-slug-canary/);
  }
});

test("the real authenticated admin parser refuses malformed JSON before updating presentation", async t => {
  const { deps, base, reports, records } = await fixture(t);
  const cookie = await loginAsOwner(base);
  const before = await deps.presentationRepo.findByWorkspaceId({ workspaceId: deps.workspaceId });
  const url = `${base}/api/admin/v1/workspaces/${deps.workspaceId}/presentation`;
  const response = await fetch(url, {
    method: "PATCH", body: '{"activeThemeId":', headers: { cookie, origin: base, "content-type": "application/json" },
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { code: "INVALID_JSON", message: "The request body must contain valid JSON." });
  assert.deepEqual(await deps.presentationRepo.findByWorkspaceId({ workspaceId: deps.workspaceId }), before);
  const oversized = await fetch(base + "/api/admin/v1/telemetry", {
    method: "POST", headers: { cookie, origin: base, "content-type": "application/json" },
    body: JSON.stringify({ padding: "x".repeat(16 * 1024) }),
  });
  assert.equal(oversized.status, 413);
  assert.deepEqual(await oversized.json(), { error: "Request body is too large.", code: "PAYLOAD_TOO_LARGE" });
  assert.deepEqual(reports, []);
  assert.deepEqual(records, []);
});

test("escaped errors on real public and private mounts use their registered response families", async t => {
  let broken = false, rpcBroken = false;
  const { app, base, deps, records, reports } = await fixture(t, deps => {
    deps.publicPageSecurityHeaders = () => {
      if (broken) throw new Error(CANARY);
      return {};
    };
    const onSuccess = deps.getEffective;
    deps.getEffective = (input, options) => {
      if (rpcBroken && input.namespace === "core.interface") return Promise.reject(new Error(CANARY));
      return onSuccess(input, options);
    };
  });
  const privateListener = await startSiteDaemonListener({ publicOrigin: "http://site.example", handler: app });
  t.after(privateListener.close);
  const token = ensureToolExecToken({}, {});
  const rpc = `${privateListener.origin}/internal/agent-daemon-core`;
  // JSON content type: the local-access policy answers any other local write 415 before the token check.
  const noToken = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
  assert.equal(noToken.status, 401);
  await noToken.text();
  assert.equal((await fetch(base + "/healthz")).status, 200);
  assert.equal(reports.length, 0);

  broken = true;
  const visitor = await fetch(base + "/");
  const api = await fetch(base + "/api/search?q=visitor");
  broken = false;
  rpcBroken = true;
  const privateFailure = await fetch(rpc, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ operation: "getEffective", input: { namespace: "core.interface", key: "fixture", scopeContext: { workspaceId: deps.workspaceId } } }) });
  for (const answer of [visitor, api, privateFailure]) {
    assert.equal(answer.status, 500);
    const wire = await answer.text();
    const id = wire.match(ID)?.[0];
    assert.ok(id);
    assert.doesNotMatch(wire, new RegExp(CANARY));
    assert.ok(records.some(record => JSON.stringify(record).includes(id)));
    assert.equal(reports.filter(report => report.context.attributes?.incidentId === id).length, 1);
    if (answer.url.endsWith("/")) {
      assert.match(answer.headers.get("content-type") ?? "", /^text\/html/);
      assert.match(wire, /Reload this page/);
    } else {
      assert.match(answer.headers.get("content-type") ?? "", /^application\/json/);
      assert.equal(JSON.parse(wire).action, "Try again. If the problem continues, report this error ID.");
    }
  }
  assert.equal(records.length, 3);
  assert.equal(reports.length, 3);
});

test("canonical and mixed-case admin mounts close a broken session lookup with the same envelope", async t => {
  const { deps, base, records, reports } = await fixture(t);
  const cookie = await loginAsOwner(base);
  const pathFor = (prefix: string) => `${base}${prefix}/v1/workspaces/${deps.workspaceId}/presentation`;
  assert.equal((await fetch(pathFor("/api/admin"), { headers: { cookie } })).status, 200);
  t.mock.method(deps.sessionRepo, "findByTokenHash", async () => { throw Object.assign(new Error(CANARY), { status: 400 }); });
  for (const prefix of ["/api/admin", "/API/AdMiN"]) {
    const response = await fetch(pathFor(prefix), { headers: { cookie } });
    const wire = await response.text();
    const body = JSON.parse(wire);
    assert.equal(response.status, 500);
    assert.equal(body.code, "INTERNAL_ERROR");
    assert.match(body.error, ID);
    assert.equal(body.errorId, reports.at(-1)?.context.attributes?.incidentId);
    assert.ok(JSON.stringify(records.at(-1)).includes(body.errorId));
    assert.doesNotMatch(wire, new RegExp(CANARY));
  }
  assert.equal(records.length, 2);
  assert.equal(reports.length, 2);
});

test("storefront grid and detail reuse their recorded incident reference", async t => {
  const { portFake } = await import("../helpers/port-fake.js");
  let broken = false;
  const { base, records, reports } = await fixture(t, deps => {
    deps.commerce = portFake<NonNullable<typeof deps.commerce>>({
      storefrontStatus: async () => ({ active: true, ready: true, reason: null }),
      toolRegistrations: () => [],
    });
    deps.commerceCatalog = {
      listProducts: async () => { if (broken) throw new Error(CANARY); return []; },
      findProduct: async () => { if (broken) throw new Error(CANARY); return null; },
    };
  });
  assert.equal((await fetch(base + "/products/item")).status, 404);
  assert.equal(reports.length, 0);
  broken = true;
  for (const [path, copy] of [["/products", /product catalog could not be loaded/], ["/products/item", /This product could not be loaded/]] as const) {
    const answer = await fetch(base + path);
    const wire = await answer.text();
    assert.equal(answer.status, 500);
    assert.match(wire, copy);
    assert.match(wire, /Reload this page/);
    assert.doesNotMatch(wire, new RegExp(CANARY));
    assert.equal(wire.match(ID)?.[0], reports.at(-1)?.context.attributes?.incidentId);
    assert.ok(JSON.stringify(records.at(-1)).includes(wire.match(ID)![0]));
  }
  assert.equal(reports.length, 2);
  assert.equal(records.length, 2);
});

test("the mounted multipart intake preserves its size refusal without recording an incident", async t => {
  const { base, reports, records } = await fixture(t);
  const response = await fetch(base + "/forms/no-form/submit", {
    method: "POST", headers: { "content-type": "multipart/form-data; boundary=batch-one" },
    body: Buffer.alloc(12 * 1024 * 1024 + 1),
  });
  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), { error: "Request body is too large.", code: "PAYLOAD_TOO_LARGE" });
  assert.deepEqual(reports, []);
  assert.deepEqual(records, []);
});

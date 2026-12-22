import type { BoundFailurePorts } from "#src/server/inbound/shared/admin-failure";
import { dispatchMountedAdminError } from "#src/server/__tests__/helpers/mounted-admin-error";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { dispatchJsonRequest } from "#src/server/__tests__/helpers/in-process-http";
import { createTempSiteLayoutFixture } from "#src/__tests__/fixtures/site-layout-context";
import { registerSkillsListRoute } from "#src/server/runtime/composition/modules/skills";
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import express from "express";
import type { RouteDeps } from "#src/server/routes/types";
import { registerAdminSiteImportRoutes } from "#src/server/runtime/composition/http-app/mount-admin-system";
import { registerAdminRecoveryRestoreRoutes } from "#src/server/runtime/composition/modules/recovery-restore";
import { SiteShareRefusal } from "@jini-ai/devops/backup/site/share-refusal";
import { widgetErrorToResponse } from "../widgets.js";
import { recordingComposedReporter } from "#src/server/__tests__/helpers/composed-reporter-probe";
import { createTovuErrorReporter } from "#src/server/runtime/composition/error-reporter";
import { sendAdminFailure } from "#src/server/inbound/shared/admin-failure";

function fixture(error: unknown, tracked: unknown[], { recorded = recordingComposedReporter() } = {}) {
  const routeErrors = { ...createRouteIncidentReporter().errors, reporter: recorded.reporter };
  const app = express();
  const tracker = { error: (...args: unknown[]) => tracked.push(args) };
  app.use((req, res, next) => {
    res.locals.principal = { id: "owner" }; res.locals.authCredentialKind = "session"; res.locals.failureReporter = recorded.reporter;
    res.locals.adminFailureTracker = tracker;
    req.body = req.path.includes("site-imports") ? { uploadId: "00000000-0000-0000-0000-000000000000" } : { restorePointId: "rp" };
    next();
  });
  const fail = async () => { throw error; };
  const deps = { workspaceId: "ws", tracker, authorize: async () => ({ allowed: true }),
    siteImportBackend: { importBackup: fail, list: fail, listPage: fail, upload: fail, get: () => { throw error; }, completeOwner: fail },
    dbOps: { getCapabilities: fail }, gatedMutations: { gatewayDeps: { authorizeInstance: fail } },
  } as unknown as RouteDeps;
  registerAdminSiteImportRoutes({ errors: routeErrors, app, deps });
  registerAdminRecoveryRestoreRoutes({ errors: routeErrors, app, deps });
  return app;
}

for (const url of ["/api/admin/v1/workspaces/ws/site-imports", "/api/admin/v1/recovery/restore/plan"]) {
  test(`${url}: unexpected exceptions are private, redacted and correlated`, async t => {
    const recorded = recordingComposedReporter();
    const secret = "ghp_" + "x".repeat(36), tracked: unknown[] = [], logs = recorded.records;
    
    const response = await dispatchJsonRequest(fixture(new Error(`disk /private/site.db unavailable ${secret}`), tracked, { recorded }), "POST", url);
    const body = response.body as Record<string, string>;
    assert.equal(response.status, 500);
    assert.equal(typeof body.errorId, "string");
    assert.match(body.message ?? body.error, new RegExp(body.errorId));
    assert.equal(JSON.stringify(body).includes("/private/site.db"), false);
    assert.equal(logs.length, 1);
    assert.match(JSON.stringify(logs), /disk \/private\/site.db unavailable/);
    assert.equal(JSON.stringify(logs).includes(secret), false);
    assert.equal(recorded.reports.length, 1);
    assert.match(String(recorded.reports[0]?.[0].error.message), /disk/);
    assert.equal(String(recorded.reports[0]?.[0].error.message).includes(secret), false);
    assert.ok(JSON.stringify(logs).includes(body.errorId));
    assert.ok(JSON.stringify(recorded.reports).includes(body.errorId));
  });
}

test("import expected refusals keep their diagnosis without reporting an incident", async t => {
  const logs: unknown[][] = [], tracked: unknown[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => logs.push(args));
  const response = await dispatchJsonRequest(fixture(new SiteShareRefusal({ code: "NOT_FOUND", message: "Upload expired." }), tracked), "POST", "/api/admin/v1/workspaces/ws/site-imports");
  const body = response.body as Record<string, string>;
  assert.equal(response.status, 404);
  // The import boundary now identifies the failed stage while retaining the safe refusal.
  assert.deepEqual(body, { code: "NOT_FOUND", message: "Archive verification failed: Upload expired." });
  assert.deepEqual(logs, []); assert.deepEqual(tracked, []);
});

// Wire replacement for the deleted `sendRecoveryError` unit test (the mapping moved into the Jini
// restore spec): a gateway *Result* error (INTERNAL_ERROR, not a throw) answers the same private,
// correlated envelope as a thrown exception.
test("restore gateway Result errors have the same private diagnostic envelope as thrown exceptions", async t => {
  const recorded = recordingComposedReporter();
  const routeErrors = { ...createRouteIncidentReporter().errors, reporter: recorded.reporter };
  const secret = "ghp_" + "x".repeat(36), logs: unknown[][] = [], tracked: unknown[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => logs.push(args));
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    res.locals.principal = { id: "owner" }; res.locals.authCredentialKind = "session"; res.locals.failureReporter = recorded.reporter;
    res.locals.adminFailureTracker = { error: (value: unknown) => tracked.push(value) };
    req.body = { restorePointId: "rp" };
    next();
  });
  // The capability probe answers, so the failure surfaces from the gateway as a `Result` error.
  const deps = { workspaceId: "ws", authorize: async () => ({ allowed: true }),
    dbOps: { getCapabilities: async () => ({ restorePoint: { costClass: "cheap", kind: "snapshot" } }) },
    gatedMutations: { gatewayDeps: { authorizeInstance: async () => { throw new Error(`database failed ${secret}`); } } },
  } as unknown as RouteDeps;
  registerAdminRecoveryRestoreRoutes({ errors: routeErrors, app, deps });
  const response = await dispatchJsonRequest(app, "POST", "/api/admin/v1/recovery/restore/plan");
  const body = response.body as Record<string, string>;
  assert.equal(response.status, 500);
  assert.equal(typeof body.errorId, "string");
  assert.ok(body.error.includes(body.errorId));
  assert.equal(body.error.includes(secret), false);
  assert.equal(recorded.records.length, 1); assert.equal(recorded.reports.length, 1);
  assert.equal(JSON.stringify(recorded.records).includes(secret), false);
});

test("the recorded duplicate-skill-name refusal remains actionable while unexpected discovery errors stay private", async t => {
  const recorded = recordingComposedReporter();
  const routeErrors = { ...createRouteIncidentReporter().errors, reporter: recorded.reporter };
  const site = createTempSiteLayoutFixture({});
  t.after(site.cleanup);
  const root = site.deps.skillLayout.forWorkspace({ workspaceId: "workspace-local" }).root;
  for (const name of ["first", "second"]) {
    const dir = path.join(root, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "SKILL.md"), "---\nname: duplicate\ndescription: A test skill.\n---\nGuidance.\n");
  }
  const logs: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => logs.push(args));
  const app = express();
  app.use((_req, res, next) => { res.locals.principal = { id: "owner" }; next(); });
  registerSkillsListRoute({ errors: routeErrors, app, deps: { ...site.deps, workspaceId: "workspace-local", authorize: async () => ({ allowed: true, reason: "test" }) } });
  const response = await dispatchJsonRequest(app, "GET", "/api/admin/v1/workspaces/workspace-local/skills");
  const body = response.body as Record<string, string>;
  assert.equal(response.status, 500);
  assert.equal(body.code, "INTERNAL_ERROR");
  // Jini 0.7.43 answers with a fixed actionable sentence plus the incident's reference; the folder names
  // and the clashing tool id go to that one host record, never the answer.
  const answer = /^Could not list skills\. Check for duplicate names in the installed skills\. \(error (ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4})\)$/.exec(body.error ?? "");
  assert.ok(answer, body.error);
  assert.doesNotMatch(body.error ?? "", /first|second|skill_duplicate/);
  assert.equal(recorded.records.length, 1);
  const record = JSON.stringify(recorded.records);
  assert.ok(record.includes(answer[1] ?? "-"), "the answer's reference names the recorded incident");
  assert.match(record, /'duplicate' is declared by more than one installed skill folder/);
  assert.deepEqual(logs, []);
});

for (const broken of ["logger", "tracker"]) {
  test(`a failing ${broken} cannot suppress the private 500 or prevent the other diagnostic sink`, t => {
    let logged = 0, tracked = 0, status = 0, body: any;
    const logger = { warn: () => {}, error: () => { logged++; if (broken === "logger") throw new Error("logger unavailable"); } };
    const tracker = { error: () => { tracked++; if (broken === "tracker") throw new Error("tracker unavailable"); } };
    const res = { status: (value: number) => { status = value; return { json: (value: unknown) => { body = value; } }; } };
    const reporter = createTovuErrorReporter({ logger, tracker, clock: { nowMs: () => 0 }, versions: { app: "1", jini: "1" } });
    sendAdminFailure({ res, reporter, error: new Error("private path") });
    assert.equal(status, 500);
    assert.equal(typeof body.errorId, "string");
    assert.equal(body.error, `The request could not be completed. Check the result before repeating this operation. Copy details and report this problem. (error ${body.errorId})`);
    assert.equal(logged, 1); assert.equal(tracked, 1);
  });
}

for (const [name, map] of Object.entries({
  widgets: ({ err }: { err: unknown }, options: BoundFailurePorts) => widgetErrorToResponse({ err }, options),
  publishing: ({ err }: { err: unknown }, options: BoundFailurePorts) => dispatchMountedAdminError({ surface: "import", error: err }, options),
  peers: ({ err }: { err: unknown }, options: BoundFailurePorts) => dispatchMountedAdminError({ surface: "peers", error: err }, options),
  installation: ({ err }: { err: unknown }, options: BoundFailurePorts) => dispatchMountedAdminError({ surface: "installation", error: err }, options),
})) {
  test(`${name}: the mapping fallback reports Error and non-Error exceptions without leaking details`, async t => {
    const secret = "ghp_" + "x".repeat(36);
    const logs: unknown[][] = [];
    const { reporter, records, reports: tracked } = recordingComposedReporter();
    t.mock.method(console, "error", (...args: unknown[]) => logs.push(args));
    for (const error of [new Error(`private ${secret}`), `private ${secret}`, null]) {
      const failure = await map({ err: error }, { reporter });
      const body = failure.body as Record<string, unknown>;
      assert.equal(failure.status, 500);
      assert.equal(body.code, "INTERNAL_ERROR");
      assert.match(String(body.errorId), /^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/);
      const message = name === "publishing"
        ? "The content import could not finish. Check import history for content already applied before trying again. Copy details and report this problem."
        : name === "peers"
          ? "Publishing preparation could not be completed. Check publishing history before preparing another push. Copy details and report this problem."
          : `The ${name === "installation" ? "agent plugin" : "widget"} operation could not be completed. Check the result before repeating this operation. Copy details and report this problem.`;
      assert.equal(body.error, `${message} (error ${body.errorId})`);
      assert.equal((body.details as any).failure.errorId, body.errorId);
      assert.equal((body.details as any).failure.cause, "The error ID identifies the server report.");
      assert.equal(JSON.stringify(body).includes(secret), false);
      assert.ok(JSON.stringify(records.at(-1)).includes(String(body.errorId)));
      assert.ok(JSON.stringify(tracked.at(-1)).includes(String(body.errorId)));
      assert.equal(JSON.stringify(records).includes(secret), false);
      assert.equal(String(tracked.at(-1)![0].error.message).includes(secret), false);
    }
    assert.equal(records.length, 3); assert.equal(tracked.length, 3); assert.equal(logs.length, 0);
  });
}

function isDirect500(node: ts.Node, source: ts.SourceFile): boolean {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false;
  return node.expression.name.text === "status" && node.arguments[0]?.getText(source) === "500";
}

function isExpectedRefusal(node: ts.Node, source: ts.SourceFile): boolean {
  let ancestor = node.parent;
  while (ancestor && !ts.isIfStatement(ancestor) && !ts.isFunctionLike(ancestor)) ancestor = ancestor.parent;
  return !!ancestor && ts.isIfStatement(ancestor) && /^(?:err|error) instanceof (PluginLoadError|PublishTrustConnectError|ToolInputError)$/.test(ancestor.expression.getText(source));
}

/** Returned bodies catch mapping owners whose callers compute their HTTP status indirectly. */
function isUnreported500Body(node: ts.Node, source: ts.SourceFile): boolean {
  if (!ts.isObjectLiteralExpression(node)) return false;
  const properties = new Map(node.properties.filter(ts.isPropertyAssignment).map(p => [p.name.getText(source), p.initializer]));
  return properties.get("status")?.getText(source) === "500" && properties.has("body") && !properties.get("body")!.getText(source).includes("pluginHookFailedBody");
}

/** Pre-existing blanket Error-to-4xx catches whose producers still throw plain Error for refusals the
 * admin UI shows verbatim. Changing their status needs typed producer refusals first (open bug), so
 * they are listed here rather than turned into 500s right before a release. Do not add to this list. */
const KNOWN_BLANKET_REFUSAL_CATCHES = new Set(["routes/publish-content/backstop.ts", "routes/sites/sites-home.ts"]);

/** A blanket Error check cannot establish that an exception is safe to disclose as 4xx. */
function isUnclassifiedCatch(node: ts.Node, source: ts.SourceFile): boolean {
  if (!ts.isCatchClause(node)) return false;
  if (KNOWN_BLANKET_REFUSAL_CATCHES.has(path.relative(path.resolve("apps/website/src/server/inbound/admin-http"), source.fileName))) return false;
  const text = node.block.getText(source);
  return /instanceof Error\s*\?\s*\w+\.message/.test(text) && !text.includes("sendAdminFailure") && !text.includes("adminFailureResponse");
}

test("class guard: admin route error mappings send unexpected 500s through the shared diagnostic handler", () => {
  const root = path.resolve("apps/website/src/server/inbound/admin-http");
  const violations: string[] = [];
  for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".ts") || entry.name.includes(".test.") || entry.parentPath.includes("__tests__")) continue;
    const file = path.join(entry.parentPath, entry.name);
    if (!/\/(routes|http)\//.test(file) || file.endsWith("plugin-hook-error.ts")) continue;
    const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node) => {
      if ((isDirect500(node, source) && !isExpectedRefusal(node, source)) || isUnreported500Body(node, source) || isUnclassifiedCatch(node, source)) {
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        violations.push(`${path.relative(root, file)}:${line}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  assert.deepEqual(violations, [], "Unexpected failures must use the shared handler (typed refusals remain local).\n" + violations.join("\n"));
});

for (const signedIn of [false, true]) {
  test(`peers: the mounted push failure discloses copyable details only with a signed-in person (${signedIn})`, async () => {
    const { reporter } = recordingComposedReporter();
    const { status, body } = await dispatchMountedAdminError({ surface: "peers", error: new Error("private peer cause"), signedIn }, { reporter });
    assert.equal(status, 500);
    assert.equal("details" in body, signedIn);
    assert.doesNotMatch(JSON.stringify(body), /private peer cause/);
    if (signedIn) {
      assert.equal(body.details.failure.errorId, body.errorId);
      assert.match(body.error, /Copy details and report this problem\. \(error ERR-/);
    } else {
      assert.match(body.error, /Report this error ID\. \(error ERR-/);
      assert.doesNotMatch(JSON.stringify(body), /Copy details/);
    }
  });
}

test("peers: the mounted GET failure names the registered method and route", async () => {
  const { reporter } = recordingComposedReporter();
  const { status, body } = await dispatchMountedAdminError({ surface: "peers", error: new Error("private peer cause"), method: "GET", path: "publish-content/peers" }, { reporter });
  assert.equal(status, 500);
  assert.match(body.error, /^The publishing destinations could not be loaded\. /);
  assert.doesNotMatch(JSON.stringify(body), /private peer cause/);
});

test("peers: pull uses the composed reporter and keeps the backend failure private", async () => {
  const { reporter, records, reports } = recordingComposedReporter();
  const { status, body } = await dispatchMountedAdminError({ surface: "peers", error: new Error("private peer cause"), path: "publish-content/peers/peer/pull" }, { reporter });
  assert.equal(status, 500);
  assert.equal(body.details.failure.errorId, body.errorId);
  assert.doesNotMatch(JSON.stringify(body), /private peer cause/);
  assert.equal(records.length, 1);
  assert.equal(reports.length, 1);
});

test("the direct-500 guard exempts only the three typed refusals in their own if branch", () => {
  for (const [code, expected] of [
    ["res.status(500).json({ error: 'private' });", false],
    ["function handler() { res.status(500); }", false],
    ["if (err instanceof PluginLoadError) { res.status(500); }", true],
    ["if (error instanceof PublishTrustConnectError) { res.status(500); }", true],
    ["if (err instanceof ToolInputError) { res.status(500); }", true],
    ["if (err instanceof Error) { res.status(500); }", false],
    ["if (err instanceof PluginLoadError) { function nested() { res.status(500); } }", false],
  ] as const) {
    const source = ts.createSourceFile("routes/probe.ts", code, ts.ScriptTarget.Latest, true);
    const exemptions: boolean[] = [];
    const visit = (node: ts.Node) => {
      if (isDirect500(node, source)) exemptions.push(isExpectedRefusal(node, source));
      ts.forEachChild(node, visit);
    };
    visit(source);
    assert.deepEqual(exemptions, [expected], code);
  }
});

test("the returned-500 guard rejects raw failures but permits classified hook envelopes", () => {
  for (const [code, expected] of [
    ["({ status: 500, body: { error: 'private' } })", true],
    ["({ status: 400, body: { error: 'invalid' } })", false],
    ["({ status: 500 })", false],
    ["({ status: 500, body: pluginHookFailedBody(error) })", false],
    ["({ ...reply })", false],
  ] as const) {
    const source = ts.createSourceFile("http/probe.ts", code, ts.ScriptTarget.Latest, true);
    const violations: boolean[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isObjectLiteralExpression(node)) violations.push(isUnreported500Body(node, source));
      ts.forEachChild(node, visit);
    };
    visit(source);
    assert.equal(violations[0], expected, code);
  }
});

import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import express from "express";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";

const approvalModule = await import("#src/assistant/admin-ag-ui-approvals");
type ApprovalInput = Parameters<typeof approvalModule.createAdminAgUiApprovals>[0];
const registries: Array<{ input: ApprovalInput; approvals: ReturnType<typeof approvalModule.createAdminAgUiApprovals>; answers: unknown[] }> = [];
mock.module("#src/assistant/admin-ag-ui-approvals", { namedExports: { ...approvalModule,
  createAdminAgUiApprovals: (input: ApprovalInput) => {
    const answers: unknown[] = [];
    const approvals = approvalModule.createAdminAgUiApprovals({ ...input,
      answerExchange: async request => { answers.push(request); return true; },
    });
    registries.push({ input, approvals, answers });
    return approvals;
  },
} });
const { createRouteDeps } = await import("../../app.js");
const { mountAssistant } = await import("../mount-assistant.js");

test("assistant mount uses the site's current clock and abandons parked approvals on its registered shutdown", async t => {
  registries.length = 0;
  const deps = createRouteDeps();
  deps.adminAssistantEnabled = false;
  let now = 100;
  deps.clock = { ...deps.clock, nowMs: () => now };
  const incidents = createRouteIncidentReporter();
  const shutdowns: Array<() => void | Promise<void>> = [];
  const work: Promise<void>[] = [];
  mountAssistant({ app: express(), routeDeps: deps, internalRouter: express.Router(), bootWorkByDeps: new WeakMap(),
    reporter: incidents.reporter, errors: incidents.errors }, {
    onShutdown: ({ shutdown }) => { shutdowns.push(shutdown); }, onBootWork: ({ work: pending }) => { work.push(pending); },
  });
  assert.equal(registries.length, 1);
  const { input, approvals, answers } = registries[0]!;
  t.after(() => approvals.shutdownAdminApprovals());
  await Promise.all(work);
  assert.equal(input.nowMs(), 100);
  now = 200;
  assert.equal(input.nowMs(), 200);
  const interruptId = approvals.parkAdminApproval({ owner: "owner", threadId: "thread", runId: "segment", daemonRunId: "daemon-run",
    card: { toolId: "posts.delete", exchangeId: "exchange", message: "Delete this post?" } });
  assert.equal(typeof interruptId, "string");
  assert.equal(shutdowns.length, 1);
  await shutdowns[0]!();
  assert.equal(await approvals.redeemAgUiApproval({ owner: "owner", input: {
    runId: "resume-segment", threadId: "thread", parentRunId: "segment", messages: [], state: {}, tools: [], context: [], forwardedProps: {},
    resume: [{ interruptId, status: "resolved", payload: "allow" }],
  } }), "expired");
  assert.deepEqual(answers, []);
});

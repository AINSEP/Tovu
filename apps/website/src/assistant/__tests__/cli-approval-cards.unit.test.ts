import assert from "node:assert/strict";
import test from "node:test";
import { createCliCardApprovals } from "../cli-approval-cards.js";

const PROPOSAL = { mode: "targets" as const, targets: [{ kind: "file" as const, requestedPath: "pages/old.html",
  realPath: "/site/pages/old.html", exists: true, source: { kind: "native" as const, tool: "Bash" } }] };
const call = { turnId: "run-1", signal: new AbortController().signal, workspaceRoot: "/site" };

function harness(ask: () => Promise<{ confirmed: true } | { confirmed: false; result: never }>, principalFor = () => ({ id: "owner", roles: ["owner"] })) {
  const events: string[] = [];
  const approvals = createCliCardApprovals({ newId: () => "card-1", principalFor,
    emit: ({ runId, data }) => { events.push(`${runId}:${data.type}:${(data as { id?: string; toolUseId?: string }).id ?? (data as { toolUseId?: string }).toolUseId}`); },
    ask: async ({ context, spec }) => { events.push(`ask:${context.principal.id}:${spec.toolId}`); return ask(); } });
  return { events, approve: () => approvals.nativeDeleteApproval.requestApproval(PROPOSAL, call) };
}

test("the card sits inside its own tool call, answered by the host's person", async () => {
  const h = harness(async () => ({ confirmed: true }));
  await h.approve();
  assert.deepEqual(h.events, ["run-1:tool_use:card-1", "ask:owner:native__delete", "run-1:tool_result:card-1"]);
});

test("a card that fails still closes its tool call", async () => {
  const h = harness(async () => { throw new Error("chat closed"); });
  await h.approve().catch(() => {});
  assert.equal(h.events.at(-1), "run-1:tool_result:card-1");
});

test("a run with nobody who may answer shows no card", async () => {
  const h = harness(async () => ({ confirmed: true }), () => { throw new Error("nobody"); });
  await h.approve().catch(() => {});
  assert.deepEqual(h.events, []);
});

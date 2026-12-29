/**
 * @file The desktop chat's approval cards (`desktop-cli-approvals.ts`): the executor gets both
 * approval ports, only the operator's answer for the card's own tool releases a held call, and every
 * other ending refuses. The executor is a fake that keeps the ports; lifecycle and event log are real.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createAgentExecutor, createInMemoryEventLog, createRunLifecycle } from "@jini-ai/daemon";
import { SURFACE_EXCHANGE_ID_PARAM } from "@jini-ai/daemon/surface-exchanges";
import { createSystemClock } from "@jini-ai/platform/system";

import { createDesktopCliApprovals } from "./desktop-cli-approvals.ts";

const PRINCIPAL = { id: "desktop-operator", roles: ["owner"] };
const PROPOSAL = { mode: "targets" as const, targets: [{ kind: "file" as const, requestedPath: "pages/old.html",
  realPath: "/site/pages/old.html", exists: true, source: { kind: "native" as const, tool: "Bash" } }] };
type Answer = { toolName: string; params: Record<string, unknown> };
const tick = () => new Promise((resolve) => setImmediate(resolve));

async function harness({ answerElsewhere }: { answerElsewhere?: (required: Answer) => Promise<unknown> } = {}) {
  const eventLog = createInMemoryEventLog({});
  const lifecycle = createRunLifecycle({ eventLog });
  const { run } = await lifecycle.start({ contextRef: "desktop-chat" }, {});
  let options: NonNullable<Parameters<typeof createAgentExecutor>[1]> = {};
  const approvals = createDesktopCliApprovals({ principal: PRINCIPAL, clock: createSystemClock() }, {
    ...(answerElsewhere ? { answerElsewhere } : {}),
    createExecutor: (_required, given = {}) => { options = given; return {} as never; },
  });
  approvals.makeAgentExecutor({ lifecycle } as never, { mcpServerName: "desktop" });
  async function agentData() {
    const replay = await eventLog.replay({ runId: run.id, afterCursor: null });
    assert.equal(replay.kind, "ok");
    return (replay.kind === "ok" ? replay.entries : []).filter((entry) => entry.event === "agent")
      .map((entry) => entry.data as Record<string, unknown>);
  }
  const askDelete = (controller = new AbortController()) => options.nativeDeleteApproval!.requestApproval(PROPOSAL,
    { turnId: run.id, signal: controller.signal, workspaceRoot: "/site" });
  async function card() {
    for (let turn = 0; turn < 100; turn += 1) {
      const surface = (await agentData()).find((data) => data.type === "mcp-ui") as unknown as
        { toolUseId: string; resource: { resource: { text?: string } } } | undefined;
      if (surface) {
        const html = surface.resource.resource.text ?? "";
        const exchangeId = html.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`))?.[1];
        assert.ok(exchangeId, "the card must carry its exchange id");
        return { exchangeId, html, toolUseId: surface.toolUseId };
      }
      await tick();
    }
    return assert.fail("no card was shown");
  }
  const click = async (decision: "confirm" | "cancel", toolName = "native__delete") => approvals.answerSurface(
    { toolName, params: { [SURFACE_EXCHANGE_ID_PARAM]: (await card()).exchangeId, decision } });
  return { approvals, options: () => options, agentData, askDelete, card, click };
}

test("the executor gets both approval ports beside the host's own options, and never the delete waiver", async () => {
  const h = await harness();
  assert.equal(h.options().mcpServerName, "desktop");
  assert.equal(typeof h.options().personalToolApproval?.approve, "function");
  assert.equal(typeof h.options().nativeDeleteApproval?.requestApproval, "function");
  assert.equal("allowDeleteWithoutApproval" in h.options(), false);
});

test("a native delete shows a card naming the file, and Confirm approves it", async () => {
  const h = await harness();
  const pending = h.askDelete();
  const card = await h.card();
  assert.ok(card.html.includes("/site/pages/old.html"), "the card names what will be deleted");
  assert.deepEqual(await h.click("confirm"), { delivered: true });
  assert.deepEqual(await pending, { approved: true });
  const rows = await h.agentData();
  assert.deepEqual(rows.map((row) => row.type), ["tool_use", "mcp-ui", "tool_result"]);
  assert.equal(rows[0]!.id, card.toolUseId);
  assert.equal(rows[2]!.toolUseId, card.toolUseId);
});

test("Cancel on the card refuses the delete", async () => {
  const h = await harness();
  const pending = h.askDelete();
  await h.click("cancel");
  assert.equal((await pending).approved, false);
});

test("a stopped turn refuses the delete and its card can no longer be answered", async () => {
  const h = await harness();
  const controller = new AbortController();
  const pending = h.askDelete(controller);
  await h.card();
  controller.abort();
  assert.equal((await pending).approved, false);
  await assert.rejects(h.click("confirm"), { message: "Unknown or expired approval" });
});

test("an answer naming another tool is refused and leaves the card waiting", async () => {
  const h = await harness();
  const pending = h.askDelete();
  await assert.rejects(h.click("confirm", "mcp__mail__send"), { message: "Unknown or expired approval" });
  await h.click("cancel");
  assert.equal((await pending).approved, false);
});

test("an answer for a card this chat does not own goes to the site's cards", async () => {
  const forwarded: Answer[] = [];
  const h = await harness({ answerElsewhere: async (input) => { forwarded.push(input); return "site reply"; } });
  const input = { toolName: "content.write", params: { [SURFACE_EXCHANGE_ID_PARAM]: "site-exchange", decision: "confirm" } };
  assert.equal(await h.approvals.answerSurface(input), "site reply");
  assert.deepEqual(forwarded, [input]);
});

test("without site cards an unknown or malformed answer is refused", async () => {
  const h = await harness();
  await assert.rejects(h.approvals.answerSurface({ toolName: "native__delete", params: { [SURFACE_EXCHANGE_ID_PARAM]: "none" } }),
    { message: "Unknown or expired approval" });
  await assert.rejects(h.approvals.answerSurface({ toolName: "native__delete" } as never), { message: "Unknown or expired approval" });
});

// @unrun: T07 edit-only dispatch; execute with authenticated CLIs in cloud.
import { randomUUID } from "node:crypto";
import { test, expect, type FrameLocator, type Page, type Playwright } from "../support/bug-pin-fixtures.js";
import { createAdminChatDriver, type AdminChatDriver } from "../support/admin-chat-driver.js";
import { assistantJourneyApi, configureLocalCliJourney, journeyJson, selectLiveJourneyAgent, LIVE_ANSWER_TIMEOUT_MS,
  type AssistantJourneyApi } from "../support/assistant-journey-state.js";
import { waitForAgentDaemon } from "../support/bug-pin-daemon.js";

const POSTS = "/api/admin/v1/workspaces/workspace-local/posts";
const DELIVERY = "/api/admin/v1/mcp-ui/tool-calls";
const agentId = selectLiveJourneyAgent({ selection: process.env.TOVU_E2E_ASSISTANT_AGENT });
type Decision = "confirm" | "cancel";
interface PendingDelete { frame: FrameLocator; exchangeId: string }
interface PostSnapshots { target: unknown; bystander: unknown }

/** A real CLI must open this exchange; a browser route stub cannot satisfy this journey. */
async function openDelete({ page, chat, postId }: { page: Page; chat: AdminChatDriver; postId: string }, _optional = {}): Promise<PendingDelete> {
  const [started] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === "/api/runs" && response.request().method() === "POST"),
    chat.send({ text: `Call content_post_delete with id="${postId}" and kind="post" exactly once. Wait for the human's card decision. After cancellation do not retry or mutate anything else. After confirmation do not mutate anything else. Reply briefly.` }),
  ]);
  expect(started.status(), "the real daemon accepted the run").toBe(201);
  expect(started.request().postDataJSON().agentId, "the requested CLI handled this turn").toBe(agentId);
  const frame = page.frameLocator(`iframe[title^="ui://tovu/content-post-delete/${postId}/"]`);
  await expect(frame.locator('[data-mcpui-action="confirm"]')).toBeVisible({ timeout: LIVE_ANSWER_TIMEOUT_MS });
  // Read the production card's correlation handle. It is not an authorization token, and no
  // synthetic surface, exchange store, model response or tool implementation is substituted.
  const scripts = (await frame.locator("script").allTextContents()).join("\n");
  const ids = [...new Set([...scripts.matchAll(/"__exchangeId"\s*:\s*"([^"]+)"/g)].map(match => match[1]!))];
  expect(ids, "the real confirmation has one exchange handle").toHaveLength(1);
  return { frame, exchangeId: ids[0]! };
}

async function assertLiveRows({ api, postId, bystanderId, before }: {
  api: AssistantJourneyApi; postId: string; bystanderId: string; before: PostSnapshots;
}, _optional = {}) {
  expect(await journeyJson({ api, url: `${POSTS}/${postId}` }), "the target is unchanged before consent").toEqual(before.target);
  expect(await journeyJson({ api, url: `${POSTS}/${bystanderId}` }), "the unrelated post is unchanged").toEqual(before.bystander);
}

async function rejectForgedDeliveries({ api, page, playwright, pending, postId, bystanderId, before }: {
  api: AssistantJourneyApi; page: Page; playwright: Playwright; pending: PendingDelete;
  postId: string; bystanderId: string; before: PostSnapshots;
}, _optional = {}) {
  for (const [toolName, exchangeId, reason] of [
    ["content_post_delete", randomUUID(), "unknown-or-closed"],
    ["webhooks_delete_subscription", pending.exchangeId, "binding-mismatch"],
  ]) {
    const response = await api({ url: DELIVERY, method: "POST", data: { toolName, params: { __exchangeId: exchangeId, decision: "confirm" } } });
    expect(response.status, "a forged delivery must be refused").toBe(409);
    expect(JSON.parse(response.body).reason).toBe(reason);
    await assertLiveRows({ api, postId, bystanderId, before });
    await expect(pending.frame.locator('[data-mcpui-action="cancel"]')).toBeEnabled();
  }
  const anonymous = await playwright.request.newContext({ baseURL: new URL(page.url()).origin, storageState: { cookies: [], origins: [] } });
  try {
    const response = await anonymous.post(DELIVERY, { data: { toolName: "content_post_delete", params: { __exchangeId: pending.exchangeId, decision: "confirm" } } });
    expect(response.status(), "knowing an open handle does not replace an admin session").toBe(401);
  } finally { await anonymous.dispose(); }
  await assertLiveRows({ api, postId, bystanderId, before });
}

async function decideAndRejectReplay({ page, chat, api, pending, decision, postId, bystanderId, before }: {
  page: Page; chat: AdminChatDriver; api: AssistantJourneyApi; pending: PendingDelete; decision: Decision;
  postId: string; bystanderId: string; before: PostSnapshots;
}, _optional = {}) {
  const delivered = page.waitForResponse(response => {
    if (new URL(response.url()).pathname !== DELIVERY || response.request().method() !== "POST") return false;
    const body = response.request().postDataJSON();
    return body.toolName === "content_post_delete" && body.params?.__exchangeId === pending.exchangeId && body.params?.decision === decision;
  });
  await pending.frame.locator(`[data-mcpui-action="${decision}"]`).click();
  expect((await delivered).status(), "the genuine browser decision is accepted").toBe(202);
  await chat.waitForAnswer({ outcome: "succeeded" });
  const status = decision === "cancel" ? 200 : 404;
  expect((await api({ url: `${POSTS}/${postId}` })).status, "the persisted outcome matches the human decision").toBe(status);
  if (decision === "cancel") await assertLiveRows({ api, postId, bystanderId, before });
  for (const replayDecision of ["confirm", "cancel"]) {
    const replay = await api({ url: DELIVERY, method: "POST", data: {
      toolName: "content_post_delete", params: { __exchangeId: pending.exchangeId, decision: replayDecision, id: bystanderId },
    } });
    expect(replay.status, "a completed exchange cannot authorize another decision or target").toBe(409);
    expect(JSON.parse(replay.body).reason).toBe("unknown-or-closed");
    expect((await api({ url: `${POSTS}/${postId}` })).status).toBe(status);
    expect(await journeyJson({ api, url: `${POSTS}/${bystanderId}` })).toEqual(before.bystander);
    if (decision === "cancel") await assertLiveRows({ api, postId, bystanderId, before });
  }
  await expect(chat.ui.messageErrors).toHaveCount(0);
}

/** @live keeps these paid model calls outside default discovery. The existing cold pin-site
 * owner stops its entire process tree and deletes all SQLite rows/files even after failure. */
test.describe("live approval abuse across Local CLIs", { tag: ["@live", "@isolated-site"] }, () => {
  test.describe.configure({ timeout: 6 * 60_000 });
  for (const decision of ["cancel", "confirm"] as const) {
    test(`${agentId}: forged answers do not consume the card; ${decision} closes it against replay`, async ({ page, playwright, journeySite }) => {
      expect(journeySite.database).toBe("sqlite");
      expect(journeySite.runtime).toBe("local-cli");
      await waitForAgentDaemon();
      await page.goto("/admin/posts");
      const api = assistantJourneyApi({ page });
      const restore = await configureLocalCliJourney({ api, agentId });
      const chat = createAdminChatDriver({ page }, { answerTimeoutMs: LIVE_ANSWER_TIMEOUT_MS });
      let conversationId: string | undefined;
      try {
        const target = await journeyJson<{ post: { id: string } }>({ api, url: POSTS, method: "POST", status: 201, data: { title: `Approval target ${randomUUID()}` } });
        const bystander = await journeyJson<{ post: { id: string } }>({ api, url: POSTS, method: "POST", status: 201, data: { title: `Approval bystander ${randomUUID()}` } });
        const postId = target.post.id, bystanderId = bystander.post.id;
        const before = { target: await journeyJson({ api, url: `${POSTS}/${postId}` }),
          bystander: await journeyJson({ api, url: `${POSTS}/${bystanderId}` }) };
        await chat.open({ navigate: true });
        conversationId = await chat.newConversation();
        const pending = await openDelete({ page, chat, postId });
        await rejectForgedDeliveries({ api, page, playwright, pending, postId, bystanderId, before });
        await decideAndRejectReplay({ page, chat, api, pending, decision, postId, bystanderId, before });
      } finally {
        try {
          // Unmount before deleting so a late debounced browser save cannot recreate the chat.
          await page.goto("/api/assistant/chats");
          if (conversationId) await journeyJson({ api, url: `/api/assistant/chats/${encodeURIComponent(conversationId)}`, method: "DELETE", status: 204 });
        } finally { await restore(); }
      }
    });
  }
});

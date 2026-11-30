// @unrun: T07 round 2. Real decoding and real CLI comprehension require cloud execution.
import { randomBytes } from "node:crypto";
import { test, expect, type Page } from "../support/bug-pin-fixtures.js";
import { createAdminChatDriver, type AdminChatDriver, type AttachmentObservation } from "../support/admin-chat-driver.js";
import { createAttachmentChallenge } from "../support/attachment-challenge.js";
import { assistantJourneyApi, configureLocalCliJourney, journeyJson, selectLiveJourneyAgent, LIVE_ANSWER_TIMEOUT_MS } from "../support/assistant-journey-state.js";
import { waitForAgentDaemon } from "../support/bug-pin-daemon.js";

const agentId = selectLiveJourneyAgent({ selection: process.env.TOVU_E2E_ASSISTANT_AGENT });
type Challenge = ReturnType<typeof createAttachmentChallenge>;

async function decodedPreview({ page, chat, challenge }: { page: Page; chat: AdminChatDriver; challenge: Challenge }, _optional = {}) {
  await chat.ui.root.getByRole("button", { name: "Open visual-grid.png", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "visual-grid.png preview", exact: true });
  const image = dialog.getByRole("img", { name: "visual-grid.png", exact: true });
  await expect(image).toBeVisible();
  const decoded = await image.evaluate(async element => {
    const node = element as HTMLImageElement;
    await node.decode();
    return { complete: node.complete, width: node.naturalWidth, height: node.naturalHeight };
  });
  expect(decoded, "an actual browser decoder accepted the complete PNG").toEqual({ complete: true, width: 256, height: 128 });
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await chat.ui.root.getByRole("button", { name: "Open brief.txt", exact: true }).click();
  const textDialog = page.getByRole("dialog", { name: "brief.txt preview", exact: true });
  await expect(textDialog.locator("pre")).toHaveText(challenge.files.find(file => file.name === "brief.txt")!.buffer.toString("utf8"));
  await textDialog.getByRole("button", { name: "Close", exact: true }).click();
}

async function assertAttachmentReadback({ page, attachments, challenge }: {
  page: Page; attachments: readonly AttachmentObservation[]; challenge: Challenge;
}, _optional = {}) {
  const responses = await page.evaluate(async rows => Promise.all(rows.map(async row => {
    const response = await fetch(`/api/attachments/${encodeURIComponent(row.path!)}`, { credentials: "same-origin", cache: "no-store" });
    return { name: row.name, status: response.status, bytes: [...new Uint8Array(await response.arrayBuffer())] };
  })), attachments);
  for (const response of responses) {
    expect(response.status, `read back the persisted ${response.name} attachment`).toBe(200);
    const expected = challenge.files.find(file => file.name === response.name)!;
    expect(Buffer.from(response.bytes).equals(expected.buffer), "persisted attachment bytes match the actual picker payload").toBe(true);
  }
}

async function assertReload({ page, chat, conversationId, challenge }: { page: Page; chat: AdminChatDriver; conversationId: string; challenge: Challenge }, _optional = {}) {
  const before = await chat.transcript({}, { source: "persisted" });
  const attachments = before.filter(message => message.role === "user").flatMap(message => message.attachments);
  expect(attachments.map(attachment => ({ name: attachment.name, kind: attachment.kind })).sort((a, b) => a.name.localeCompare(b.name)))
    .toEqual([{ name: "brief.txt", kind: "file" }, { name: "visual-grid.png", kind: "image" }]);
  for (const attachment of attachments) expect(attachment.path, "the durable chat retains an opaque upload reference").toMatch(/^attachment:[\w-]+$/);
  await page.reload();
  await chat.open();
  await expect.poll(() => chat.currentConversationId()).toBe(conversationId);
  await expect(chat.ui.userMessages).toHaveCount(1);
  expect(await chat.transcript({}, { source: "persisted" })).toEqual(before);
  await assertAttachmentReadback({ page, attachments, challenge });
  await chat.ui.root.getByRole("button", { name: "Open visual-grid.png", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "visual-grid.png preview", exact: true });
  // Jini's preview cache is page-local. Reload must retain the attachment honestly, with a
  // metadata fallback rather than a broken image; server-side preview retrieval is another slice.
  await expect(dialog).toContainText("A preview is not available for this file.");
  await expect(dialog.getByRole("img")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
}

async function removeChat({ page, conversationId }: { page: Page; conversationId?: string }, _optional = {}) {
  await page.goto("/api/assistant/chats");
  if (!conversationId) return;
  const api = assistantJourneyApi({ page });
  await journeyJson({ api, url: `/api/assistant/chats/${encodeURIComponent(conversationId)}`, method: "DELETE", status: 204 });
  const chats = await journeyJson<{ conversations: Array<{ id: string }> }>({ api, url: "/api/assistant/chats" });
  expect(chats.conversations.some(row => row.id === conversationId), "the test conversation was removed").toBe(false);
}

test.describe("decoded attachment previews", { tag: ["@isolated-site", "@unrun"] }, () => {
  test("complete image and document bytes render in the real composer preview", async ({ page }, testInfo) => {
    const chat = createAdminChatDriver({ page });
    const challenge = createAttachmentChallenge({ imageCode: "RBBRBRRB", documentCode: "a".repeat(32) });
    let conversationId: string | undefined;
    try {
      await waitForAgentDaemon();
      await chat.open({ navigate: true });
      conversationId = await chat.newConversation();
      await chat.attach({ files: challenge.files }, { via: "picker" });
      await decodedPreview({ page, chat, challenge });
      await chat.ui.root.getByRole("button", { name: "Open visual-grid.png", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "visual-grid.png preview", exact: true });
      const image = dialog.getByRole("img", { name: "visual-grid.png", exact: true });
      await expect(image).toBeVisible();
      await image.evaluate(element => (element as HTMLImageElement).decode());
      await testInfo.attach("decoded-attachment-preview", { body: await dialog.screenshot(), contentType: "image/png" });
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
    } finally { await removeChat({ page, conversationId }); }
  });
});

test.describe("live attachment comprehension", { tag: ["@live", "@isolated-site", "@unrun"] }, () => {
  test.describe.configure({ timeout: 6 * 60_000 });
  test(`${agentId}: read image cells and document-only nonce, then reload the durable chat`, async ({ page, journeySite }) => {
    expect(journeySite.database).toBe("sqlite");
    expect(journeySite.runtime).toBe("local-cli");
    await waitForAgentDaemon();
    await page.goto("/admin/");
    const restore = await configureLocalCliJourney({ api: assistantJourneyApi({ page }), agentId });
    const chat = createAdminChatDriver({ page }, { answerTimeoutMs: LIVE_ANSWER_TIMEOUT_MS });
    const imageCode = [...randomBytes(8)].map(byte => byte % 2 ? "R" : "B").join("");
    const challenge = createAttachmentChallenge({ imageCode, documentCode: randomBytes(16).toString("hex") });
    let conversationId: string | undefined;
    try {
      await chat.open({ navigate: true });
      conversationId = await chat.newConversation();
      await chat.attach({ files: challenge.files }, { via: "picker" });
      await expect(chat.ui.attachmentChips).toHaveCount(2);
      await decodedPreview({ page, chat, challenge });
      const [started] = await Promise.all([
        page.waitForResponse(response => new URL(response.url()).pathname === "/api/runs" && response.request().method() === "POST"),
        chat.send({ text: challenge.prompt }),
      ]);
      expect(started.status()).toBe(201);
      expect(started.request().postDataJSON().agentId).toBe(agentId);
      await chat.waitForAnswer({ outcome: "succeeded" });
      const answer = await chat.ui.assistantMessages.last().locator(".jini-message-content").last().innerText();
      const json = answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1);
      expect(JSON.parse(json), "answers must come from the actual attachment contents").toEqual(challenge.expected);
      await decodedPreview({ page, chat, challenge });
      await assertReload({ page, chat, conversationId, challenge });
      await expect(chat.ui.messageErrors).toHaveCount(0);
    } finally { try { await removeChat({ page, conversationId }); } finally { await restore(); } }
  });
});

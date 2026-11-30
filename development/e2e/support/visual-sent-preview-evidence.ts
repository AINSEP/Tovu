import { expect, type Browser, type Locator, type Page, type TestInfo } from "@playwright/test";
import type { ChatMessage } from "@jini-ai/chat/core";
import type { AdminChatDriver } from "./admin-chat-driver.js";
import { assistantJourneyApi, journeyJson } from "./assistant-journey-state.js";
import { attachVisualEvidence, createPreviewImage, expectDecodedPreview } from "./visual-preview-evidence.js";
import type { PreviewRunContext } from "./visual-preview-run.js";

interface PreviewFixture {
  file: { name: string; mimeType: string; buffer: Buffer };
  preview: "image" | "text" | "metadata";
  reversed?: boolean;
  text?: string;
}
interface SavedTurnInput { page: Page; chat: AdminChatDriver; submitted: PreviewRunContext; files: PreviewFixture[] }
const TEXT = "T30 sent text: café, Ελληνικά, 日本語.\nSecond line survives send.";

export async function createSentPreviewFiles(
  { page, kind }: { page: Page; kind: "gallery" | "text" | "unsupported" }, _optional = {},
): Promise<PreviewFixture[]> {
  if (kind === "gallery") return [
    { file: await createPreviewImage({ page }), preview: "image" },
    { file: await createPreviewImage({ page }, { name: "t30-sent-reversed.png", reversed: true }), preview: "image", reversed: true },
  ];
  if (kind === "text") return [{ preview: "text", text: TEXT,
    file: { name: "t30-sent-notes.txt", mimeType: "text/plain", buffer: Buffer.from(TEXT) } }];
  return [{ preview: "metadata",
    file: { name: "t30-sent-opaque.bin", mimeType: "application/octet-stream", buffer: Buffer.from([0, 1, 2, 255]) } }];
}

/** Read the real store, never the run fixture's memory or only the currently rendered chip. */
export async function expectSavedPreviewTurn({ page, chat, submitted, files }: SavedTurnInput, _optional = {}): Promise<void> {
  expect(await chat.currentConversationId()).toBe(submitted.conversationId);
  await expect.poll(async () => {
    const saved = await journeyJson<{ messages: ChatMessage[] }>({ api: assistantJourneyApi({ page }),
      url: `/api/assistant/chats/${encodeURIComponent(submitted.conversationId)}/messages` });
    return saved.messages.filter(message => message.role === "user");
  }).toEqual([expect.objectContaining({ id: submitted.userMessage.id, content: "T30 sent attachment preview evidence",
    attachments: submitted.userMessage.attachments })]);
  const attachments = submitted.userMessage.attachments!;
  expect(attachments.map(({ name, kind, size }) => ({ name, kind, size }))).toEqual(files.map(({ file, preview }) => ({
    name: file.name, kind: preview === "image" ? "image" : "file", size: file.buffer.length,
  })));
  expect(submitted.attachmentIds).toEqual(attachments.map(file => file.path));
  expect(new Set(submitted.attachmentIds).size).toBe(files.length);
  for (const { path } of attachments) expect(path).toMatch(/^attachment:[A-Za-z0-9-]+$/u);
}

export async function reloadPreviewTurn(required: SavedTurnInput, _optional = {}): Promise<void> {
  const { page, chat, submitted } = required;
  const previousDocument = await page.evaluate(() => performance.timeOrigin);
  // Reload really discards Jini's module cache. Do not re-upload or inject preview bytes afterward.
  await page.reload({ waitUntil: "domcontentloaded" });
  await chat.open();
  expect(await page.evaluate(() => performance.timeOrigin)).not.toBe(previousDocument);
  await expect.poll(() => chat.currentConversationId()).toBe(submitted.conversationId);
  await expect(chat.ui.userMessages).toHaveCount(1);
  await expect(chat.ui.userMessages).toHaveAttribute("data-message-id", submitted.userMessage.id);
  await expect(chat.ui.attachmentChips).toHaveCount(0);
  await expectSavedPreviewTurn(required);
}

interface PreviewEvidenceInput {
  page: Page; browser: Browser; testInfo: TestInfo; chat: AdminChatDriver;
  files: PreviewFixture[]; messageId: string; reloaded: boolean;
}

export async function expectSentPreview(
  { page, browser, testInfo, chat, files, messageId, reloaded }: PreviewEvidenceInput, _optional = {},
): Promise<void> {
  const row = chat.ui.userMessages;
  await expect(row).toHaveCount(1);
  await expect(row).toHaveAttribute("data-message-id", messageId);
  await expect(row.getByRole("button", { name: /^Open /u })).toHaveCount(files.length);
  await expect(chat.ui.dock).toBeVisible();
  const trigger = row.getByRole("button", { name: `Open ${files[0].file.name}`, exact: true });
  await trigger.click();
  const dialog = page.getByRole("dialog");
  for (const [index, fixture] of files.entries()) {
    if (index > 0) await dialog.getByRole("button", { name: "Next image", exact: true }).click();
    await expectPreviewBody({ dialog, fixture, reloaded });
    if (files.length > 1) await expect(dialog.getByText(`${index + 1} / ${files.length}`, { exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Close", exact: true })).toBeInViewport();
    await attachVisualEvidence({ page, browser, testInfo,
      name: `sent-${reloaded ? "reload-metadata" : "session-preview"}-${fixture.file.name}` });
  }
  if (files.length > 1) {
    await dialog.press("ArrowLeft");
    await expectPreviewBody({ dialog, fixture: files[0], reloaded });
    await dialog.press("ArrowRight");
    await expectPreviewBody({ dialog, fixture: files[1], reloaded });
  }
  if (reloaded) await dialog.getByRole("button", { name: "Close", exact: true }).click();
  else await dialog.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(row).toBeVisible();
}

async function expectPreviewBody(
  { dialog, fixture, reloaded }: { dialog: Locator; fixture: PreviewFixture; reloaded: boolean }, _optional = {},
): Promise<void> {
  const { file, preview, reversed = false } = fixture;
  await expect(dialog).toHaveAccessibleName(`${file.name} preview`);
  await expect(dialog).toBeVisible();
  if (!reloaded && preview === "image") {
    await expectDecodedPreview({ image: dialog.getByRole("img", { name: file.name, exact: true }) }, { reversed });
    return;
  }
  await expect(dialog.getByRole("img")).toHaveCount(0);
  if (!reloaded && preview === "text") {
    await expect(dialog.locator("pre")).toBeVisible();
    await expect.poll(() => dialog.locator("pre").textContent()).toBe(fixture.text);
    return;
  }
  await expect(dialog.locator("pre")).toHaveCount(0);
  await expect(dialog.getByText("A preview is not available for this file.", { exact: true })).toBeVisible();
  await expect(dialog.getByText(file.name, { exact: true })).toHaveCount(2);
  await expect(dialog.getByText(preview === "image" ? "Image" : "File", { exact: true })).toBeVisible();
  // These small fixtures use only B or single-digit KB labels; fail if that precondition drifts.
  expect(file.buffer.length).toBeLessThan(10 * 1024);
  const size = file.buffer.length < 1024 ? `${file.buffer.length} B`
    : `${(file.buffer.length / 1024).toFixed(1).replace(/\.0$/u, "")} KB`;
  await expect(dialog.getByText(size, { exact: true })).toBeVisible();
}

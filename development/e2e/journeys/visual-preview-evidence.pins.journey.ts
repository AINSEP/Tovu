// Browser execution pending: this suite produces evidence, not approved pixel baselines.
import { test, expect } from "../support/bug-pin-fixtures.js";
import { createAdminChatDriver } from "../support/admin-chat-driver.js";
import { createPreviewImage, expectDecodedPreview, attachVisualEvidence } from "../support/visual-preview-evidence.js";
import { installVisualPreviewRun } from "../support/visual-preview-run.js";
import { createSentPreviewFiles, expectSentPreview, expectSavedPreviewTurn, reloadPreviewTurn } from "../support/visual-sent-preview-evidence.js";
import { assistantJourneyApi, putExecutionSetting } from "../support/assistant-journey-state.js";

test.use({
  browserName: "chromium", headless: true,
  locale: "en-US", timezoneId: "UTC", colorScheme: "light",
  deviceScaleFactor: 1, reducedMotion: "reduce",
});

test.describe("T30 attachment preview browser evidence — sent and reloaded", () => {
  for (const width of [1280, 390]) {
    for (const kind of ["gallery", "text", "unsupported"] as const) {
      test(`sent ${kind} previews and reload metadata retain the same attachments at ${width}px`, async ({ page, browser }, testInfo) => {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        const run = await installVisualPreviewRun({ page });
        const chat = createAdminChatDriver({ page });
        await chat.open();
        await putExecutionSetting({ api: assistantJourneyApi({ page }), key: "mode", valueJson: "local-cli" });
        await chat.open({ navigate: true });
        const conversationId = await chat.newConversation();
        const files = await createSentPreviewFiles({ page, kind });
        // Separate picker batches also prove the sent gallery retains the first upload.
        for (const { file } of files) await chat.attach({ files: [file] }, { via: "picker" });
        await expect(chat.ui.attachmentChips).toHaveCount(files.length);
        await chat.send({ text: "T30 sent attachment preview evidence" });
        await chat.waitForAnswer({ outcome: "succeeded" });
        expect(run.starts).toHaveLength(1);
        const submitted = run.starts[0];
        expect(submitted.conversationId).toBe(conversationId);
        await expect(chat.ui.attachmentChips).toHaveCount(0);
        await expectSavedPreviewTurn({ page, chat, submitted, files });
        await expectSentPreview({ page, browser, testInfo, chat, files, messageId: submitted.userMessage.id, reloaded: false });
        await reloadPreviewTurn({ page, chat, submitted, files });
        await expectSentPreview({ page, browser, testInfo, chat, files, messageId: submitted.userMessage.id, reloaded: true });
        expect(run.starts, "Reload and opening previews must never start another run").toHaveLength(1);
        await expect(chat.ui.errors).toHaveCount(0);
        await expect(chat.ui.messageErrors).toHaveCount(0);
      });
    }
  }
});

test.describe("T30 attachment preview browser evidence", () => {
  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    test(`a staged image decodes in the modal with the dock open at ${viewport.width}px`, async ({ page, browser }, testInfo) => {
      await page.setViewportSize(viewport);
      const chat = createAdminChatDriver({ page });
      await chat.open();
      const file = await createPreviewImage({ page });
      await chat.attach({ files: [file] }, { via: "picker" });
      const chip = chat.ui.attachmentChip({ name: file.name });
      await expect(chip).toHaveAttribute("data-attachment-kind", "image");
      await expect(chat.ui.dock).toBeVisible();
      const trigger = chip.getByRole("button", { name: `Open ${file.name}`, exact: true });
      await trigger.click();
      const dialog = page.getByRole("dialog", { name: `${file.name} preview`, exact: true });
      await expect(dialog).toBeVisible();
      await expectDecodedPreview({ image: dialog.getByRole("img", { name: file.name, exact: true }) });
      await expect(dialog.getByRole("button", { name: "Close", exact: true })).toBeInViewport();
      await attachVisualEvidence({ page, browser, testInfo, name: "decoded-attachment-preview" });
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(trigger).toBeFocused();
      await expect(chip).toBeVisible();
      await expect(chat.ui.errors).toHaveCount(0);
    });
  }

  test("gallery buttons and arrow keys show each image's own decoded pixels", async ({ page, browser }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const chat = createAdminChatDriver({ page });
    await chat.open();
    const first = await createPreviewImage({ page });
    const second = await createPreviewImage({ page }, { name: "t30-preview-reversed.png", reversed: true });
    await chat.attach({ files: [first, second] }, { via: "picker" });
    const trigger = chat.ui.attachmentChip({ name: first.name }).getByRole("button", { name: `Open ${first.name}`, exact: true });
    await trigger.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toHaveAccessibleName(`${first.name} preview`);
    await expectDecodedPreview({ image: dialog.getByRole("img", { name: first.name, exact: true }) });
    await dialog.getByRole("button", { name: "Next image", exact: true }).click();
    await expect(dialog).toHaveAccessibleName(`${second.name} preview`);
    await expectDecodedPreview({ image: dialog.getByRole("img", { name: second.name, exact: true }) }, { reversed: true });
    await expect(dialog.getByText("2 / 2", { exact: true })).toBeVisible();
    await attachVisualEvidence({ page, browser, testInfo, name: "attachment-gallery-second-image" });
    await dialog.press("ArrowLeft");
    await expect(dialog).toHaveAccessibleName(`${first.name} preview`);
    await expectDecodedPreview({ image: dialog.getByRole("img", { name: first.name, exact: true }) });
    await dialog.press("ArrowRight");
    await expectDecodedPreview({ image: dialog.getByRole("img", { name: second.name, exact: true }) }, { reversed: true });
    await dialog.getByRole("button", { name: "Previous image", exact: true }).click();
    await expect(dialog).toHaveAccessibleName(`${first.name} preview`);
    await dialog.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(chat.ui.errors).toHaveCount(0);
  });

  for (const kind of ["text", "unsupported"] as const) {
    test(`a staged ${kind} file opens readable content or honest metadata`, async ({ page, browser }, testInfo) => {
      await page.setViewportSize({ width: 390, height: 844 });
      const chat = createAdminChatDriver({ page });
      await chat.open();
      const text = "T30 text preview: café, Ελληνικά, 日本語.\nSecond line stays readable.";
      const file = kind === "text"
        ? { name: "t30-preview-notes.txt", mimeType: "text/plain", buffer: Buffer.from(text) }
        : { name: "t30-preview-opaque.bin", mimeType: "application/octet-stream", buffer: Buffer.from([0, 1, 2, 255]) };
      await chat.attach({ files: [file] }, { via: "picker" });
      const trigger = chat.ui.attachmentChip({ name: file.name }).getByRole("button", { name: `Open ${file.name}`, exact: true });
      await trigger.click();
      const dialog = page.getByRole("dialog", { name: `${file.name} preview`, exact: true });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("img")).toHaveCount(0);
      if (kind === "text") {
        await expect(dialog.locator("pre")).toBeVisible();
        await expect.poll(() => dialog.locator("pre").textContent()).toBe(text);
      }
      else {
        await expect(dialog.getByText("A preview is not available for this file.", { exact: true })).toBeVisible();
        await expect(dialog.getByText(file.name, { exact: true })).toHaveCount(2);
        await expect(dialog.getByText("4 B", { exact: true })).toBeVisible();
      }
      await expect(dialog.getByRole("button", { name: "Close", exact: true })).toBeInViewport();
      await attachVisualEvidence({ page, browser, testInfo, name: `attachment-${kind}-preview` });
      await dialog.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(trigger).toBeFocused();
      await expect(chat.ui.errors).toHaveCount(0);
    });
  }
});

// Browser execution pending: this suite produces evidence, not approved pixel baselines.
import { test, expect } from "../support/bug-pin-fixtures.js";
import { createAdminChatDriver } from "../support/admin-chat-driver.js";
import { createPreviewImage, expectDecodedPreview, attachVisualEvidence } from "../support/visual-preview-evidence.js";

test.use({
  browserName: "chromium", headless: true,
  locale: "en-US", timezoneId: "UTC", colorScheme: "light",
  deviceScaleFactor: 1, reducedMotion: "reduce",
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
});

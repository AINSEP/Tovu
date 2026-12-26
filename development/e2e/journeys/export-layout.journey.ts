import { expect, hasHorizontalScroll, test } from "./_fixtures.js";

test("Export warnings use the full row and scroll independently at phone width", async ({ page }) => {
  const warnings = Array.from({ length: 24 }, (_, index) => ({
    path: `themes/sample/assets/${"section-".repeat(7)}${index}.txt`,
    kind: "Credential",
  }));
  await page.route("**/site-shares", (route) => route.fulfill({ json: { shares: [{
    shareId: "archive-fixture", file: "backup.zip", url: null, status: "active",
    bytes: 12 * 1024 * 1024, createdAt: "2026-12-20T12:00:00Z", credentialWarnings: warnings,
  }] } }));
  await page.goto("/admin/import-export?tab=export");
  const summary = page.getByText("Show files", { exact: true });
  await summary.click();
  const list = page.locator(".site-transfer-credential-files > ul");
  await expect(list.getByRole("listitem")).toHaveCount(warnings.length);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(list).toHaveCSS("overflow-y", "auto");
    const geometry = await list.evaluate((element) => ({
      scrolls: element.scrollHeight > element.clientHeight,
      width: element.clientWidth,
      detailWidth: element.closest(".site-transfer-detail")?.clientWidth,
      right: element.getBoundingClientRect().right,
    }));
    expect(geometry.scrolls).toBe(true);
    expect(geometry.width).toBe(geometry.detailWidth);
    expect(geometry.right).toBeLessThanOrEqual(width);
    expect(await hasHorizontalScroll(page)).toBe(false);
  }
});

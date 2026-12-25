import { expect, test } from "./_fixtures.js";

test("the Sites tooltip tracks actual label overflow when the row changes width", async ({ page }) => {
  const siteName = "a-site-with-a-name-that-needs-more-room";
  await page.route("**/system/sites", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    expect(response.ok(), "the site list request succeeds").toBe(true);
    const snapshot = await response.json();
    await route.fulfill({
      response, json: {
        ...snapshot, switchingEnabled: true,
        currentSite: { ...snapshot.currentSite, name: siteName },
      },
    });
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/admin/");
  const row = page.locator("[data-cms-sites-split]");
  const name = row.locator(".jini-sites-name");
  await expect(name).toHaveText(siteName);
  await expect(row).toHaveAccessibleName(`Sites (${siteName})`);

  // Resize the live layout without a window resize event so the native observer must remeasure.
  await name.evaluate((label) => { label.style.flex = "0 0 500px"; });
  await expect.poll(() => name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(false);
  await expect(name).not.toHaveAttribute("title", /.+/);

  await name.evaluate((label) => { label.style.flexBasis = "60px"; });
  await expect.poll(() => name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await expect(name).toHaveAttribute("title", siteName);

  await name.evaluate((label) => { label.style.flexBasis = "500px"; });
  await expect(name).not.toHaveAttribute("title", /.+/);
});

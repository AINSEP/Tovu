import { expect, test } from "./_fixtures.js";

test("Storage previews screenshot cleanup without applying it", async ({ page }) => {
  await page.goto("/admin/storage");
  const preview = page.getByRole("button", { name: "Show what would be deleted" });
  const response = page.waitForResponse(reply => reply.url().endsWith("/storage/screenshots/preview"));
  await preview.press("Enter");
  const result = await response;
  expect(result.request().method()).toBe("POST");
  expect(result.request().postDataJSON()).toMatchObject({ before: expect.any(Number) });
  expect(result.status()).toBe(200);
  expect(await result.json()).toMatchObject({ count: expect.any(Number), items: expect.any(Array) });
});

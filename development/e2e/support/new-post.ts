import { expect, type Page } from "@playwright/test";

/** Opening the editor does not allocate a row. Keep keyboard and double-click coverage. */
export async function openDraft(page: Page, action: "click" | "dblclick" | "keyboard" = "click") {
  if (action === "keyboard") await page.keyboard.press("Enter");
  else await page.getByRole("button", { name: "New Post", exact: true })[action]();
  await expect(page).toHaveURL(/\/admin\/posts\?create=1$/);
  await expect(page.getByRole("textbox", { name: "Post title" })).toBeVisible();
}

/** The route follows the slug. Only the first save response supplies the durable UUID. */
export async function saveFirstDraft(page: Page) {
  const created = page.waitForResponse(response => response.request().method() === "POST"
    && new URL(response.url()).pathname === "/api/admin/v1/workspaces/workspace-local/posts");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  const { post } = await response.json() as { post: { id: string; slug: string } };
  expect(post.id).toBeTruthy();
  await expect(page).toHaveURL(url => url.pathname === `/admin/posts/${post.slug}`);
  await expect(page.getByLabel("URL slug")).toHaveValue(post.slug);
  return post;
}

export async function createDraft(page: Page, action: "click" | "dblclick" = "click") {
  // The settings event stream can stay open beyond DOM readiness.
  await page.goto("/admin/posts", { waitUntil: "domcontentloaded" });
  await openDraft(page, action);
  return saveFirstDraft(page);
}

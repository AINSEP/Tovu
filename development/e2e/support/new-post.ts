import { expect, type Page } from "@playwright/test";

/** Opening the editor does not allocate a row. Keep keyboard and double-click coverage. */
export async function openDraft(page: Page, action: "click" | "dblclick" | "keyboard" = "click") {
  if (action === "keyboard") await page.keyboard.press("Enter");
  else await page.getByRole("button", { name: "New Post", exact: true })[action]();
  await expect(page).toHaveURL(/\/admin\/posts\?create=1$/);
  await expect(page.getByRole("textbox", { name: "Post title" })).toBeVisible();
}

/** The id is the row's UUID from the create response, not the URL segment: since `0e8ca8ac7` the slug
 *  follows the title until first publish, so the first save moves the editor to a new slug URL. */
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
  // `domcontentloaded`, not the default `load` — same trap `access-tokens.spec.ts`'s own header
  // documents for `networkidle` turned out to also bite plain `load` here (measured live: a bare
  // `page.goto("/admin/posts")` timed out at 30s against this admin's open SSE settings feed).
  await page.goto("/admin/posts", { waitUntil: "domcontentloaded" });
  await openDraft(page, action);
  return saveFirstDraft(page);
}

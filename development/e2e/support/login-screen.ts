import type { Page } from "@playwright/test";

/** The sign-in screen ships from `@jini-ai/admin`, which prefixes its classes. Its owner-recovery
 *  panel reuses the card class, so only the form identifies the sign-in card. */
export const LOGIN_CARD_SELECTOR = "form.jini-login-card";
export const LOGIN_ERROR_SELECTOR = ".jini-login-error";

/** Fills and submits the visible sign-in form without judging the outcome. "Password" is exact:
 *  the show-password button and the recovery panel's fields also carry that word. */
export async function submitLoginForm(
  { page, username, password }: { page: Page; username: string; password: string }, _optional = {},
): Promise<void> {
  const card = page.locator(LOGIN_CARD_SELECTOR);
  await card.getByLabel("Username").fill(username);
  await card.getByLabel("Password", { exact: true }).fill(password);
  await card.getByRole("button", { name: /sign in/i }).click();
}

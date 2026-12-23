import { authApi } from "@/features/auth/api/auth-api";
import type { LoginPort } from "@jini-ai/admin/screens/auth/hooks/login-port.hooks";
import { ApiError } from "@/lib/admin-http/request";

/**
 * @file The only place under `features/auth` that reaches `lib/api` — see `login-port.hooks.ts`
 * for why the split exists.
 */

/** The sign-in routes answer with lower-case fragments and the screen prints them as they come, so
 *  the refusal is made a sentence here. The error stays the same object: its class and status decide
 *  what else the screen shows. */
async function inSentences<T>(attempt: Promise<T>): Promise<T> {
  try {
    return await attempt;
  } catch (error) {
    if (error instanceof ApiError && error.message) {
      const text = error.message.charAt(0).toUpperCase() + error.message.slice(1);
      error.message = /[.!?]$/.test(text) ? text : `${text}.`;
    }
    throw error;
  }
}

/** The live implementation, as a module-level singleton. */
export const defaultLoginPort: LoginPort = {
  login: (credentials, _optional = {}) => inSentences(authApi.login(credentials)),
  completeMfa: (input, _optional = {}) => inSentences(authApi.completeMfa(input)),
};

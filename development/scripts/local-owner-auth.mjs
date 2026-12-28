/**
 * @file Owner auth for a loopback dev stack, used by the Node CLI of
 * `development/scripts/seed-stress-ashgrove.mjs` when no `TOVU_SEED_COOKIE`/`TOVU_SEED_API_KEY` is
 * given.
 *
 * A stack launched by `development/scripts/dev.mjs` with `TOVU_DEV_OWNER_SIGNIN=1` enables local
 * owner sign-in, whose `POST /api/admin/v1/auth/local-boot-session` route mints an owner session for a same-origin
 * loopback request (`apps/website/src/server/runtime/boot/local-owner-signin.ts` owns admission:
 * deployed, non-loopback and non-dev-launcher requests are refused there). This helper only saves
 * the operator from copying a cookie out of devtools; it grants nothing the route would not.
 */

/**
 * @param {{base: string}} required Loopback stack origin, e.g. `http://127.0.0.1:3802`.
 * @param {{fetchImpl?: typeof fetch}} optional Request port (the seed CLI passes its TLS-aware one).
 * @returns {Promise<{cookie: string, origin: string} | null>} Header values for the seed client, or
 *   null when the stack does not offer local owner sign-in.
 * @complexity O(1): one HTTP request.
 */
export async function localOwnerAuthHeaders({ base }, { fetchImpl = fetch } = {}) {
  const origin = new URL(base).origin;
  const response = await fetchImpl(`${origin}/api/admin/v1/auth/local-boot-session`, {
    method: "POST",
    headers: { origin, "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors" },
  });
  const cookie = (response.headers.getSetCookie?.()[0] ?? response.headers.get("set-cookie"))?.split(";")[0];
  return response.ok && cookie ? { cookie, origin } : null;
}

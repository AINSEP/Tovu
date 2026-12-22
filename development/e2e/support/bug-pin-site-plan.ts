/** Which servers one bug-pin site boots, and at which address its admin is reached.
 *
 * A cold site runs the real serving entrypoint, whose local admission check accepts only its own
 * address, so that server serves the built admin itself. The warm reset composition has no such
 * check and keeps the preview server; so does the API-down shape, which needs a proxy with nothing
 * behind it.
 */
export function pinSitePlan(
  { pinApi, warm, outboundTestOrigins }: { pinApi: boolean; warm: boolean; outboundTestOrigins: readonly string[] },
  _optional = {},
): { serveAdminFromApi: boolean; targets: string[] } {
  if (!pinApi) return { serveAdminFromApi: false, targets: ["admin"] };
  if (warm) return { serveAdminFromApi: false, targets: ["pin-api", "admin"] };
  return { serveAdminFromApi: true, targets: [outboundTestOrigins.length ? "api-site-import" : "api"] };
}

/** An async Express route or middleware body. Its returned value is ignored, as Express ignores it. */

/** What `asyncRoute` returns: the Express handler, plus the original async handler under `handler`. */

/**
 * Makes a rejected async route or middleware reach the app's error middleware instead of leaving
 * the request open. Express 4 drops the promise an async handler returns, so a failed await
 * before (or outside) the handler's own `try` used to hang the browser until it timed out, while
 * the process guard only logged the rejection. This forwards the rejection to `next(error)`,
 * which is exactly what Express 5 does natively, so moving to Express 5 later makes this a no-op.
 *
 * The mounted host's closing responder records the incident and settles the HTTP response.
 *
 * The original handler stays reachable as `.handler` so tests that pull a route out of Express's
 * router stack and call it directly (`extractRouteHandler`, `lastRouteHandler`) can still await
 * the real work; the wrapper itself returns before the handler finishes.
 * @complexity O(1) per request on top of the wrapped handler.
 * @example app.get(path, asyncRoute({ handler: async (req, res) => { res.json(await load(req)); } }));
 */
/**
 * Turns a rejection into something `next` treats as a failure. Express reads a falsy argument as
 * "carry on" and the strings "route"/"router" as routing instructions, so a handler that rejects
 * with one of those would silently fall through to the next route instead of failing.
 */
export { asyncRoute } from "@jini-ai/http-kit";

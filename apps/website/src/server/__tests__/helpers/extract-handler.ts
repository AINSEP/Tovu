import type express from "express";

type Handler = (req: unknown, res: unknown, next?: (error?: unknown) => void) => unknown;

interface RouterStack {
  _router: { stack: { route?: { path: string; methods: Record<string, boolean>; stack: { handle: Handler }[] } }[] };
}

/** Terminal handler of one route. The method is part of a route's identity: matching on path alone
 *  returns whichever verb was registered first. */
export function extractHandler(
  app: express.Express,
  method: "get" | "post" | "put" | "patch" | "delete",
  path: string
): Handler {
  const stack = (app as unknown as RouterStack)._router.stack;
  const route = stack.find((layer) => layer.route?.path === path && layer.route.methods[method])?.route;
  if (!route) throw new Error(`${method.toUpperCase()} route '${path}' was not found in the router stack`);
  return route.stack.at(-1)!.handle;
}

import type { Express, Request, Response, NextFunction, RequestHandler } from "express";
import { memberPreflightApp } from "@jini-ai/cms/public-http/routes/members/route-binding";

/** Keep Express's callable app in the host; inherit its methods without copying mutable state.
 * Jini wraps only the registration;
 * raw mounting still observes exactly one app.post(path, handler) registration. */
export function memberPostApp({ app, preflight }: {
  app: Express;
  preflight: (request: { req: Request; res: Response }, run: () => unknown) => unknown;
}, _optional: Record<string, never> = {}): Express {
  const register = memberPreflightApp<Request, Response, NextFunction>({
    register: ({ path, handler }) => app.post(path, handler), preflight,
  });
  // Why: the 3-argument Express call signature requires `next`; a bare server call has none.
  const view = Object.setPrototypeOf((req: Request, res: Response, next?: NextFunction) => (next ? app(req, res, next) : app(req, res)), app) as Express;
  view.post = ((path: string, handler: RequestHandler) => register({ path, handler })) as Express["post"];
  return view;
}

import type { RouteInputContext } from "@jini-ai/core/contracts/server";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { incidentProvenance, stampRecordedFailure } from "#src/server/inbound/shared/answer-provenance";

/** The shape of `NewsletterPublicRawRoute`, which the Jini package does not export. */
interface NewsletterRawSpec<Deps> {
  readonly method: "get" | "post";
  readonly path: string;
  readonly bufferedReply: true;
  handle(required: { readonly raw: RouteInputContext; readonly deps: Deps }, optional: { readonly signal: AbortSignal }): Promise<Response>;
}

/**
 * Jini 0.7.43's newsletter specs answer an unexpected failure with their own HTML page after calling the
 * host's `reportFailure`, and cannot mark that `Response`. Unmarked, http-kit would record a second, synthetic
 * incident and swap the page for its generic JSON, so the visitor would lose the page and the error ID the
 * host just recorded. The spec runs with a `reportFailure` that keeps the incident it recorded, and `handle`
 * stamps that incident's provenance on the page it returns.
 * @complexity O(1) beyond the spec's own work.
 */
export function stampNewsletterFailure<Deps extends { reportFailure(required: { error: unknown }): { errorId: string } }>(
  { spec, record }: { spec: NewsletterRawSpec<Deps>; record: (required: { error: unknown }) => ReturnType<ErrorReporter["record"]> },
  _optional: Record<string, never> = {},
): NewsletterRawSpec<Deps> {
  const handle = stampRecordedFailure({
    handle: (args: { raw: RouteInputContext; deps: Deps }, optional: { signal: AbortSignal }) => spec.handle(args, optional),
    bind: (args, adopt) => ({ ...args, deps: { ...args.deps, reportFailure: ({ error }: { error: unknown }) => {
      const incident = record({ error });
      adopt(incidentProvenance({ incident }));
      return incident;
    } } }),
  });
  return { ...spec, handle };
}

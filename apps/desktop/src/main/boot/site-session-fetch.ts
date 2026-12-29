import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';

type Target = 'desktop.site-preview.fetch' | 'desktop.site-tools.fetch' | 'desktop.sign-in-handoff.fetch';
type SiteFetch = (required: { partition: string; url: string; init?: RequestInit }) => Promise<Response>;

/** Electron 44+ otherwise sends the first matching OS certificate on background requests. */
export function declineBackgroundClientCertificate(
  { event, contents, callback }: { event: { preventDefault(): void }; contents: object | null; callback: () => void },
  _optional = {},
): void {
  if (contents !== null) return;
  event.preventDefault();
  callback();
}

/** Track only a fixed target. The selected native session owns cookies and the response stream. */
export function bindDesktopSiteFetch(
  { session, operation, operations }: {
    session: (required: { partition: string }) => { fetch: (input: string, init?: RequestInit) => Promise<Response> };
    operation: Target;
    operations: Pick<ObservabilityPort, 'trackOperation'>;
  },
  _optional = {},
): SiteFetch {
  return async ({ partition, url, init }) => {
    const span = operations.trackOperation({ name: operation, attributes: { target: 'site-session' } });
    let response: Response;
    try { response = await span.run(() => session({ partition }).fetch(url, init)); }
    catch (error) {
      span.end({ outcome: 'failed', failed: true });
      throw error;
    }
    // Headers settle the outbound request. Readers retain cancellation and streaming ownership.
    span.end({ outcome: response.ok ? 'completed' : 'http-error', failed: !response.ok });
    return response;
  };
}

/** A window's own session for the sign-in handoff, tracked like the site fetches. The window's
 * session already carries its partition, so the binding ignores the partition it is handed. */
export function bindWindowSessionFetch(
  { contents, operations }: {
    contents: { readonly session: { fetch: (input: string, init?: RequestInit) => Promise<Response> } };
    operations: Pick<ObservabilityPort, 'trackOperation'>;
  },
  _optional = {},
): (url: string, init?: RequestInit) => Promise<Response> {
  const send = bindDesktopSiteFetch({ session: () => contents.session, operation: 'desktop.sign-in-handoff.fetch', operations });
  return (url, init) => send({ partition: '', url, init });
}

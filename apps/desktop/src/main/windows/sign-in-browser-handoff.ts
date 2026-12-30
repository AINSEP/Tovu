import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import { SIGN_IN_HANDOFF_MINT_PATH } from '@tovu/contracts/hosted-sign-in-links';
import { httpRefusalReason, readHttpRefusal } from '@tovu/contracts/http-refusal';

type HandoffFetch = (url: string, init: { method: 'POST'; credentials: 'include'; headers: Record<string, string>; body: string }) =>
  Promise<Response>;

async function refusedHandoff({ response, url }: { response: Response; url: string }, _optional = {}): Promise<Error> {
  const failure = await readHttpRefusal({ response }, { exactSecrets: [url] });
  const reason = httpRefusalReason(failure);
  return new Error(`The site refused the sign-in handoff (HTTP ${failure.status})${reason ? `: ${reason}` : '.'}`);
}

/**
 * Open a site's sign-in link in the user's default browser, never in an app window (owner rule
 * 2026-12-07: the app's own windows have none of the user's Google or other logins). The browser has
 * none of the site tab's session either, so the site first mints a one-use handoff link on that
 * session (`apps/website/.../sign-in-handoff.ts`); only that link leaves the app.
 * @param required.fetch the site tab's own `session.fetch`, so the mint carries its session cookie.
 * @complexity O(1): one request.
 */
export async function openSignInInBrowser(
  { url, fetch, openExternal, reporter, offerRecovery }: {
    url: string; fetch: HandoffFetch; openExternal: (required: { url: string }) => Promise<unknown> | void;
    reporter: Pick<ErrorReporter, 'record'>; offerRecovery: (required: { errorId: string }) => Promise<void>;
  },
  _optional = {},
): Promise<void> {
  let handoffUrl = '';
  try {
    const site = new URL(url);
    const response = await fetch(new URL(SIGN_IN_HANDOFF_MINT_PATH, site.origin).href, {
      method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: site.pathname }),
    });
    if (!response.ok) throw await refusedHandoff({ response, url });
    const body = await response.json() as { url?: unknown };
    const handoff = new URL(typeof body.url === 'string' ? body.url : '', site.origin);
    if (handoff.origin !== site.origin) throw new Error('The sign-in handoff pointed away from the site.');
    handoffUrl = handoff.href;
    await openExternal({ url: handoffUrl });
  } catch (error) {
    const { errorId } = reporter.record({ error, operation: 'desktop.sign-in.handoff', step: 'Open the sign-in page in your browser' }, { exactSecrets: handoffUrl ? [url, handoffUrl] : [url] });
    try { await offerRecovery({ errorId }); }
    catch (cause) { reporter.record({ error: cause, operation: 'desktop.window-recovery', step: 'Show sign-in recovery' }); }
  }
}

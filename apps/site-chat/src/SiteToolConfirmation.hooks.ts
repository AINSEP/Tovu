import { useCallback, useEffect, useRef, useState } from 'react';
import { describeErrorForLog } from '@jini-ai/core/model-facing-tool-errors';
import { VISITOR_APPROVAL_WAIT_MS, type AnswerToolConfirmation } from './tool-confirmation';
import type { ToolConfirmationDirective } from '@jini-ai/core/contracts/site/client-directives';

/** Live prompt state has no persistence or message/history dependency. Native buttons provide
 * keyboard activation; focus returns to the prior control after a click, expiry or run teardown.
 * @complexity O(1), one 60-second UI deadline. The server owns the authoritative expiry.
 */
export function useSiteToolConfirmation({ confirm }: { confirm: AnswerToolConfirmation }, _optional = {}) {
  const [pending, setPending] = useState<ToolConfirmationDirective | null>(null);
  const [sendFailed, setSendFailed] = useState(false);
  const inFlight = useRef(false);
  const current = useRef<ToolConfirmationDirective | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const receive = useCallback(({ directive }: { directive: ToolConfirmationDirective | null }, _options = {}) => { current.current = directive; setPending(directive); setSendFailed(false); }, []);
  useEffect(() => {
    if (!pending) return undefined;
    const previous = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus();
    const timer = setTimeout(() => receive({ directive: null }), VISITOR_APPROVAL_WAIT_MS);
    return () => {
      clearTimeout(timer);
      if (previous?.isConnected) previous.focus();
    };
  }, [pending, receive]);
  const decide = useCallback(async ({ allow }: { allow: boolean }, _options = {}) => {
    const prompt = current.current;
    if (!prompt || inFlight.current) return;
    inFlight.current = true;
    let ok = false;
    try { ok = await confirm({ challengeId: prompt.challengeId, allow }); }
    // Handle a rejected transport promise like a false result. Keep the
    // live card and its localized retry notice, rather than leaving every later click locked out.
    catch (error) {
      console.warn('[site-chat] Approval decision could not be sent', describeErrorForLog({ err: error }));
      ok = false;
    }
    finally { inFlight.current = false; }
    if (current.current !== prompt) return;
    ok ? receive({ directive: null }) : setSendFailed(true);
  }, [receive, confirm]);
  return { pending, sendFailed, cancelRef, receive, decide };
}

import type { ErrorReporter } from '@jini-ai/core/errors/reporter';

interface SignInWindow {
  isDestroyed(): boolean;
  destroy(): void;
  loadURL(url: string): Promise<unknown>;
}

/** The popup may close while navigating. A live failure retires it before prompting the parent. */
export async function loadSignInPopup(
  { popup, url, reporter, offerRecovery }: {
    popup: SignInWindow; url: string; reporter: Pick<ErrorReporter, 'record'>;
    offerRecovery: (required: { errorId: string }) => Promise<void>;
  },
  _optional = {},
): Promise<void> {
  try { await popup.loadURL(url); }
  catch (error) {
    if (popup.isDestroyed()) return;
    const { errorId } = reporter.record({ error, operation: 'desktop.sign-in.load', step: 'Open the sign-in window' }, { exactSecrets: [url] });
    popup.destroy();
    try { await offerRecovery({ errorId }); }
    catch (cause) {
      reporter.record({ error: cause, operation: 'desktop.window-recovery', step: 'Show sign-in recovery' });
    }
  }
}

import { useEffect, useState } from 'react';
import { GUEST_RECOVERY_CHANNELS, readGuestRenderFailure, type GuestRenderFailure } from '../contracts/guest-recovery.js';

type RecoveryGuest = HTMLWebViewElement & { send?: (channel: string, navigation: string) => Promise<void> };
type ReceiveGuestRecovery = (failure?: GuestRenderFailure) => void;

function observeGuestRecovery(
  { guest, newKey, receive }: { guest: RecoveryGuest; newKey: () => string; receive: ReceiveGuestRecovery },
  _optional = {},
): () => void {
  let navigation: string | undefined;
  const start = (event: Event): void => {
    if ((event as Event & { isMainFrame?: boolean }).isMainFrame !== true) return;
    navigation = undefined;
    receive();
  };
  const ready = (): void => {
    if (!guest.send) return;
    navigation = newKey();
    // Only the current guest's isolated preload receives this key. A queued message from the
    // previous load, even on the same guest element and origin, cannot alter the new view.
    try { void guest.send(GUEST_RECOVERY_CHANNELS.scope, navigation).catch(() => {}); }
    catch { /* The guest was detached before the scope could be sent. */ }
  };
  const onInPage = (event: Event): void => {
    if ((event as Event & { isMainFrame?: boolean }).isMainFrame !== true) return;
    receive();
    ready();
  };
  const message = (event: Event): void => {
    const { channel, args } = event as Event & { channel?: string; args?: unknown[] };
    if (channel !== GUEST_RECOVERY_CHANNELS.failure || !navigation || args?.length !== 1) return;
    const value = args[0];
    if (!value || typeof value !== 'object' || !('navigation' in value) || value.navigation !== navigation) return;
    const report = readGuestRenderFailure({ value });
    if (report) receive(report);
  };
  guest.addEventListener('did-start-navigation', start);
  guest.addEventListener('did-finish-load', ready);
  guest.addEventListener('did-navigate-in-page', onInPage);
  guest.addEventListener('ipc-message', message);
  return () => {
    guest.removeEventListener('did-start-navigation', start);
    guest.removeEventListener('did-finish-load', ready);
    guest.removeEventListener('did-navigate-in-page', onInPage);
    guest.removeEventListener('ipc-message', message);
  };
}

export function useGuestRenderFailure(
  { guest, newKey }: { guest: RecoveryGuest | null; newKey: () => string },
  _optional = {},
): GuestRenderFailure | undefined {
  const [failure, setFailure] = useState<GuestRenderFailure>();
  useEffect(() => {
    setFailure(undefined);
    if (guest) return observeGuestRecovery({ guest, newKey, receive: setFailure });
  }, [guest, newKey]);
  return failure;
}

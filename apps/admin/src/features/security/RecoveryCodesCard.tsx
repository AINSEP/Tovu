import { RecoveryCodesCard as JiniRecoveryCodesCard } from '@jini-ai/user-management/react/auth/RecoveryCodesCard';
import { useOwnerRecoveryKit, useDesktopOwnerReset, createOwnerRecoveryKitDownload, useRecoveryKit, useOwnerPasswordReset, type OwnerRecoveryHookArgs } from '@jini-ai/user-management/react';
import { ErrorNotice } from '@jini-ai/ui/panel-kit';
import type { OwnerRecoveryPort } from '@jini-ai/user-management/react/auth/owner-recovery-api';
import { ownerRecoveryPort, ownerRecoveryFailure } from '../../lib/owner-clients';
import { adminFailureNow } from "@/lib/admin-error-options";
import { type Translate } from '@jini-ai/core/text';

// The card receives host-bound hooks; Jini owns their copy, redaction inputs and download lifecycle.
const useHostRecoveryKit = (args: OwnerRecoveryHookArgs, _optional = {}) => useOwnerRecoveryKit(args, { useJiniRecoveryKitHook: useRecoveryKit });
const useHostDesktopOwnerReset = (args: OwnerRecoveryHookArgs, _optional = {}) => useDesktopOwnerReset(args, { useOwnerPasswordResetHook: useOwnerPasswordReset });

/** Existing Security page adapter. Codes live only in component memory until saved/dismissed.
 * @complexity O(1), one small status read on mount; one ten-code write per explicit rotation.
 */
export function RecoveryCodesCard({ port = ownerRecoveryPort, t }: { port?: OwnerRecoveryPort; t?: Translate }, _optional: Record<string, never> = {}) {
  return <JiniRecoveryCodesCard port={port} {...(t === undefined ? {} : { t })} describeFailure={ownerRecoveryFailure} now={adminFailureNow} FailureNotice={ErrorNotice} filename="tovu-owner-recovery-codes.txt" createDownloadHook={createOwnerRecoveryKitDownload} useRecoveryKitHook={useHostRecoveryKit} useDesktopOwnerResetHook={useHostDesktopOwnerReset} />;
}

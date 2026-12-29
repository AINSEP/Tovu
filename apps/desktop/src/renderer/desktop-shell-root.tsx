import { formatErrorForLog } from "@jini-ai/core";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import { useRef, useState, type ReactNode } from 'react';
import { KitErrorBoundary } from '@jini-ai/ui';
import { mountRenderer } from '@jini-ai/ui/browser';
import type { ShellFailurePayload, ShellFailureReply } from '../contracts/product-telemetry.js';

type ReportFailure = (payload: ShellFailurePayload) => Promise<ShellFailureReply>;
type MountPorts = Parameters<typeof mountRenderer>[0];

async function reportShellIncident(
  { kind, error, report }: { kind: ShellFailurePayload['kind']; error: unknown; report: ReportFailure },
  _optional = {},
): Promise<ShellFailureReply> {
  try {
    const message = error instanceof Error ? error.message.slice(0, 1000) : 'Desktop shell failed';
    const stack = error instanceof Error ? error.stack?.slice(0, 8000) ?? '' : '';
    return await report({ kind, message, stack });
  }
  catch (reportError) {
    // A lost renderer bridge cannot prevent the local fallback.
    console.debug("Could not record the desktop shell incident", formatErrorForLog({ error: reportError }, TOVU_ERROR_REDACTION_OPTIONS));
    return undefined;
  }
}

function DesktopShellBoundary({ children, report }: { children: ReactNode; report: ReportFailure }): ReactNode {
  const [reference, setReference] = useState<string>();
  const occurrence = useRef(0);
  const onError = (error: unknown): void => {
    const current = ++occurrence.current;
    setReference(undefined);
    void reportShellIncident({ kind: 'render', error, report }).then(result => {
      if (current === occurrence.current) setReference(result?.errorId);
    });
  };
  const title = reference ? `Tovu could not open Projects. Reference ${reference}.` : 'Tovu could not open Projects.';
  return <KitErrorBoundary onError={onError} title={title}>{children}</KitErrorBoundary>;
}

/** This wraps the production tree and owns failures before React has a usable root. */
export function mountDesktopShell(
  { document, createRoot, app, report }: MountPorts & { report: ReportFailure },
  _optional = {},
): void {
  try { mountRenderer({ document, createRoot, app: <DesktopShellBoundary report={report}>{app}</DesktopShellBoundary> }); }
  catch (error) { void reportShellIncident({ kind: 'mount', error, report }); }
}

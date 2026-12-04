import { useState, type ReactNode } from "react";
import { KitErrorBoundary } from "@jini-ai/ui";
import { reportAdminBrowserFailure, type AdminBrowserFailureReporter } from "./browser-telemetry";

const incidentCallbacks = new WeakSet<object>();

/** React exposes the catching instance. KitErrorBoundary forwards the registered callback to it. */
export function ownsAdminRenderFailure(
  { boundary }: { boundary?: { props: unknown } | null },
  _optional = {},
): boolean {
  const onError = (boundary?.props as { onError?: unknown } | undefined)?.onError;
  return typeof onError === "function" && incidentCallbacks.has(onError);
}

type RecoveryAction = { kind: "reload"; label: string } | { kind: "dismiss"; label: string; dismiss: () => void };

export function AdminRecoveryBoundary(
  { children, title, retryLabel, operation, recovery, reportFailure = reportAdminBrowserFailure }: {
    children: ReactNode;
    title: string;
    retryLabel?: string;
    recovery?: RecoveryAction;
    operation: Parameters<AdminBrowserFailureReporter>[0]["operation"];
    reportFailure?: AdminBrowserFailureReporter;
  },
  _optional = {},
): ReactNode {
  const [reference, setReference] = useState<string>();
  const onError = (error: unknown): void => {
    setReference(reportFailure({ error, operation }).errorId);
  };
  incidentCallbacks.add(onError);
  const message = reference ? `${title} Reference ${reference}.` : title;
  // A cached import needs a new document. A failed overlay must let its owner dismiss the request.
  if (reference && recovery) {
    return (
      <div className="jini-kit-error" role="alert">
        <p className="jini-kit-error-text">{message}</p>
        {recovery.kind === "reload"
          ? <a className="jini-kit-error-retry" href="">{recovery.label}</a>
          : <button className="jini-kit-error-retry" type="button" onClick={recovery.dismiss}>{recovery.label}</button>}
      </div>
    );
  }
  return (
    <KitErrorBoundary onError={onError} title={message} retryLabel={retryLabel}>
      {children}
    </KitErrorBoundary>
  );
}

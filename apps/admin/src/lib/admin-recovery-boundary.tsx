import { useState, type ReactNode } from "react";
import { KitErrorBoundary } from "@jini-ai/ui";
import { tRecovery } from "./admin-recovery-i18n";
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

type RecoveryAction = { kind: "reload" } | { kind: "dismiss"; dismiss: () => void };

const recoveryCopy = {
  "admin.root.render": { title: "Admin could not open.", action: "Try opening admin again" },
  "admin.panel.render": { title: "This admin panel could not open.", action: "Reload this page" },
  "admin.shell.dock.render": { title: "The admin assistant could not open.", action: "Try again" },
  "admin.shell.screenshot.render": { title: "The screenshot notice could not open.", action: "Dismiss screenshot notice" },
  "admin.shell.publish.render": { title: "The Publish dialog could not open.", action: "Close Publish dialog" },
} as const;

export function AdminRecoveryBoundary(
  { children, operation, recovery, reportFailure = reportAdminBrowserFailure }: {
    children: ReactNode;
    recovery?: RecoveryAction;
    operation: keyof typeof recoveryCopy;
    reportFailure?: AdminBrowserFailureReporter;
  },
  _optional = {},
): ReactNode {
  const [reference, setReference] = useState<string>();
  const onError = (error: unknown): void => {
    setReference(reportFailure({ error, operation }).errorId);
  };
  incidentCallbacks.add(onError);
  // Root recovery can run before any provider mounts. The document retains the last applied locale.
  const locale = typeof document === "undefined" ? "en" : document.documentElement.lang || "en";
  const { title, action } = recoveryCopy[operation];
  const translatedTitle = tRecovery({ locale, key: title });
  const label = tRecovery({ locale, key: action });
  const referenceCopy = tRecovery({ locale, key: "Reference {reference}." });
  const message = reference ? `${translatedTitle} ${referenceCopy.replace("{reference}", reference)}` : translatedTitle;
  // A cached import needs a new document. A failed overlay must let its owner dismiss the request.
  if (reference && recovery) {
    return (
      <div className="jini-kit-error" role="alert">
        <p className="jini-kit-error-text">{message}</p>
        {recovery.kind === "reload"
          ? <a className="jini-kit-error-retry" href="">{label}</a>
          : <button className="jini-kit-error-retry" type="button" onClick={recovery.dismiss}>{label}</button>}
      </div>
    );
  }
  return (
    <KitErrorBoundary onError={onError} title={message} retryLabel={label}>
      {children}
    </KitErrorBoundary>
  );
}

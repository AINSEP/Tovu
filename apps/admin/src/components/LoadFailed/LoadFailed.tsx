import { useEffect, useState } from "react";
import { formatUserFacingError, type UserFacingError } from "@jini-ai/core";
import { agentHandle } from "@jini-ai/core/agent-handles";
import { ErrorNotice } from "@jini-ai/ui/panel-kit";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import { takeReadFailure } from "@/lib/admin-failure-channel";
import { tLoadFailed } from "./load-failed-i18n";

type LoadFailedProps = {
  /** What could not load, in English; translated here. */
  message: string;
  /** The server's or screen's own text. Kept under "Show details", never dropped. */
  detail: string;
  /** A piece of the failed request's path, so its page-wide report moves into this box. */
  requestPath: string;
  onRetry?: () => void;
};

function reloadPage(): void {
  window.location.reload();
}

/** A failed load shown once: what failed, Try again, and the server's words under Show details. */
export function LoadFailed({ message, detail, requestPath, onRetry = reloadPage }: LoadFailedProps) {
  // Also shown before sign-in settles settings; use the document's locale, like the page-wide notice.
  const locale = document.documentElement.lang || "en";
  const t = (key: string) => tLoadFailed({ locale, key });
  const [reported, setReported] = useState<UserFacingError | null>(null);

  useEffect(() => {
    const taken = takeReadFailure({ pathPart: requestPath });
    if (taken) setReported(taken);
  }, [requestPath]);

  const failure = formatUserFacingError(
    { message: t(message), action: t("Try again, or copy the details and report this problem."), step: reported?.step ?? "", cause: reported ? `${detail}\n${reported.cause}` : detail },
    { ...TOVU_ERROR_REDACTION_OPTIONS, errorId: reported?.errorId, appVersion: reported?.appVersion, jiniVersion: reported?.jiniVersion },
  );

  return (
    <div>
      <ErrorNotice failure={failure} t={t} />
      <button type="button" className="btn" onClick={onRetry} {...agentHandle({ handle: "load-try-again" }, { role: "button", label: "Try again" })}>
        {t("Try again")}
      </button>
    </div>
  );
}

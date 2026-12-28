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
  /** The server's or screen's own text. Visible for a refusal; under "Show details" when the server failed. */
  detail: string;
  /** A piece of the failed request's path, so its page-wide report moves into this box. */
  requestPath: string;
  onRetry?: () => void;
};

function reloadPage(): void {
  window.location.reload();
}

/** A server failure or no response: what failed and what to do, with the technical report folded away. */
function ReportedFailure({ headline, detail, reported, t }: { headline: string; detail: string; reported: UserFacingError; t: (key: string) => string }) {
  const failure = formatUserFacingError(
    { message: headline, action: t("Try again, or copy the details and report this problem."), step: reported.step, cause: `${detail}\n${reported.cause}` },
    { ...TOVU_ERROR_REDACTION_OPTIONS, errorId: reported.errorId, appVersion: reported.appVersion, jiniVersion: reported.jiniVersion, time: reported.time },
  );
  return <ErrorNotice failure={failure} t={t} />;
}

/**
 * A failed load shown once: what failed, why, and Try again. Only a server failure or no response
 * reaches the page-wide notice, so a report taken from there is what folds the text away; a refusal
 * the server explains stays in plain view and asks nobody to report it.
 */
export function LoadFailed({ message, detail, requestPath, onRetry = reloadPage }: LoadFailedProps) {
  // Also shown before sign-in settles settings; use the document's locale, like the page-wide notice.
  const locale = document.documentElement.lang || "en";
  const t = (key: string) => tLoadFailed({ locale, key });
  const headline = t(message);
  const [reported, setReported] = useState<UserFacingError | null>(null);

  useEffect(() => {
    const taken = takeReadFailure({ pathPart: requestPath });
    if (taken) setReported(taken);
  }, [requestPath]);

  return (
    <div>
      {reported ? (
        <ReportedFailure headline={headline} detail={detail} reported={reported} t={t} />
      ) : (
        <div className="notice error" role="alert">
          <p>{headline}</p>
          {detail !== message && detail !== headline && <p>{detail}</p>}
        </div>
      )}
      <button type="button" className="btn" onClick={onRetry} {...agentHandle({ handle: "load-try-again" }, { role: "button", label: "Try again" })}>
        {t("Try again")}
      </button>
    </div>
  );
}

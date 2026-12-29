import { createContext, useContext } from "react";
import { adminHref } from "@jini-ai/admin/shell/lib/router";
import { ErrorNotice, type ErrorNoticeProps } from "@jini-ai/ui/panel-kit";
import { ApiError } from "@/lib/admin-http/request";

const CONSENT_ROUTES = {
  "fix-now": "/consent?tab=overview",
  "publish-without-banner": "/consent?tab=rules",
} as const;

type ConsentChoice = { routePath: string; label: string; warning?: string };
type ConsentReview = { message: string; choices: ConsentChoice[] };

export const PublishConsentReview = createContext<ConsentReview | undefined>(undefined);

/** The refusal offers local review links. Following one must never change the policy by itself. */
function readChoice(value: unknown): ConsentChoice | undefined {
  if (!value || typeof value !== "object") return;
  const { id, label, warning } = value as Record<string, unknown>;
  if (id !== "fix-now" && id !== "publish-without-banner") return;
  if (typeof label !== "string" || !label.trim()) return;
  return { routePath: CONSENT_ROUTES[id], label, warning: typeof warning === "string" ? warning : undefined };
}

export function readPublishConsentReview({ error }: { error: unknown }, _options = {}): ConsentReview | undefined {
  if (!(error instanceof ApiError) || error.status !== 409 || error.code !== "CONSENT_REVIEW_REQUIRED") return;
  const offered = error.body?.choices;
  if (!Array.isArray(offered)) return;
  const choices = offered.map(readChoice).filter(choice => choice !== undefined);
  if (choices.length) return { message: error.message, choices };
}

export function PublishConsentNotice(props: ErrorNoticeProps) {
  const review = useContext(PublishConsentReview);
  if (!review || props.failure.step !== "static.publish.start") return <ErrorNotice {...props} />;
  return (
    <div className={props.className} role="alert">
      <p>{review.message}</p>
      <ul>
        {review.choices.map(({ routePath, label, warning }) => (
          <li key={routePath}>
            <a href={adminHref({ routePath })}>{label}</a>
            {warning && <p>{warning}</p>}
          </li>
        ))}
      </ul>
    </div>
  );
}

import type { CredentialWarning } from "@jini-ai/devops/backup/site/credential-warnings";
import { InfoTip } from "@jini-ai/ui/admin-widgets";
import { Icon } from "@jini-ai/ui";

import { credentialFileCount } from "./hooks/use-share-credential-gate.hooks";
import { rowControlName } from "../../lib/distinct-row-names";

import { interpolate, type Translate } from '@jini-ai/core/text';
/**
 * @file The credential warning copy and file list shared by the Export and Import tabs (owner,
 * 2026-11-03: credential-looking content is kept and the user is told where). Paths and kind
 * labels come from the server; matched values never reach the admin.
 */

/** "This export/import may contain credentials in N files." Literal keys so every locale carries them. */
export function credentialSummary({ subject, warnings, t }: { subject: "export" | "import"; warnings: readonly CredentialWarning[]; t: Translate }, _options = {}): string {
  const count = credentialFileCount({ warnings });
  if (subject === "import") {
    return count === 1 ? t("This import may contain credentials in 1 file.") : interpolate({ template: t("This import may contain credentials in {count} files."), vars: { count } });
  }
  if (count === 0) return t("This export may contain credentials.");
  return count === 1 ? t("This export may contain credentials in 1 file.") : interpolate({ template: t("This export may contain credentials in {count} files."), vars: { count } });
}

/** Each file once, with every kind of credential it may hold: warnings arrive one per file and kind. */
export function warningsByFile({ warnings }: { warnings: readonly CredentialWarning[] }, _options = {}): [string, string[]][] {
  const files = new Map<string, string[]>();
  for (const { path, kind } of warnings) {
    const kinds = files.get(path) ?? [];
    if (!kinds.includes(kind)) kinds.push(kind);
    files.set(path, kinds);
  }
  return [...files];
}

/** A collapsed list of each file and what it may contain; native details keeps keyboard and screen-reader behavior.
 *  A table row passes its `rowName`, so the Show files toggles of two rows are not one name. */
export function CredentialWarningList({ transferId, warnings, rowName, t }: { transferId?: string; warnings: readonly CredentialWarning[]; rowName?: string; t: Translate }) {
  if (!warnings.length) return null;
  return (
    <details data-transfer-id={transferId} className="site-transfer-credential-files">
      <summary aria-label={rowName === undefined ? undefined : rowControlName({ label: t("Show files"), rowName })}>{t("Show files")}</summary>
      <ul>
        {warningsByFile({ warnings }).map(([path, kinds]) => (
          <li key={path}>
            <code className="site-transfer-credential-path">{path}</code>
            {kinds.map(kind => <span key={kind} className="site-transfer-credential-kind">{kind}</span>)}
          </li>
        ))}
      </ul>
    </details>
  );
}

/**
 * Every export and import notice is a small yellow warning sign beside the row's status, never a box
 * (owner, 2026-11-05). InfoTip is the shared hover, tap and keyboard tooltip. Renders nothing with no notices.
 * A table row passes its `rowName`, so the warning buttons of two rows are not one name.
 */
export function TransferNoticeTip({ notices, rowName, t }: { notices: readonly string[]; rowName?: string; t: Translate }) {
  if (!notices.length) return null;
  return (
    <span className="site-transfer-notice-tip">
      {/* The triangle alone read as an unexplained mark; the word is decoration for the eye (the button already carries the name). */}
      <span className="site-transfer-notice-word" aria-hidden="true">{t("Warning")}</span>
      <InfoTip icon={<Icon name="flag-triangle" size={16} strokeWidth={1.5} />} triggerLabel={rowName === undefined ? t("Warning") : rowControlName({ label: t("Warning"), rowName })} label={notices.join("\n")} agentHandle={false} />
    </span>
  );
}

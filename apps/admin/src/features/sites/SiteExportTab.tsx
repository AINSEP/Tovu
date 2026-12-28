import { LoadFailed } from "../../components/LoadFailed/LoadFailed";
import { useLiveTransfer } from "./hooks/use-live-transfer.hooks";
import type { CredentialWarning } from "@jini-ai/devops/backup/site/credential-warnings";
import { StaticExportPicker } from "./StaticExportPicker";
import { CredentialWarningList, TransferNoticeTip, credentialSummary } from "./CredentialWarnings";
import type { CredentialGate } from "./hooks/use-share-credential-gate.hooks";
import { DataTable } from "@jini-ai/admin/react";
import { agentHandle } from "@jini-ai/core/agent-handles";
import { InfoTip } from "@jini-ai/ui/admin-widgets";
import { ErrorNotice } from "@jini-ai/ui/panel-kit";
import { siteShareNotices, type SiteShare } from "./hooks/site-transfer-dependencies.hooks";
import { useWiredSiteExport, type SiteExportController } from "./hooks/use-site-transfer.hooks";
import { expiryNoticeStatus, formatTransferBytes, shareStatusView, shortLink, visibleShares } from "./site-transfer-rules";
import { exportRowNamer, shareTypeLabel } from "./site-transfer-row-names";
import { rowControlName } from "../../lib/distinct-row-names";
import { ShareExpiryControls } from "@jini-ai/devops/react/site-share-expiry";
import type { ButtonHTMLAttributes, SelectHTMLAttributes } from "react";

import { formatTimestamp, interpolate, type Translate } from '@jini-ai/core/text';
import { VIEWER_TIME_ZONE } from "@jini-ai/admin/shell/lib/viewer-time-zone";
/**
 * @file The "Export Site" screen (owner, 2026-10-18; on Sites, then the Import & Export page's
 * Export tab from 2026-10-25): the primary action makes a
 * `.tovu.zip` of this site (no confirmation, owner rule) and the list of this site's exports. Markup
 * only; every effect is in {@link useWiredSiteExport}.
 */

interface SiteExportTabProps {
  t: Translate;
  useLiveTransferHook?: typeof useLiveTransfer;
  /** Test seam, same convention as `SitesProps.useSitesHook`. */
  useExport?: typeof useWiredSiteExport;
}

export function SiteExportTab({ useLiveTransferHook = useLiveTransfer, t, useExport = useWiredSiteExport }: SiteExportTabProps & { useLiveTransferHook?: typeof useLiveTransfer }) {
  const controller = useExport({ t });
  const transferRoot = useLiveTransferHook({ id: "export", controller });
  const exporting = controller.exporting || controller.exportingStatic;
  return (
    <section ref={transferRoot} className="site-transfer" aria-label={t("Export Site")}>
      <p className="onboarding-section-lead site-transfer-lead">
        {t("Makes a .tovu.zip copy of this site that another Tovu can import.")}
        {/* A bubble, not inline copy: opening it must not push the export rows down. */}
        <InfoTip label={t("Images are exported as web-optimized copies.")} agentHandle="sites-export-info" />
        <TransferNoticeTip notices={controller.zipOnly ? [t("No link host is set up, so exports are zip downloads only. Set up storage to get a share link.")] : []} t={t} />
      </p>
      <div className="site-export-actions">
        <button
          type="button"
          className="btn-primary"
          disabled={exporting}
          aria-busy={controller.exporting}
          onClick={() => void controller.exportSite()}
          {...agentHandle({ handle: "sites-export-create" }, { role: "button", label: "Export this site as a .tovu.zip" })}
        >
          {controller.exporting ? <span className="site-transfer-spinner" aria-hidden="true" /> : null}
          {controller.exporting ? t("Exporting…") : t("Export Tovu site")}
        </button>
        <StaticExportPicker controller={controller} t={t} />
      </div>
      <ShareExpiry controller={controller} t={t} />
      <ExportFailureNotice controller={controller} t={t} />
      {controller.passwordError ? <div className="notice error" role="alert">{controller.passwordError}</div> : null}
      <ExportPassword controller={controller} t={t} />
      <ExportList controller={controller} t={t} />
    </section>
  );
}

const EXPIRY_KIT = {
  Button: (props: ButtonHTMLAttributes<HTMLButtonElement>) => <button className="btn-secondary" {...props} />,
  Select: (props: SelectHTMLAttributes<HTMLSelectElement>) => <select className="field-input" {...props} />,
};
/** Jini always draws Dismiss, its only button; with no expired notice there is nothing to dismiss. */
const EXPIRY_KIT_NOTHING_EXPIRED = { ...EXPIRY_KIT, Button: () => null };

/**
 * The next export's link expiry (Never by default) and the expired-row filter. The required
 * `useShareExpiry` comes from the export controller, so the tab gains no second defaulted hook seam;
 * the day choices are only those the destination honours, and the notice follows the newest backup.
 */
function ShareExpiry({ controller, t }: { controller: SiteExportController; t: Translate }) {
  const { shareExpiry } = controller;
  const newest = controller.shares?.find(share => share.file.endsWith(".tovu.zip"));
  const status = expiryNoticeStatus({ share: newest, acknowledgedId: shareExpiry.acknowledgedId });
  return (
    <div className="site-export-expiry">
      <ShareExpiryControls
        useShareExpiry={shareExpiry.useShareExpiry}
        kit={status === "expired" ? EXPIRY_KIT : EXPIRY_KIT_NOTHING_EXPIRED}
        copy={{
          never: t("Never expires"),
          days: (days) => interpolate({ template: t("Expires after {days} days"), vars: { days: String(days) } }),
          expired: t("This export's link has expired."),
          showExpired: t("Show expired exports"),
          acknowledge: t("Dismiss"),
        }}
        choices={shareExpiry.choices}
        status={status}
        expiresAt={newest?.expiresAt ?? null}
        showExpired={shareExpiry.showExpired}
      />
    </div>
  );
}

function ExportFailureNotice({ controller, t }: { controller: SiteExportController; t: Translate }) {
  if (controller.exportFailure) return <ErrorNotice failure={controller.exportFailure} t={t} />;
  return controller.exportError ? <div className="notice error" role="alert">{controller.exportError}</div> : null;
}

/** Passwords exist only while explicitly displayed; refreshing requires an owner reveal again. */
function ExportPassword({ controller, t }: { controller: SiteExportController; t: Translate }) {
  if (!controller.revealedPassword) return null;
  return (
    <div className="notice" data-agent-private="">
      <div className="field">
        <label className="field-label" htmlFor="sites-export-password">{t("Export password")}</label>
        <input id="sites-export-password" type="text" readOnly autoComplete="off" spellCheck={false}
          value={controller.revealedPassword.password} aria-describedby="sites-export-password-hint" />
        <p className="field-hint" id="sites-export-password-hint">{t("Send this password separately")}</p>
      </div>
      <div className="site-transfer-actions">
        <button type="button" className="btn-secondary" onClick={() => void controller.copyPassword()}>
          <span aria-live="polite">{controller.passwordCopied ? t("Copied") : t("Copy")}</span>
        </button>
        <button type="button" className="btn-secondary" onClick={controller.hidePassword}>{t("Hide password")}</button>
      </div>
    </div>
  );
}

function ExportList({ controller, t }: { controller: SiteExportController; t: Translate }) {
  if (controller.listError) return <LoadFailed message="Couldn't load exports." detail={controller.listError} requestPath="/site-shares" />;
  if (!controller.shares) return <div className="notice">{t("Loading exports…")}</div>;
  const shares = visibleShares({ shares: controller.shares, showExpired: controller.shareExpiry.showExpired });
  // Each row repeats the same buttons, so every control's name carries its row's own type and date.
  const rowName = exportRowNamer({ shares, t });
  return (
    <DataTable
      rows={shares}
      rowKey={(share) => share.shareId}
      label={t("Exports")}
      empty={<div className="sites-empty"><p className="sites-empty-lead">{t("No exports yet.")}</p></div>}
      rowDetail={(share, index) => exportCredentialDetail({ share, index, rowName: rowName(share), controller, t })}
      columns={[
        { key: "type", header: t("Type"), cell: (share) => shareTypeLabel({ share, t }) },
        { key: "date", header: t("Date"), cellClassName: "site-transfer-num", cell: (share) => formatTimestamp({ iso: share.createdAt }, { viewerTimeZone: VIEWER_TIME_ZONE }) },
        { key: "size", header: t("Size"), cellClassName: "site-transfer-num", cell: (share) => formatTransferBytes({ bytes: share.bytes }) },
        { key: "link", header: t("Link"), cell: (share) => <ShareLinkCell share={share} t={t} /> },
        {
          key: "status",
          header: t("Status"),
          cell: (share) => {
            const view = shareStatusView({ status: share.status, t });
            return <span className="site-transfer-status"><span className={view.className}>{view.label}</span></span>;
          },
        },
        { key: "actions", headerLabel: t("Actions"), cell: (share, index) => <ShareActions share={share} index={index} rowName={rowName(share)} controller={controller} t={t} /> },
      ]}
    />
  );
}

/**
 * The row's notices, drawn in its detail line: the export's own, plus where credentials may be. A gate's warnings
 * win over the listed ones, since a 409 can name files the row's last list never had.
 * @complexity O(n) notices and warnings.
 */
function exportRowNotices({ share, gate, t }: { share: SiteShare; gate: CredentialGate | null; t: Translate }, _options = {}): readonly string[] {
  const notices = siteShareNotices({ share });
  const warnings = gate?.warnings.length ? gate.warnings : share.credentialWarnings ?? [];
  if (!gate && !share.needsAcknowledgement && !warnings.length) return notices;
  return [...notices, credentialSummary({ subject: "export", warnings, t })];
}

/**
 * The full-width line under an export with credential warnings: "Show files" has the row's whole
 * width instead of the narrow Status column. The one checkbox records "I understand" and then enables
 * Download zip and Copy link; deliberately no agent handle, acknowledging is the user's own act. The
 * line stays once the checkbox has gone, so Revoke and "I understand" never move the rows below. A plain
 * function, not a component: DataTable draws a row for any element, and an export with nothing to say gets none.
 */
function exportCredentialDetail({ share, index, rowName, controller, t }: { share: SiteShare; index: number; rowName: string; controller: SiteExportController; t: Translate }, _options?: Record<string, never>) {
  const gate = controller.credentialGate(share);
  const warnings = exportCredentialWarnings({ share, gate });
  const notices = exportRowNotices({ share, gate, t });
  if (!gate && !warnings.length && !notices.length) return null;
  return (
    <div className="site-transfer-detail" role={gate?.message ? "alert" : undefined}>
      {notices.map(notice => <p key={notice} className="site-transfer-detail-message">{notice}</p>)}
      {gate?.message ? <p className="site-transfer-detail-message">{gate.message}</p> : null}
      {gate ? <ExportAcknowledge share={share} gate={gate} index={index} rowName={rowName} controller={controller} t={t} /> : null}
      <CredentialWarningList transferId={share.shareId} warnings={warnings} rowName={rowName} t={t} />
    </div>
  );
}

/** Preserve a live gate's complete warning snapshot, including an intentionally empty list. */
function exportCredentialWarnings({ share, gate }: { share: SiteShare; gate: CredentialGate | null }, _options = {}): readonly CredentialWarning[] {
  return gate?.warnings ?? share.credentialWarnings ?? [];
}

function ExportAcknowledge({ share, gate, index, rowName, controller, t }: { share: SiteShare; gate: CredentialGate; index: number; rowName: string; controller: SiteExportController; t: Translate }) {
  const errorId = `sites-export-${index + 1}-credentials-error`;
  const understand = t("I understand this export may contain credentials");
  return <>
    <label className="site-transfer-acknowledge">
      <input type="checkbox" checked={gate.acknowledging} disabled={gate.acknowledging} aria-busy={gate.acknowledging}
        aria-label={rowControlName({ label: understand, rowName })}
        aria-describedby={gate.error ? errorId : undefined}
        onChange={event => { if (event.target.checked) void controller.acknowledge(share); }} />
      {understand}
    </label>
    {gate.error ? <p className="field-error" id={errorId} role="alert">{gate.error}</p> : null}
  </>;
}

function ShareLinkCell({ share, t }: { share: SiteShare; t: Translate }) {
  if (!share.url) return <span className="muted-cell">{t("Zip only")}</span>;
  return <span className="site-transfer-link" title={share.url}>{shortLink({ link: share.url })}</span>;
}

/** Human-only reveal: keep the native control private even when its export row is published. */
function ExportPasswordRevealAction({ share, rowName, controller, t }: { share: SiteShare; rowName: string; controller: SiteExportController; t: Translate }) {
  if (!share.hasEncryptedKeys || !controller.canManageSavedKeys) return null;
  const label = controller.revealingId === share.shareId ? t("Revealing…") : t("Reveal password");
  return <button type="button" className="btn-secondary" disabled={controller.revealingId !== null || controller.exporting || controller.exportingStatic}
    aria-label={rowControlName({ label, rowName })}
    onClick={() => void controller.revealPassword({ shareId: share.shareId })}
    data-agent-private="">
    {label}
  </button>;
}

/**
 * Revoke takes this row's buttons away. Holding the row and its detail line at their height, for this
 * visit, keeps the next row's Revoke from sliding under a second click, in the table and on phone cards.
 * @complexity O(1).
 */
function holdRowHeight({ control }: { control: HTMLElement }, _options = {}): void {
  const row = control.closest("tr");
  const detail = row?.nextElementSibling;
  for (const line of [row, detail?.classList.contains("list-table-detail") ? detail : null]) {
    if (line instanceof HTMLElement) line.style.height = `${line.getBoundingClientRect().height}px`;
  }
}

/** The export's zip: a link once it may be handed out, a disabled button while its credential warning waits. */
function DownloadZip({ share, index, rowName, gated, controller, t }: { share: SiteShare; index: number; rowName: string; gated: boolean; controller: SiteExportController; t: Translate }) {
  const name = rowControlName({ label: t("Download zip"), rowName });
  if (gated) return <button type="button" className="btn-secondary" aria-label={name} disabled>{t("Download zip")}</button>;
  return (
    <a
      className="btn-secondary"
      href={controller.downloadHref({ share: share })}
      download={share.file}
      aria-label={name}
      // The server is asked first, so a refusal shows its reason instead of being saved as the "zip".
      onClick={event => { event.preventDefault(); void controller.download(share); }}
      {...agentHandle({ handle: `sites-export-${index + 1}-download` }, { role: "link", label: "Download this export's .tovu.zip" })}
    >
      {t("Download zip")}
    </a>
  );
}

/** Copy link, Download zip and Revoke for an active export; nothing for a revoked or failed one.
 * Copy link and Download zip stay disabled while the row's credential warning waits for "I understand".
 * Every row repeats these buttons, so each name ends with `rowName`. */
function ShareActions({ share, index, rowName, controller, t }: { share: SiteShare; index: number; rowName: string; controller: SiteExportController; t: Translate }) {
  if (share.status !== "active") return <span className="muted-cell">—</span>;
  const revoking = controller.revokingId === share.shareId;
  // Handing the archive out waits for "I understand"; Revoke and the password reveal do not.
  const gated = controller.credentialGate(share) !== null;
  const copyLabel = controller.copiedId === share.shareId ? t("Copied") : t("Copy link");
  const revokeLabel = revoking ? t("Revoking…") : t("Revoke");
  return (
    <div className="site-transfer-actions site-transfer-actions--export">
      <ExportPasswordRevealAction share={share} rowName={rowName} controller={controller} t={t} />
      {share.url ? (
        <button
          type="button"
          className="btn-secondary"
          disabled={gated}
          aria-label={rowControlName({ label: copyLabel, rowName })}
          onClick={() => void controller.copyLink(share)}
          {...agentHandle({ handle: `sites-export-${index + 1}-copy` }, { role: "button", label: "Copy this export's share link" })}
        >
          <span aria-live="polite">{copyLabel}</span>
        </button>
      ) : null}
      <DownloadZip share={share} index={index} rowName={rowName} gated={gated} controller={controller} t={t} />
      <button
        type="button"
        className="btn-danger"
        disabled={controller.revokingId !== null}
        aria-label={rowControlName({ label: revokeLabel, rowName })}
        onClick={event => { holdRowHeight({ control: event.currentTarget }); void controller.revoke(share); }}
        {...agentHandle({ handle: `sites-export-${index + 1}-revoke` }, { role: "button", label: "Revoke this export so its link stops working" })}
      >
        {revokeLabel}
      </button>
    </div>
  );
}

import { useLiveTransfer } from "./hooks/use-live-transfer.hooks";
import { useAdminKit } from "@jini-ai/admin/react/kit";
import { ShowMoreImports } from "@jini-ai/devops/backup/site/react/ShowMoreImports";
import { useRef } from "react";
import { DataTable } from "@jini-ai/admin/react";
import { SecretInput } from "@jini-ai/admin/shell/components/SecretInput/SecretInput";
import { agentHandle } from "@jini-ai/core/agent-handles";
import { FileDropzone } from "@jini-ai/ui";
import { InfoTip } from "@jini-ai/ui/admin-widgets";

import type { SiteImport } from "./hooks/site-transfer-dependencies.hooks";
import { SiteCopyChoice, useCopyChoice, type UseSiteUpdate } from "./SiteUpdateReview";
import { CredentialWarningList, TransferNoticeTip, credentialSummary } from "./CredentialWarnings";
import { useWiredSiteImport, type SiteImportController } from "./hooks/use-site-transfer.hooks";
import { useWiredLiveImportSite, type LiveImportSiteController } from "./hooks/use-live-import-site.hooks";
import { useDesktopImport, type DesktopImportController } from "./hooks/use-desktop-import.hooks";
import { formatTransferBytes, importOptionsTip, importSourceLabel, importStateView, liveImportMode } from "./site-transfer-rules";
import { importRowNamer } from "./site-transfer-row-names";
import { rowControlName } from "../../lib/distinct-row-names";

import { formatTimestamp, interpolate, type Translate } from '@jini-ai/core/text';
import { VIEWER_TIME_ZONE } from "@jini-ai/admin/shell/lib/viewer-time-zone";
/**
 * @file The "Import Site" screen (owner, 2026-10-18; on Sites, then the Import & Export page's
 * Import tab from 2026-10-25). Two ways in, under one ⓘ:
 * - a Tovu share link or `.tovu.zip` becomes a NEW site, then the new owner's password is chosen
 *   here (the backend's needs-owner step; the password never goes through an agent tool);
 * - a live website goes to the existing `site-import` agent plugin as a drafted assistant request.
 *   v1 (coordinator, 2026-10-18) imported into THIS site, with a New site link. Since 2026-11-10
 *   (owner) it makes a NEW site first, as the desktop app does, and the request is drafted on that
 *   site ({@link useWiredLiveImportSite}); it never imports into the site this page belongs to.
 *   Inside the desktop app, which can't make a site here, it hands off to the app's own Import tab
 *   with the typed address instead ({@link useDesktopImport}, owner 2026-11-10).
 * Files come before web addresses, as on the desktop app's Import page (owner, 2026-11-10).
 * Then the list of past imports. Markup only; every effect is in {@link useWiredSiteImport}.
 */

interface SiteImportTabProps {
  t: Translate;
  useLiveTransferHook?: typeof useLiveTransfer;
  /** Test seam, same convention as `SitesProps.useSitesHook`. */
  useImport?: typeof useWiredSiteImport;
  /** Same seam, for the live website's new site. */
  useLiveSite?: typeof useWiredLiveImportSite;
  /** Same seam, for the desktop app's Import tab hand-off. */
  useDesktop?: typeof useDesktopImport;
  /** Same seam, for updating this site from a newer copy of it. */
  useUpdate?: UseSiteUpdate;
  /** Whether this host can make a new site. Off where this deployment has no Sites section (the
   *  desktop app, a hosted install): a live website is then not offered, except on the site made for it,
   *  or inside the desktop app, where it hands off to the app's own Import tab. */
  canMakeSites?: boolean;
}

export function SiteImportTab({ useLiveTransferHook = useLiveTransfer, t, useImport = useWiredSiteImport, useLiveSite = useWiredLiveImportSite, useDesktop = useDesktopImport, useUpdate, canMakeSites = false }: SiteImportTabProps & { useLiveTransferHook?: typeof useLiveTransfer }) {
  const controller = useImport({ t });
  const transferRoot = useLiveTransferHook({ id: "import", controller });
  const liveSite = useLiveSite({ t });
  const desktop = useDesktop({ t });
  const mode = liveImportMode({ arrivedForImport: controller.arrivedForImport, canMakeSites }, { desktopImport: desktop.available });
  return (
    <section ref={transferRoot} className="site-transfer" aria-label={t("Import Site")}>
      <div className="site-transfer-head">
        <p className="onboarding-section-lead site-transfer-lead">
          {t("Bring in a site from a Tovu export or a live website.")}
          <InfoTip label={importOptionsTip({ t })} triggerLabel={t("About importing")} placement="inline" agentHandle="sites-import-info" />
        </p>
      </div>
      <ImportProgress controller={controller} t={t} useUpdate={useUpdate} useCopyChoiceHook={useCopyChoice} />
      <div className="onboarding-card">
        {controller.unsupportedHere ? <ArchiveUnsupported t={t} /> : <ArchiveSource controller={controller} t={t} />}
        {mode === "desktop"
          ? <DesktopImportSource controller={controller} desktop={desktop} t={t} />
          : <LiveWebsiteSource controller={controller} liveSite={liveSite} mode={mode} t={t} />}
      </div>
      <h3 className="site-transfer-subtitle">{t("Past imports")}</h3>
      <ImportList controller={controller} t={t} />
    </section>
  );
}

/** Opens the drop zone's own file picker, so the button and a click on the zone are one flow. */
function openZonePicker({ zone }: { zone: HTMLElement | null }, _options = {}): void {
  zone?.querySelector<HTMLInputElement>('input[type="file"]')?.click();
}

/** "From a .tovu.zip or share link" on a host that can't make a site: no file or link controls, which
 *  took input that could never be imported. How to get another site is said once, just below, by
 *  {@link LiveWebsiteSource}. */
function ArchiveUnsupported({ t }: { t: Translate }) {
  return (
    <div className="onboarding-section">
      <div className="onboarding-section-head">
        <h3 className="onboarding-section-title">{t("From a .tovu.zip or share link")}</h3>
        <p className="onboarding-section-lead">{t("This host can't make new sites, so it can't import a .tovu.zip or share link here.")}</p>
      </div>
    </div>
  );
}

/** "From a .tovu.zip or share link": a file OR a link, one Import button. */
function ArchiveSource({ controller, t }: { controller: SiteImportController; t: Translate }) {
  const zone = useRef<HTMLDivElement>(null);
  return (
    <form
      className="onboarding-section"
      onSubmit={(event) => {
        event.preventDefault();
        void controller.startImport();
      }}
      {...agentHandle({ handle: "sites-import-archive-form" }, { role: "form", label: "Import a Tovu share link or .tovu.zip as a new site" })}
    >
      <div className="onboarding-section-head">
        <h3 className="onboarding-section-title">{t("From a .tovu.zip or share link")}</h3>
        <p className="onboarding-section-lead">{t("Makes a new site. This site stays as it is.")}</p>
      </div>
      {controller.file ? (
        <div className="site-transfer-file">
          <span className="site-transfer-file-name">{controller.file.name}</span>
          <span className="site-transfer-num">{formatTransferBytes({ bytes: controller.file.size })}</span>
          <button type="button" className="btn-secondary" disabled={controller.importing} onClick={controller.clearFile}
            {...agentHandle({ handle: "sites-import-file-remove" }, { role: "button", label: "Remove the chosen .tovu.zip" })}>
            {t("Remove")}
          </button>
        </div>
      ) : (
        <div className="site-transfer-drop" ref={zone}>
          <FileDropzone
            accept=".zip,application/zip"
            prompt={t("Drop a .tovu.zip here, or click to browse")}
            helper={t("Up to 300 MB")}
            onFiles={(files) => controller.chooseFiles({ files })}
          />
          <button type="button" className="btn-secondary" disabled={controller.importing} onClick={() => openZonePicker({ zone: zone.current })}
            {...agentHandle({ handle: "sites-import-file-choose" }, { role: "button", label: "Choose a .tovu.zip file to import" })}>
            {t("Choose file…")}
          </button>
        </div>
      )}
      <p className="site-transfer-or">{t("or")}</p>
      <div className="field">
        <label className="field-label" htmlFor="sites-import-link">{t("Share link")}</label>
        <input
          id="sites-import-link"
          type="url"
          inputMode="url"
          placeholder="https://"
          value={controller.link}
          disabled={controller.importing}
          onChange={(event) => controller.setLink({ next: event.target.value })}
          {...agentHandle({ handle: "sites-import-link" }, { role: "field", label: "Tovu share link to import" })}
        />
      </div>
      {controller.importError ? <div className="notice error" role="alert">{controller.importError}</div> : null}
      <div className="site-transfer-actions">
        <button type="submit" className="btn-primary" disabled={!controller.canImport || controller.importing} aria-busy={controller.importing}
          {...agentHandle({ handle: "sites-import-start" }, { role: "button", label: "Import the link or zip as a new site" })}>
          {controller.importing ? <span className="site-transfer-spinner" aria-hidden="true" /> : null}
          {controller.importing ? t("Importing…") : t("Import as a new site")}
        </button>
      </div>
    </form>
  );
}

/** "From a live website": makes a NEW site and opens it with the request drafted; on that new site
 *  itself, hands the drafted request to the assistant; the owner presses Send. */
function LiveWebsiteSource({ controller, liveSite, mode, t }: {
  controller: SiteImportController; liveSite: LiveImportSiteController; mode: Exclude<ReturnType<typeof liveImportMode>, "desktop">; t: Translate;
}) {
  if (mode === "unavailable") {
    return (
      <div className="onboarding-section">
        <div className="onboarding-section-head">
          <h3 className="onboarding-section-title">{t("From a live website")}</h3>
          <p className="onboarding-section-lead">{t("This host can't make new sites, so it can't import a live website here.")}</p>
          {/* A337 (by design): the site switcher is a deployment switch, so say how to get one rather than only refusing. */}
          <p className="onboarding-section-lead">{t("To add another site, use the Tovu desktop app, or run Tovu on your own computer with the site switcher turned on.")}</p>
        </div>
      </div>
    );
  }
  const newSite = mode === "new-site";
  return (
    <form
      className="onboarding-section"
      onSubmit={(event) => {
        event.preventDefault();
        if (newSite) void liveSite.start(controller.liveAddress);
        else controller.startLiveImport();
      }}
      {...agentHandle({ handle: "sites-import-live-form" }, { role: "form", label: "Import a live website into a new site with the assistant" })}
    >
      <div className="onboarding-section-head">
        <h3 className="onboarding-section-title">{t("From a live website")}</h3>
        <p className="onboarding-section-lead">{newSite ? t("Makes a new site. This site stays as it is.") : t("Imports into this new site.")}</p>
      </div>
      <WebsiteAddressField controller={controller} disabled={liveSite.creating} t={t}
        hint={newSite ? t("The new site opens with the request written. Press Send there to start.") : t("The assistant opens with the request written. Press Send to start.")} />
      {liveSite.error ? <div className="notice error" role="alert">{liveSite.error}</div> : null}
      <div className="site-transfer-actions">
        <button type="submit" className="btn-secondary" disabled={!controller.liveAddressValid || liveSite.creating} aria-busy={liveSite.creating}
          {...agentHandle({ handle: "sites-import-live-start" }, { role: "button", label: newSite ? "Make a new site and open its assistant with the import request" : "Open the assistant with the import request" })}>
          {liveSite.creating ? <span className="site-transfer-spinner" aria-hidden="true" /> : null}
          {liveSite.creating ? t("Creating…") : t("Import with the assistant")}
        </button>
      </div>
    </form>
  );
}

/** Both import modes use the same address control; only web mode describes the draft handoff. */
function WebsiteAddressField({ controller, disabled, t, hint }: {
  controller: Pick<SiteImportController, "liveAddress" | "setLiveAddress">; disabled: boolean; t: Translate; hint?: string;
}) {
  return (
    <div className="field">
      <label className="field-label" htmlFor="sites-import-live-address">{t("Website address")}</label>
      <input id="sites-import-live-address" type="url" inputMode="url" placeholder="https://"
        value={controller.liveAddress} disabled={disabled} aria-describedby={hint === undefined ? undefined : "sites-import-live-hint"}
        onChange={(event) => controller.setLiveAddress(event.target.value)}
        {...agentHandle({ handle: "sites-import-live-address" }, { role: "field", label: "Address of the live website to import" })} />
      {hint === undefined ? null : <p className="field-hint" id="sites-import-live-hint">{hint}</p>}
    </div>
  );
}

/** "From a live website" inside the desktop app: the app's own Import tab makes the site, so this
 *  only opens it, passing the address when one is typed. An address it would refuse keeps the button off. */
function DesktopImportSource({ controller, desktop, t }: { controller: SiteImportController; desktop: DesktopImportController; t: Translate }) {
  const address = controller.liveAddress.trim();
  const refused = address !== "" && !controller.liveAddressValid;
  return (
    <form
      className="onboarding-section"
      onSubmit={(event) => {
        event.preventDefault();
        void desktop.open(address);
      }}
      {...agentHandle({ handle: "sites-import-live-form" }, { role: "form", label: "Open Tovu's Import tab for a live website" })}
    >
      <div className="onboarding-section-head">
        <h3 className="onboarding-section-title">{t("From a live website")}</h3>
        <p className="onboarding-section-lead">{t("Tovu's Import tab makes a new site from it.")}</p>
      </div>
      <WebsiteAddressField controller={controller} disabled={desktop.opening} t={t} />
      {desktop.error ? <div className="notice error" role="alert">{desktop.error}</div> : null}
      <div className="site-transfer-actions">
        <button type="submit" className="btn-secondary" disabled={refused || desktop.opening} aria-busy={desktop.opening}
          {...agentHandle({ handle: "sites-import-live-desktop" }, { role: "button", label: "Open Tovu's Import tab with this address" })}>
          {t("Open Import in Tovu")}
        </button>
      </div>
    </form>
  );
}

function importedSiteName({ current, t }: { current: SiteImport; t: Translate }): string {
  return current.newSiteName ?? t("the new site");
}

/** The finished import: its name, anything worth knowing, then the way in. */
function ImportReady({ current, t }: { current: SiteImport; t: Translate }) {
  const name = importedSiteName({ current, t });
  return (
    <div className="notice site-transfer-done" role="status">
      <span className="site-transfer-status">{interpolate({ template: t("{name} is ready."), vars: { name } })}</span>
      <CurrentImportNotices item={current} t={t} />
      {current.adminUrl ? (
        <a className="btn-primary" href={current.adminUrl} target="_blank" rel="noreferrer"
          {...agentHandle({ handle: "sites-import-open" }, { role: "link", label: "Open the imported site's admin" })}>
          {t("Open")}
        </a>
      ) : <span>{t("Start it from All sites to open its admin.")}</span>}
    </div>
  );
}

/** A copy of a site on this computer: ask whether it updates that one before anyone sets up an owner. */
function importNeedsChoice(current: SiteImport): current is SiteImport & { matches: NonNullable<SiteImport["matches"]> } {
  return current.state === "needs-owner" && Boolean(current.matches?.length);
}

/** The import just started or resumed: update-or-new when it is a copy, the new owner's password step, then Open. */
function ImportProgress({ controller, t, useUpdate, useCopyChoiceHook }: { controller: SiteImportController; t: Translate; useUpdate?: UseSiteUpdate; useCopyChoiceHook: typeof useCopyChoice }) {
  const current = controller.current;
  const { asNew, chooseNew } = useCopyChoiceHook(current?.importId);
  if (!current) return null;
  if (importNeedsChoice(current) && !asNew) {
    return <SiteCopyChoice key={current.importId} importId={current.importId} matches={current.matches} t={t} onNew={chooseNew} useUpdate={useUpdate} />;
  }
  if (current.state === "needs-owner") return <OwnerStep controller={controller} name={importedSiteName({ current, t })} t={t} />;
  if (current.state === "failed") return <div className="notice error" role="alert">{current.error ?? t("Import failed. No site was changed.")}</div>;
  if (current.state === "ready") return <ImportReady current={current} t={t} />;
  return <div className="notice" role="status">{t("Checking the archive…")}</div>;
}

/** Confirmation must match a nonempty password before the owner setup can be submitted. */
function importOwnerPasswordReady({ password, confirm }: Pick<SiteImportController, "password" | "confirm">): boolean {
  return password.length > 0 && confirm === password;
}

function OwnerStep({ controller, name, t }: { controller: SiteImportController; name: string; t: Translate }) {
  const ready = importOwnerPasswordReady(controller);
  return (
    <form
      className="onboarding-card site-transfer-owner"
      onSubmit={(event) => {
        event.preventDefault();
        void controller.completeOwner();
      }}
      {...agentHandle({ handle: "sites-import-owner-form" }, { role: "form", label: "Choose the imported site's owner password" })}
    >
      <div className="onboarding-section">
        <div className="onboarding-section-head">
          <h3 className="onboarding-section-title">{interpolate({ template: t("Choose a password for {name}"), vars: { name } })}</h3>
          <p className="onboarding-section-lead">{t("The site opens once it has an owner password. Username: admin")}</p>
        </div>
        <CurrentImportNotices item={controller.current} t={t} />
        <div className="field">
          <label className="field-label" htmlFor="sites-import-owner-password">{t("Password")}</label>
          <SecretInput label={t("Password")} id="sites-import-owner-password" autoComplete="new-password" maxLength={512} value={controller.password}
            // It appears in answer to Import or Finish setup, often above the button pressed: focus
            // brings it into view and puts the cursor where the next keystroke belongs.
            autoFocus
            disabled={controller.settingOwner} onChange={(event) => controller.setPassword(event.target.value)} />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="sites-import-owner-confirm">{t("Confirm password")}</label>
          <SecretInput label={t("Confirm password")} id="sites-import-owner-confirm" autoComplete="new-password" maxLength={512} value={controller.confirm}
            disabled={controller.settingOwner} aria-invalid={controller.passwordProblem ? true : undefined}
            aria-describedby={controller.passwordProblem ? "sites-import-owner-problem" : undefined}
            onChange={(event) => controller.setConfirm(event.target.value)} />
          {controller.passwordProblem ? <p className="field-error" id="sites-import-owner-problem">{controller.passwordProblem}</p> : null}
        </div>
        {controller.current?.hasEncryptedKeys ? (
          <div className="field">
            <label className="field-label" htmlFor="sites-import-saved-keys-password">{t("Saved keys password")}</label>
            <SecretInput label={t("Saved keys password")} id="sites-import-saved-keys-password" autoComplete="new-password" maxLength={512}
              value={controller.savedKeysPassword} disabled={controller.settingOwner}
              onChange={event => controller.setSavedKeysPassword(event.target.value)} />
          </div>
        ) : null}
        {controller.ownerError ? <div className="notice error" role="alert">{controller.ownerError}</div> : null}
        <div className="site-transfer-actions">
          <button type="submit" className="btn-primary" disabled={!ready || controller.settingOwner} aria-busy={controller.settingOwner}
            {...agentHandle({ handle: "sites-import-owner-submit" }, { role: "button", label: "Create the imported site with this password" })}>
            {controller.settingOwner ? t("Creating…") : t("Create site")}
          </button>
        </div>
      </div>
    </form>
  );
}

function ImportList({ controller, t, useAdminKitHook = useAdminKit }: { controller: SiteImportController; t: Translate; useAdminKitHook?: typeof useAdminKit }) {
  const { components: { Button } } = useAdminKitHook();
  if (controller.listError) return <div className="notice error">{controller.listError}</div>;
  if (!controller.imports) return <div className="notice">{t("Loading imports…")}</div>;
  // Each row repeats the same buttons, so every control's name carries its row's own site, source and date.
  const rowName = importRowNamer({ imports: controller.imports, t });
  return (
    <>
    <DataTable
      rows={controller.imports}
      rowKey={(item) => item.importId}
      label={t("Past imports")}
      empty={<div className="sites-empty"><p className="sites-empty-lead">{t("No imports yet.")}</p></div>}
      rowDetail={(item) => item.credentialWarnings?.length ? <div className="site-transfer-detail"><CredentialWarningList transferId={item.importId} warnings={item.credentialWarnings} rowName={rowName(item)} t={t} /></div> : null}
      columns={[
        { key: "date", header: t("Date"), cellClassName: "site-transfer-num", cell: (item) => formatTimestamp({ iso: item.createdAt }, { viewerTimeZone: VIEWER_TIME_ZONE }) },
        { key: "source", header: t("Source"), cell: (item) => "url" in item.source ? <span className="site-transfer-link" title={item.source.url}>{importSourceLabel({ source: item.source, t })}</span> : importSourceLabel({ source: item.source, t }) },
        { key: "site", header: t("New site"), cell: (item) => item.newSiteName ?? <span className="muted-cell">—</span> },
        {
          key: "status",
          header: t("Status"),
          cell: (item) => {
            const view = importStateView({ state: item.state, t });
            return <span className="site-transfer-status"><span className={view.className}>{view.label}</span><TransferNoticeTip notices={importRowNotices({ item, t })} rowName={rowName(item)} t={t} /></span>;
          },
        },
        { key: "actions", headerLabel: t("Actions"), cell: (item, index) => <ImportAction item={item} index={index} rowName={rowName(item)} controller={controller} t={t} /> },
      ]}
    />
    <ShowMoreImports nextCursor={controller.nextCursor} loading={controller.loadingMore} onLoadMore={controller.loadMore} Button={Button} label={t("Show more imports")} />
    {controller.moreError ? <div className="notice error">{controller.moreError}</div> : null}
    </>
  );
}

/** The import's warning sign: its own warnings, plus where credentials may be. @complexity O(n) warnings. */
function importRowNotices({ item, t }: { item: SiteImport; t: Translate }, _options = {}): readonly string[] {
  const warnings = item.warnings ?? [];
  if (!item.credentialWarnings?.length) return warnings;
  return [...warnings, credentialSummary({ subject: "import", warnings: item.credentialWarnings, t })];
}

/** What the import just made warns about, before its row reaches the list; never blocks its setup. */
function CurrentImportNotices({ item, t }: { item: SiteImport | null | undefined; t: Translate }) {
  if (!item) return null;
  const notices = importRowNotices({ item, t });
  if (!notices.length) return null;
  return (
    <div className="site-transfer-detail">
      <TransferNoticeTip notices={notices} t={t} />
      <CredentialWarningList transferId={item.importId} warnings={item.credentialWarnings ?? []} t={t} />
    </div>
  );
}

function ImportAction({ item, index, rowName, controller, t }: { item: SiteImport; index: number; rowName: string; controller: SiteImportController; t: Translate }) {
  if (item.state === "needs-owner") {
    return (
      <button type="button" className="btn-secondary" aria-label={rowControlName({ label: t("Finish setup"), rowName })} onClick={() => controller.resume({ item: item })}
        {...agentHandle({ handle: `sites-import-${index + 1}-finish` }, { role: "button", label: "Finish this import's owner password step" })}>
        {t("Finish setup")}
      </button>
    );
  }
  if (item.state === "ready" && item.adminUrl) {
    return (
      <a className="btn-secondary" href={item.adminUrl} target="_blank" rel="noreferrer" aria-label={rowControlName({ label: t("Open"), rowName })}
        {...agentHandle({ handle: `sites-import-${index + 1}-open` }, { role: "link", label: "Open this imported site's admin" })}>
        {t("Open")}
      </a>
    );
  }
  return <span className="muted-cell">—</span>;
}

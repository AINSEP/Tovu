import { ConfirmDialog } from "@jini-ai/admin/react";
import { agentHandle, buildAgentListHandles } from "@jini-ai/core/agent-handles";
import { interpolate, type Translate } from "@jini-ai/core/text";
import { useState } from "react";

import { distinctRowNames, rowControlName } from "../../lib/distinct-row-names";
import type { SiteCopyMatch } from "./hooks/site-transfer-dependencies.hooks";
import type { SiteUpdateRow } from "./hooks/site-update-port.hooks";
import { useWiredSiteUpdate, type SiteUpdateController } from "./hooks/use-site-update.hooks";
import { blockedReasonText, groupUpdateRows, isUpToDate, updateItemName, updateTypeName, type SiteUpdateGroup } from "./site-update-rules";

/**
 * @file "Update my copy or make a new site", shown when an uploaded archive is a copy of a site on
 * this computer, and the review that follows. Nothing is preselected: updating and copying are both
 * reasonable, and only the owner knows which one they meant.
 */

export type UseSiteUpdate = (required: { importId: string; t: Translate }) => SiteUpdateController;

function LoadingLabel({ text }: { text: string }) {
  return <span className="site-transfer-status" role="status"><span className="site-transfer-spinner" aria-hidden="true" />{text}</span>;
}

/** Only the site whose admin is open can be updated here, so other matches say where to go instead. */
function OtherMatches({ matches, t }: { matches: readonly SiteCopyMatch[]; t: Translate }) {
  if (matches.length === 0) return null;
  return (
    <ul className="site-update-others">
      {matches.map((match) => (
        <li key={`${match.siteId} ${match.name}`}>{interpolate({ template: t("To update {name}, open it and import this file there."), vars: { name: match.name } })}</li>
      ))}
    </ul>
  );
}

/** The choice itself. `onNew` continues to the ordinary owner-password step. */
export function SiteCopyChoice({ importId, matches, t, onNew, useUpdate = useWiredSiteUpdate }: {
  importId: string; matches: readonly SiteCopyMatch[]; t: Translate; onNew: () => void; useUpdate?: UseSiteUpdate;
}) {
  const controller = useUpdate({ importId, t });
  const here = matches.find((match) => match.current);
  if (controller.phase !== "idle") return <SiteUpdateReview controller={controller} name={here?.name ?? t("your site")} t={t} />;
  return (
    <section className="onboarding-card site-update" aria-labelledby="site-update-choice">
      <div className="onboarding-section">
        <div className="onboarding-section-head">
          <h3 id="site-update-choice" className="onboarding-section-title">{t("You already have a copy of this site")}</h3>
          <p className="onboarding-section-lead">
            {here
              ? interpolate({ template: t("Bring its changes into {name}, or keep it separate as a new site."), vars: { name: here.name } })
              : t("Make a new site from this file, or open the copy you want to update.")}
          </p>
        </div>
        <OtherMatches matches={matches.filter((match) => match !== here)} t={t} />
        <div className="site-transfer-actions">
          {here ? (
            <button type="button" className="btn-secondary" onClick={() => void controller.review()}
              {...agentHandle({ handle: "sites-import-update-copy" }, { role: "button", label: "Review changes for updating this site from the imported copy" })}>
              {t("Update my copy")}
            </button>
          ) : null}
          <button type="button" className="btn-secondary" onClick={onNew}
            {...agentHandle({ handle: "sites-import-make-new" }, { role: "button", label: "Make a new site from the imported copy" })}>
            {t("Make a new site")}
          </button>
        </div>
      </div>
    </section>
  );
}

/** Native radios: arrow keys, one tab stop per item, and the choice is announced with the item's name. */
function ConflictChoice({ row, rowName, handle, controller, busy, t }: { row: SiteUpdateRow; rowName: string; handle: string; controller: SiteUpdateController; busy: boolean; t: Translate }) {
  const theirs = controller.theirs.has(row.key);
  const option = (side: "mine" | "theirs", label: string) => (
    <label className="site-update-side">
      <input type="radio" name={`site-update ${row.key}`} checked={(side === "theirs") === theirs} disabled={busy} onChange={() => controller.choose({ key: row.key, side })}
        {...agentHandle({ handle: `${handle}-${side}` }, { role: "button", label: `${label}: ${rowName}` })} />
      {label}
    </label>
  );
  return (
    <div className="site-update-sides" role="radiogroup" aria-label={rowName}>
      {option("mine", t("Keep mine"))}
      {option("theirs", t("Use theirs"))}
    </div>
  );
}

function TrashAction({ row, rowName, handle, controller, busy, t }: { row: SiteUpdateRow; rowName: string; handle: string; controller: SiteUpdateController; busy: boolean; t: Translate }) {
  if (controller.trashed.has(row.key)) return <span className="site-update-reason" role="status">{t("Moved to Trash")}</span>;
  if (!row.trash) return null;
  const moving = controller.trashingKey === row.key;
  return (
    <button type="button" className="btn-secondary" disabled={busy || controller.trashingKey !== null} aria-busy={moving}
      aria-label={rowControlName({ label: t("Move to Trash"), rowName })} onClick={() => void controller.moveToTrash({ row })}
      {...agentHandle({ handle }, { role: "button", label: `Move ${rowName} to Trash` })}>
      {t("Move to Trash")}
    </button>
  );
}

function UpdateGroup({ group, controller, busy, t }: { group: SiteUpdateGroup; controller: SiteUpdateController; busy: boolean; t: Translate }) {
  // Two items can share a title, and their controls must still read apart.
  const names = distinctRowNames({ rows: group.rows.map((row) => ({ id: row.key, name: updateItemName({ row, t }) })) });
  const handles = buildAgentListHandles({ prefix: `sites-import-update-${group.state}`, ids: group.rows.map((row) => row.key) });
  return (
    <section className="onboarding-section" aria-labelledby={`site-update-${group.state}`}>
      <div className="onboarding-section-head">
        <h4 id={`site-update-${group.state}`} className="site-update-group-title">{t(group.title)} <span className="site-update-count">{group.rows.length}</span></h4>
        <p className="onboarding-section-lead">{t(group.lead)}</p>
      </div>
      <ul className="site-update-list">
        {group.rows.map((row, index) => {
          const rowName = names.get(row.key) ?? updateItemName({ row, t });
          return (
            <li key={row.key} className="site-update-row">
              <div className="site-update-item">
                <span className="site-update-name">{updateItemName({ row, t })}</span>
                {row.label === null ? null : <span className="site-update-type">{updateTypeName({ entityType: row.entityType, t })}</span>}
                {row.state === "blocked" && row.reason ? <p className="site-update-reason">{blockedReasonText({ reason: row.reason, t })}</p> : null}
              </div>
              {row.state === "conflict" ? <ConflictChoice row={row} rowName={rowName} handle={handles[index]!} controller={controller} busy={busy} t={t} /> : null}
              {row.state === "removed" ? <TrashAction row={row} rowName={rowName} handle={handles[index]!} controller={controller} busy={busy} t={t} /> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function UpdateMessages({ controller, t }: { controller: SiteUpdateController; t: Translate }) {
  const { error, notice, result, preview } = controller;
  return (
    <>
      {error ? <div className="notice error" role="alert">{error}</div> : null}
      {notice ? <div className="notice warning" role="status">{notice}</div> : null}
      {result ? (
        <div className="notice" role="status">
          {result.changed === null ? t("Your copy is updated.") : interpolate({ template: t("Your copy is updated. Items changed: {count}."), vars: { count: String(result.changed) } })}
        </div>
      ) : null}
      {preview && preview.code.length > 0 ? (
        <div className="notice warning">{t("Code from this copy won't be installed")}: {preview.code.join(", ")}</div>
      ) : null}
    </>
  );
}

function UpdateActions({ controller, t }: { controller: SiteUpdateController; t: Translate }) {
  const { phase } = controller;
  if (phase === "applying") return <LoadingLabel text={t("Updating your copy…")} />;
  const busy = phase !== "review";
  return (
    <div className="site-transfer-actions">
      {controller.canApply ? (
        <button type="button" className="btn-primary" disabled={busy} aria-busy={phase === "preparing"} onClick={() => void controller.apply()}
          {...agentHandle({ handle: "sites-import-update-apply" }, { role: "button", label: "Apply the reviewed updates to this site" })}>
          {phase === "preparing" ? <span className="site-transfer-spinner" aria-hidden="true" /> : null}
          {t("Apply updates")}
        </button>
      ) : null}
      <button type="button" className="btn-secondary" disabled={busy} onClick={() => void controller.review()}
        {...agentHandle({ handle: "sites-import-update-refresh" }, { role: "button", label: "Compare the two copies again" })}>
        {t("Check again")}
      </button>
    </div>
  );
}

/** The differences between the two copies, then one Apply. Lists scroll with the page: every item
 *  the update touches must be reachable before it is accepted. @complexity O(rows). */
export function SiteUpdateReview({ controller, name, t }: { controller: SiteUpdateController; name: string; t: Translate }) {
  // Unchanged items are only counted: there is nothing to do with them.
  const rows = controller.preview?.rows ?? [];
  const groups = groupUpdateRows({ rows });
  const same = rows.filter((row) => row.state === "unchanged").length;
  const busy = controller.phase !== "review";
  return (
    <section className="onboarding-card site-update" aria-labelledby="site-update-review" aria-busy={busy}>
      <div className="onboarding-section">
        <div className="onboarding-section-head">
          <h3 id="site-update-review" className="onboarding-section-title">{interpolate({ template: t("Review changes for {name}"), vars: { name } })}</h3>
          {controller.preview ? <p className="onboarding-section-lead">{interpolate({ template: t("Already the same: {count}"), vars: { count: String(same) } })}</p> : null}
        </div>
        <UpdateMessages controller={controller} t={t} />
        {controller.phase === "loading" ? <LoadingLabel text={t("Comparing the two copies…")} /> : null}
        {controller.preview && isUpToDate({ rows }) ? <p className="site-update-reason">{t("Your copy is up to date")}</p> : null}
      </div>
      {groups.map((group) => <UpdateGroup key={group.state} group={group} controller={controller} busy={busy} t={t} />)}
      <div className="onboarding-section"><UpdateActions controller={controller} t={t} /></div>
      <ConfirmDialog {...controller.applyDialog} agentHandle="sites-import-update-confirm" />
      <ConfirmDialog {...controller.trashDialog} agentHandle="sites-import-update-trash" agentMayConfirm={false} />
    </section>
  );
}

/** Whether this import still has to be asked about. The choice is remembered per import only. */
export function useCopyChoice(importId: string | undefined): { asNew: boolean; chooseNew: () => void } {
  const [chosen, setChosen] = useState<string | null>(null);
  return { asNew: chosen !== null && chosen === importId, chooseNew: () => setChosen(importId ?? null) };
}

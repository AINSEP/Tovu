import { useRef } from 'react';
import { siteCardParentFolder } from './SiteGrid.hooks.js';
import { namePasteHandler } from '../contracts/site-name.js';
/**
 * The site grid: one card per website, and each card's inline delete-confirm overlay. Split out
 * of `App.tsx` as its own module — this family has a small, self-contained props surface
 * (`projects`, `onOpen`, `onDelete`) and no dependency on anything else `App.tsx` renders, which is
 * what makes it a real ownership boundary rather than just a line-count split.
 *
 * **The dashed add-tile that used to lead this grid is gone, and it was redundant rather than
 * merely surplus.** Its `onClick` was the same zero-argument `openCreateWebsite` the header's
 * primary button already calls — the identical handler, from the identical props chain — so the two
 * controls did exactly one thing between them. Its subtitle described the CREATE path too, which
 * made it read as a third, distinct option when it was really a duplicate of one. The header row is
 * now the single place those actions live: Rescan, then add-an-existing-website, then create.
 *
 * **The card's frame is Jini's `SiteCard`, shared with the web admin's Sites page (2026-11-06).** This
 * file fills its slots, so what each control does stays here; the layout rules below are that
 * component's now. `useSiteListView` picks which cards show and in what order, `useSiteListPrefs`
 * remembers the choices. Hiding only takes a card off the list, the site stays on disk.
 *
 * The tile was also the de-facto empty state, so removing it alone would have left an operator with
 * no websites looking at nothing at all. `ProjectsBody` (`App.tsx`) renders an explicit empty state
 * instead — this grid is only ever asked to draw cards.
 *
 * **Every action a card carries is always visible in the card body**, not overlaid on the preview
 * image and not revealed by hover. The ⋮ and the trash used to sit on the
 * screenshot and appear on hover; an operator could not see what a card could do without pointing at
 * it, and on a touchpad or by keyboard that is a control you have to go looking for.
 *
 * The layout is the owner's, after four rounds: the ⋮ level with the site name at the card's right
 * edge, "SQLite" under the name and the status ("● Stopped") under the ⋮, then Start/Stop on its
 * own row at the left with Restart on that same row at the right edge. So the body is two rows —
 * the head (a 2x2 grid: name | ⋮, SQLite | status) and `CardActions` (the ⏻ and Restart buttons) —
 * which is what lets the ⋮ share a line with the name without either one being positioned on top of
 * the other. (Before 2026-10-06 Start/Stop and Restart were stacked under the ⋮ in a right-hand
 * column, and the status sat on its own line under the name.)
 *
 * **The right-hand side carries exactly one icon control: the ⋮ menu.** Delete used to be its own
 * always-visible trash button beside Start/Stop; the owner's own reason for pulling it inside the
 * menu is misclicks — a destructive control next to a button pressed often is too easy to hit by
 * accident. It is a `role="menuitem"` in `SiteCardMenu` now, and it still opens the exact same
 * confirm overlay before anything happens. Start/Stop is a ⏻ glyph filled with `.button--create` —
 * the header's "Create website" fill — while the site is on (owner 2026-10-30). Nothing is reachable two ways, which is the rule that keeps the column readable as it
 * grows.
 */
import { SiteCard as SiteCardFrame, SiteCardPin, SiteCardStatus, SiteListToolbar, useSiteListView, cardOpenProps, closeMenuThen, duplicateDisplayNames, type SiteListController } from '@jini-ai/ui/site-card';
import { useDeleteConfirmation } from './App.hooks.js';
import { useDismissibleDropdown } from '@jini-ai/ui/browser';
import { useWiredSiteListPrefs } from './use-site-list-prefs.hooks.js';
import { useSiteRename, renameInputKeyDown, showsInvalidNameHint } from './use-site-rename.hooks.js';
import { useSiteActions } from './use-site-actions.hooks.js';
import { codeSpans, externalStopConfirm, powerControl, useSitePower } from './use-site-power.hooks.js';
import { useSiteLocate } from './use-site-locate.hooks.js';
import { useSitePreview } from './use-site-preview.hooks.js';
import { locatedSiteUpdater, cardOpenClass, siteCardTone, cardOverlay, databaseLabel, deleteActionCopy, isCardOpenable, type CardOverlayMode, type DeleteActionCopy } from './SiteGrid.hooks.js';
import { STATUS_LABEL } from './site-status.js';
import { siteCardStatus, sitePortPresentation } from './site-port.rules.js';
import type { SiteRecord } from '../contracts/project.js';
import type { SiteRenameState } from './use-site-rename.hooks.js';
import type { SiteActions } from './use-site-actions.hooks.js';
import type { SitePower } from './use-site-power.hooks.js';
import type { SiteLocate } from './use-site-locate.hooks.js';
import { ResourceSiteFigure } from './ResourcesPanel.js';
import { ToolIcon } from './tool-icons.js';

/**
 * `useDeleteState` is the delete-confirm hook itself, defaulted to the real one — the function,
 * never its result. Written as `useDeleteState = useDeleteConfirmation({ onDelete })` it would only
 * run when a caller omitted the prop, so hook order would vary by call site; as written it is
 * called unconditionally below and the order is fixed.
 *
 * Worth injecting here because this grid has three visually distinct states — idle, confirming,
 * and deleting-with-an-error — and only the first is reachable without driving an async delete to
 * completion. A stub renders any of them directly. `typeof useDeleteConfirmation` is the type on
 * purpose: a stub that forgets `deletingId`, or takes no `onDelete`, fails `npm run typecheck`.
 *
 * The private components below (`SiteCard`, `CardConfirmOverlay`) take no hooks of their own
 * and are not exported, so there is nothing to inject into them and no way for a test to mount
 * them directly — they are exercised through this grid, which is the boundary that owns them.
 */
export interface SiteGridProps {
  projects: readonly SiteRecord[];
  onOpen: (id: string) => void;
  onDelete: (id: string) => Promise<void>;
  /** Called with main's refreshed record after a rename, so the caller can refresh its list. */
  onRenamed?: (record: SiteRecord) => void;
  /** Called with main's refreshed record after a start or a stop, for the same reason `onRenamed`
   *  exists: the 4s poll would get there eventually, and "eventually" is up to four seconds of a
   *  stopped site still reading `Running`. See `use-site-power.hooks.ts`. */
  onSiteUpdated?: (record: SiteRecord, previousId?: string) => void;
  useDeleteState?: typeof useDeleteConfirmation;
  useRenameState?: typeof useSiteRename;
  /** The ⋮ menu's Open-in-browser implementation. Injectable for the same reason `useDeleteState`
   *  is — see `use-site-actions.hooks.ts` on why it calls the bridge directly rather than arriving
   *  as a prop from `App.tsx`. */
  useActions?: typeof useSiteActions;
  /** The card's Start/Stop. Injectable for the same reason, and the one a test reaches for to
   *  render a mid-transition card without driving a real site's boot. */
  usePower?: typeof useSitePower;
  /** A missing-folder card's Locate. Injectable for the same reason as the others. */
  useLocate?: typeof useSiteLocate;
  /** Each card's preview-capture URL. Defaults to the bridge-backed `useSitePreview`; injectable for
   *  the same reason as the others, so a test can render a card with a capture. */
  usePreview?: typeof useSitePreview;
  /** This window's sort, pins and hidden sites. Injectable for the same reason as the others. */
  useListPrefs?: typeof useWiredSiteListPrefs; useSiteListViewHook?: typeof useSiteListView;
}

export function SiteGrid({ projects, onOpen, onDelete, onRenamed, onSiteUpdated,
  useDeleteState = useDeleteConfirmation, useRenameState = useSiteRename, useActions = useSiteActions,
  usePower = useSitePower, useLocate = useSiteLocate, usePreview = useSitePreview,
  useListPrefs = useWiredSiteListPrefs, useSiteListViewHook = useSiteListView,
}: SiteGridProps, _options = {}) {
  const { pendingId, deletingId, deleteError, requestDelete, cancelDelete, confirmDelete } =
    useDeleteState({ onDelete });
  const rename = useRenameState({}, { onRenamed });
  const actions = useActions();
  // Start opens the site once it is running, through the very `onOpen` a card click calls — see
  // `runPowerToggle`.
  const power = usePower({}, { onSiteUpdated, onStarted: onOpen });
  const preferences = useListPrefs();
  const latestPrefs = useRef(preferences);
  latestPrefs.current = preferences;
  const locate = useLocate({}, { onLocated: locatedSiteUpdater({ readPrefs: () => latestPrefs.current, onSiteUpdated }) });
  const { prefs, onPrefsChange } = preferences;
  const list = useSiteListViewHook({
    items: projects.map((project) => ({ id: project.id, name: project.displayName, createdAt: project.createdAt, running: project.status === 'running', project })),
    prefs,
    onPrefsChange,
  });
  const duplicateNames = duplicateDisplayNames({ projects });

  return (
    <>
      <SiteListToolbar list={list} copy={siteListCopy(list)} />
      <AllHiddenNotice visibleCount={list.visible.length} />
      <div className="grid">
      {list.visible.map(({ project }) => (
        <SiteCard
          key={project.id}
          project={project} list={list}
          showParent={duplicateNames.has(project.displayName)}
          overlay={overlayForCard({ id: project.id, pendingId, renamingId: rename.renamingId, confirmingStopId: power.confirmingStopId })}
          deleting={deletingId === project.id} deleteError={deleteError}
          rename={rename} onOpen={onOpen}
          actions={actions} power={power} locate={locate}
          onRequestDelete={(id) => requestDelete({ id })}
          onCancelDelete={cancelDelete} onConfirmDelete={(id) => confirmDelete({ id })}
          usePreview={usePreview}
        />
      ))}
      </div>
    </>
  );
}

/** Which overlay a card shows; an absent stop-confirmation id reads as "none confirming". @complexity O(1). */
function overlayForCard({ id, pendingId, renamingId, confirmingStopId }: { id: string; pendingId: string | null; renamingId: string | null; confirmingStopId: string | null | undefined }): CardOverlayMode {
  return cardOverlay({ id, pendingDeleteId: pendingId, renamingId }, { confirmingStopId: confirmingStopId ?? null });
}

/** The empty-list hint, shown only when every website is hidden. @complexity O(1). */
function AllHiddenNotice({ visibleCount }: { visibleCount: number }) {
  if (visibleCount !== 0) return null;
  return <p className="site-list__empty">Every website is hidden. Open Hidden to bring one back.</p>;
}

/** Every word on the list's toolbar. @complexity O(1). */
function siteListCopy(list: Pick<SiteListController<unknown>, 'allCount' | 'hiddenCount'>) {
  return {
    views: 'Which websites to show',
    pinnedRecent: 'Recent + Pinned',
    all: `All websites (${list.allCount})`,
    hidden: `Hidden (${list.hiddenCount})`,
    sortBy: 'Sort by',
    recent: 'Most recent',
    oldest: 'Oldest',
    name: 'A-Z',
  };
}

type SiteCardList = Pick<SiteListController<unknown>, 'isPinned' | 'togglePin' | 'isHidden' | 'toggleHidden'>;

function SiteCard({
  project,
  list,
  showParent,
  overlay,
  deleting,
  deleteError,
  rename,
  onOpen,
  actions,
  power,
  locate,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
  usePreview = useSitePreview,
}: {
  project: SiteRecord;
  list: SiteCardList;
  showParent: boolean;
  overlay: CardOverlayMode;
  deleting: boolean;
  deleteError: string | null;
  rename: SiteRenameState;
  onOpen: (id: string) => void;
  actions: SiteActions;
  power: SitePower;
  locate: SiteLocate;
  onRequestDelete: (id: string) => void;
  onCancelDelete: () => void;
  onConfirmDelete: (id: string) => Promise<void>;
  usePreview?: typeof useSitePreview;
}) {
  // ANY overlay makes the card inert, which is why the two are one value rather than two booleans:
  // the click that commits or dismisses an overlay must not also open the site underneath it, and
  // that is true of the rename form for exactly the reason it is true of the delete confirmation.
  const openable = isCardOpenable({ project, confirming: overlay !== null });
  // All five open-affordance attributes from one decision — see `cardOpenProps`.
  const openProps = cardOpenProps({ openable, onOpen: () => onOpen(project.id) });
  // What this card's destructive control means for THIS project — a delete that erases the folder,
  // or a removal that only drops the card. See `deleteActionCopy`'s own doc on why one word for
  // both would be a lie in whichever direction the operator happened to read it.
  const copy = deleteActionCopy(project);
  // `null` until main has actually captured this site once (or the fetch is still in flight) — see
  // `use-site-preview.hooks.ts`.
  const previewUrl = usePreview({ id: project.id, previewVersion: project.previewVersion });
  // The polled status, or the transition THIS window started and is still waiting on — see
  // `use-site-power.hooks.ts` on why the local half exists and why it is never the whole answer.
  const status = power.statusOf(project);
  const powerError = power.errorOf({ id: project.id });
  const connection = sitePortPresentation({ port: project.port, status });
  const statusCopy = siteCardStatus({ project, connection });
  const parentFolder = siteCardParentFolder({ installDir: project.installDir });

  // The inline panel owns the card; its actions must not share space with the menu trigger, and the
  // card is inert under it.
  const pinned = list.isPinned(project.id);
  const pinLabel = `${pinned ? 'Unpin' : 'Pin'} ${project.displayName}`;
  const menu = overlay === null ? (
    <>
      <SiteCardPin pinned={pinned} label={pinLabel} onToggle={() => list.togglePin(project.id)} />
      <SiteCardMenu
        project={project}
        status={status}
        copy={copy}
        hidden={list.isHidden(project.id)}
        onToggleHidden={() => list.toggleHidden(project.id)}
        onRename={() => rename.startRename(project)}
        onRequestDelete={onRequestDelete}
        actions={actions}
      />
    </>
  ) : null;

  // A capture exists once main has seen this site running, in this app or another one, this run or a
  // prior one. Until then, and as the fallback if a capture failed, the tile is a neutral placeholder,
  // never the port: owner 2026-10-13, "shouldn't I see a preview of the actual site where it says
  // 3000?" The address lives in the status line's title. The tile's fixed aspect ratio means the image
  // landing causes no layout jump. See `use-site-preview.hooks.ts` and `site-preview-store.ts` for why
  // the record carries only a version token, never bytes.
  //
  // The head is a 2x2 grid: name | ⋮ on row 1, "SQLite" | status on row 2. Grid auto-placement fills
  // it in DOM order, so the slot order IS the layout, and also the reading and Tab order, which is
  // why the ⋮ comes second rather than last.
  return (
    <SiteCardFrame
      name={project.displayName}
      className={`card is-${status} ${cardOpenClass({ openable })}`}
      {...openProps}
      previewSrc={previewUrl}
      nameDetail={showParent ? <p className="card__parent" title={project.installDir}>{parentFolder}</p> : null}
      menu={menu}
      details={(
        <>
          {databaseLabel(project)}
          {project.templateVersion && <> · Tovu {project.templateVersion}</>}
        </>
      )}
      status={<SiteCardStatus label={STATUS_LABEL[status]} tone={siteCardTone({ status })} title={statusCopy.title} />}
      notes={<SiteCardNotes project={project} detail={statusCopy.detail} powerError={powerError} locate={locate} />}
      actions={(
        <CardActions
          project={project}
          status={status}
          power={power}
          locate={locate}
          onRequestDelete={onRequestDelete}
        />
      )}
      overlay={(
        <CardOverlays
          project={project}
          overlay={overlay}
          rename={rename}
          copy={copy}
          deleting={deleting}
          deleteError={deleteError}
          power={power}
          onCancelDelete={onCancelDelete}
          onConfirmDelete={onConfirmDelete}
        />
      )}
    />
  );
}

/** What the card says beyond the head's four cells. Each spans both columns, via Jini's head rule. */
function SiteCardNotes({ project, detail, powerError, locate }: { project: SiteRecord; detail: string | null | undefined; powerError: string | null | undefined; locate: SiteLocate }) {
  return (
    <>
      {/* The failure reason left the status line when the status moved into the narrow right column:
          unbounded text there would squeeze the name's column to nothing. "Running in Web (port N)"
          is not shown here any more — it moved into the status's title; see `siteCardStatus`. */}
      {detail && <p className="card__detail" title={detail}>{detail}</p>}
      {project.status === 'provisioning' && <span className="card__draft">Provisioning setup</span>}
      {/* Main's own sentence, verbatim, when a start or a stop was refused. In the body rather
          than an overlay: nothing is pending, the card is still openable, and the failure is one
          fact about it rather than a question to answer. */}
      {powerError && <p className="card__actionerror">{powerError}</p>}
      <ResourceSiteFigure project={project} />
      <MissingFolderNotice project={project} locate={locate} />
    </>
  );
}

/** Inline card panels share the same inert-card boundary and add no wrapper to the DOM. */
function CardOverlays({ project, overlay, rename, copy, deleting, deleteError, power, onCancelDelete, onConfirmDelete }: {
  project: SiteRecord;
  overlay: CardOverlayMode;
  rename: SiteRenameState;
  copy: DeleteActionCopy;
  deleting: boolean;
  deleteError: string | null;
  power: SitePower;
  onCancelDelete: () => void;
  onConfirmDelete: (id: string) => Promise<void>;
}) {
  return <>
    {overlay === 'rename' && <CardRenameOverlay project={project} rename={rename} />}
    {overlay === 'confirm' && (
      <CardConfirmOverlay
        project={project}
        copy={copy}
        busy={deleting}
        error={deleteError}
        onCancel={onCancelDelete}
        onConfirm={onConfirmDelete}
      />
    )}
    {/* Stop for a site another process serves (`npm run dev`) — owner 2026-10-13. The overlay
        closes on confirm; the card's own button then reads "Stopping…" and any refusal shows
        on the card's error line, exactly as an ordinary Stop's does. */}
    {overlay === 'stop' && (
      <CardConfirmOverlay
        project={project}
        copy={externalStopConfirm({ project }) ?? copy}
        busy={false}
        error={null}
        onCancel={() => power.cancelStop?.()}
        onConfirm={async () => power.confirmStop?.(project)}
      />
    )}
  </>;
}

/**
 * The body lines of a card whose folder is gone. Only for a folder main could not find on its own —
 * every rename it can prove it has already healed (`tracked-site-relocation.ts`). Locate / Remove sit in the
 * action column; a refused Locate's reason, main's own sentence, shows here.
 */
function MissingFolderNotice({ project, locate }: { project: SiteRecord; locate: SiteLocate }) {
  const error = locate.errorOf({ id: project.id });
  return (
    <>
      {project.folderMissing && <p className="card__missing">Folder moved or not a site</p>}
      {error && <p className="card__actionerror">{error}</p>}
    </>
  );
}

/**
 * `role="group"` rather than left as a static `<div>`: this element carries its own click/keydown
 * handlers (to stop them bubbling — see below), and a static element with interactive handlers is
 * exactly what `noStaticElementInteractions` flags. A group of controls is what this actually is,
 * so the role also tells assistive tech the truth about it, not only the linter.
 *
 * Stops both handlers rather than only onClick: the card is a keyboard-activated open target too,
 * so Enter or Space inside the confirmation would otherwise open the project underneath it.
 */
function CardConfirmOverlay({
  project,
  copy,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  project: SiteRecord;
  copy: Pick<DeleteActionCopy, 'confirmTitle' | 'confirmBody' | 'confirmButtonLabel' | 'confirmButtonBusyLabel' | 'confirmButtonClass'>;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (id: string) => Promise<void>;
}) {
  return (
    <div
      className="card__confirm"
      role="group"
      aria-label={copy.confirmTitle}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <p className="card__confirmtitle">{copy.confirmTitle}</p>
      <p className="card__confirmbody">
        {codeSpans({ text: copy.confirmBody }).map((part, index) => (part.code ? <code key={index}>{part.text}</code> : part.text))}
      </p>
      {error && <p className="card__confirmerror" role="alert">{error}</p>}
      <div className="card__confirmacts">
        <button type="button" className="button button--quiet" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button
          type="button"
          className={copy.confirmButtonClass}
          onClick={() => void onConfirm(project.id)}
          disabled={busy}
        >
          {busy ? copy.confirmButtonBusyLabel : copy.confirmButtonLabel}
        </button>
      </div>
    </div>
  );
}

/**
 * A card's button row, under the text: Start/Stop at the left, Restart on the same row at the right
 * edge — always visible, in the card body, never on the preview image.
 *
 * **The order here is the owner's, and it is the order on screen.** This was a bottom-pinned
 * horizontal row (Start/Stop at the left, ⋮ pushed right), then a right-hand column (⋮ level with
 * the name, Stop and Restart stacked under it). On 2026-10-06 they kept the ⋮ where it was but
 * asked for Start/Stop under the "SQLite" line on the left, and Restart on that same row aligned
 * right — so the ⋮ moved out to `SiteCard`'s `.card__head` and this is a row again. Nothing about
 * what any control DOES changed — only where it lands, in `.card__actions`' own CSS and in the
 * order these are written below, which must keep matching the visual order or the Tab key stops
 * agreeing with the eye.
 *
 * **Always visible is the whole point.** These were hover-revealed overlays on the screenshot, and
 * the operator's own words for why that was wrong are "that way you see it whether you hover or
 * not". A hover-revealed control is invisible to anyone reading the screen rather than pointing at
 * it, and on a trackpad it is a control you have to go hunting for.
 *
 * **`role="group"` with both event handlers stopped**, the identical contract `CardConfirmOverlay`
 * and `SiteCardMenu` document and for the identical reason: the card is an open target for clicks
 * AND for keys, so every event that starts in this row must stop in it, or pressing Start would
 * also open the site in a tab. The grouping moved with the controls; it was not dropped when the
 * column became a row again.
 *
 * **No icon controls here.** Delete moved inside the ⋮ menu — see `SiteCardMenu`'s own doc — so
 * this row carries no standalone trash button at all, hover-revealed or not: the owner's reason is
 * misclicks, a destructive control beside a button pressed often.
 *
 * **Start/Stop and Restart are glyphs (owner 2026-10-30)**, the toolbar's 20px icon buttons: one ⏻
 * that is outlined while the site is off and filled in the accent (`.button--create`, the header's
 * "Create website" fill) while it is on, and a ⏻ inside a circular arrow for Restart. The verb
 * ("Start", "Stopping…") lives in the `aria-label` and the sentence in a Jini tooltip; mid-transition
 * the ⏻ pulses (`aria-busy`) and the status beside it says "Starting"/"Stopping". Locate…/Remove stay
 * text.
 *
 * @complexity O(1) — at most two conditional buttons plus Restart.
 */
function CardActions({
  project,
  status,
  power,
  locate,
  onRequestDelete,
}: {
  project: SiteRecord;
  status: SiteRecord['status'];
  power: SitePower;
  locate: SiteLocate;
  onRequestDelete: (id: string) => void;
}) {
  // `null` for `provisioning`/`blocked` — a site with nothing to start yet, or ever. See
  // `powerControl`'s own doc on why that is no button rather than a disabled one.
  const control = powerControl({ status }, { external: Boolean(project.externalUrl) && !project.externalLauncher });
  const restart = power.restartControlOf?.(project);

  return (
    <div
      className="jini-site-card__actions"
      role="group"
      aria-label={`Actions for ${project.displayName}`}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {/* A missing folder gets Locate / Remove INSTEAD of Start: `tovu serve` on a folder that is
          not there can only fail. Remove goes through the same confirm overlay as the ⋮ entry. */}
      {project.folderMissing ? (
        <>
          <button
            type="button"
            className="button button--create card__power"
            disabled={locate.locatingId === project.id}
            aria-label={`Locate the folder for ${project.displayName}`}
            onClick={() => void locate.locate({ id: project.id })}
          >
            {locate.locatingId === project.id ? 'Locating…' : 'Locate…'}
          </button>
          <button type="button" className="button button--quiet" onClick={() => onRequestDelete(project.id)}>
            Remove
          </button>
        </>
      ) : control && (
        <button
          type="button"
          // Filled in the accent (`.button--create`) while on, outlined (`.button--quiet`) while off.
          className={`button ${control.on ? 'button--create' : 'button--quiet'} button--icon card__power jini-tooltip`}
          data-tooltip={control.tooltip}
          // Disabled mid-transition rather than hidden: a row that reflows under the pointer is how
          // a second click lands on Restart beside it.
          disabled={control.action === null}
          aria-busy={control.busy}
          aria-label={`${control.label} ${project.displayName}`}
          onClick={() => void power.toggle(project)}
        >
          <ToolIcon kind="power" />
        </button>
      )}
      {/* Last, and pushed to the row's right edge by `.card__restart` — on its own as well as
          beside Start/Stop. */}
      {restart && (
        <button
          type="button"
          className="button button--quiet button--icon card__power card__restart jini-tooltip"
          data-tooltip={restart.tooltip}
          disabled={restart.disabled}
          aria-busy={restart.busy}
          aria-label={restart.ariaLabel}
          onClick={() => void power.restart(project)}
        >
          <ToolIcon kind="restart" />
        </button>
      )}
    </div>
  );
}

/**
 * A card's ⋮ overflow menu — the card's only icon control now.
 *
 * **Its own component, following `CardConfirmOverlay`'s precedent rather than the complexity
 * gate.** Two independent reasons, both structural. First, it carries the identical event contract
 * `CardConfirmOverlay` documents: the card is a click target AND a keyboard-activated open target,
 * so a click inside this menu would otherwise open the site underneath it — the same swallowing
 * problem, and the same fix. Second, `SiteCard` holds no local state at all; every flag it renders
 * arrives as a prop from the grid's hooks. A menu needs open/closed state, and introducing this
 * component's first `useState` for a concern that is not the card's job is the smell, independent
 * of any number.
 *
 * `useDismissibleDropdown` rather than a hand-rolled outside-click listener: the top nav's two
 * dropdowns already share it, and it was extracted precisely because that behaviour was duplicated.
 * Re-implementing it here is the difference between a menu and a menu bug.
 *
 * Markup matches `SettingsControl`'s contract (`App.tsx`) — `aria-expanded`, `aria-haspopup`,
 * `role="menu"` with `role="menuitem"` children — so the app has one menu pattern, not two.
 *
 * Entries render only when their action is both possible and meaningful: `openInBrowser` for a
 * running site only. An entry that is present but inert teaches the operator that this menu's items
 * sometimes do nothing, which is worse than a shorter menu. Delete/Remove is the one entry that is
 * always present — a card must always have a way to leave the grid.
 *
 * **Delete moved in here from its own always-visible trash button, on the owner's own request,
 * after seeing that layout.** Their stated reason is misclicks: a destructive control sitting next
 * to Start, a button pressed often, was too easy to hit by accident. The move changes nothing about
 * WHAT the entry does — it still only calls `onRequestDelete`, exactly as the old button did, so the
 * confirm overlay (`CardConfirmOverlay`) still gates the actual delete. It closes the menu first
 * (`choose`, same as every other entry) so the open dropdown cannot float over that overlay. It
 * wears `card__menuitem--danger` — the same `--danger` tokens the confirm dialog's own destructive
 * button uses — only when `project.deleteErasesFiles`; an adopted site's "Remove from Projects"
 * does not touch disk, and `deleteActionCopy`'s own doc explains why that case must not read as the
 * scarier one.
 *
 * **Start and Stop are deliberately absent, and this is the whole reason the card has an action
 * row.** Start used to live here, because a stopped site had no other way up; it is now a
 * ⏻ button in the row below the card's text (`CardActions`). The same action in a menu AND on a button is the
 * duplicate affordance a coherent card cannot have — an operator would have two places to look for
 * one thing, and the menu's copy would have to restate what the button already says.
 *
 * `status` rather than `project.status`: while THIS window's start or stop is in flight the record
 * has not caught up yet, and a menu offering "Open in browser" for a site that is mid-stop would
 * hand the browser a port about to close. See `use-site-power.hooks.ts`.
 *
 * @complexity O(1) — one hook, three fixed entries (Rename, Hide, Delete/Remove) plus one conditional
 *   (Open in browser).
 */
function SiteCardMenu({
  project,
  status,
  copy,
  hidden,
  onToggleHidden,
  onRename,
  onRequestDelete,
  actions, useDismissibleDropdownHook = useDismissibleDropdown,
}: {
  project: SiteRecord;
  status: SiteRecord['status'];
  copy: DeleteActionCopy;
  hidden: boolean;
  onToggleHidden: () => void;
  onRename: () => void;
  onRequestDelete: (id: string) => void;
  actions: SiteActions; useDismissibleDropdownHook?: typeof useDismissibleDropdown;
}) {
  const { open, setOpen, containerRef } = useDismissibleDropdownHook<HTMLDivElement>();
  const running = status === 'running';

  // Every entry closes the menu first, then acts. See `closeMenuThen`.
  const choose = closeMenuThen({ setOpen });

  return (
    <div
      className="card__menu"
      ref={containerRef}
      // The card is the open target for BOTH clicks and keys, so every event that starts in here
      // must stop here. See `CardConfirmOverlay` below, which carries the identical pair.
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        className="card__menubutton"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        aria-haspopup="true"
        title={`More actions for ${project.displayName}`}
        aria-label={`More actions for ${project.displayName}`}
      >
        <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <circle cx="8" cy="3.25" r="1.35" />
          <circle cx="8" cy="8" r="1.35" />
          <circle cx="8" cy="12.75" r="1.35" />
        </svg>
      </button>
      {open && (
        <div className="card__menulist" role="menu">
          <button type="button" role="menuitem" className="card__menuitem" onClick={choose({ act: onRename })}>
            Rename…
          </button>
          {running && (
            <button
              type="button"
              role="menuitem"
              className="card__menuitem"
              onClick={choose({ act: () => void actions.openInBrowser({ id: project.id }) })}
            >
              Open in browser
            </button>
          )}
          <button type="button" role="menuitem" className="card__menuitem" onClick={choose({ act: onToggleHidden })}>
            {hidden ? 'Show in list' : 'Hide from list'}
          </button>
          {/* Always present, and last: the destructive entry belongs at the bottom of the list,
              separated from the safe entries above it by nothing but that position — the same
              convention every native app menu uses for its own Delete item. */}
          <button
            type="button"
            role="menuitem"
            className={project.deleteErasesFiles ? 'card__menuitem card__menuitem--danger' : 'card__menuitem'}
            onClick={choose({ act: () => onRequestDelete(project.id) })}
          >
            {copy.menuItemLabel}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * The inline rename form, shown in place of the card's own content.
 *
 * An overlay on the card rather than a `window.prompt`, for the reason `useDeleteConfirmation`
 * documents for the delete flow: a native modal blocks the whole renderer, and in Electron that
 * also freezes the IPC this window answers on.
 *
 * Save is disabled for a name Tovu would reject, but that is the courtesy half only — main
 * re-applies the identical rule (`site-config.ts`), because a bad name does not break the running
 * site, it stops the NEXT boot. See `isValidSiteName`'s own doc.
 *
 * `role="group"` and both event handlers stopped, identical to `CardConfirmOverlay` and for the
 * identical reason — including Escape and Enter, which a text field must own here rather than let
 * the card interpret as "open me".
 *
 * @complexity O(1).
 */
function CardRenameOverlay({ project, rename }: { project: SiteRecord; rename: SiteRenameState }) {
  const invalid = showsInvalidNameHint({ draft: rename.draft });

  return (
    <div
      className="card__confirm"
      role="group"
      aria-label={`Rename ${project.displayName}`}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <p className="card__confirmtitle">Rename website</p>
      <label className="card__renamelabel" htmlFor={`rename-${project.id}`}>
        Display name
      </label>
      <input
        id={`rename-${project.id}`}
        className="card__renameinput"
        type="text"
        value={rename.draft}
        maxLength={200}
        autoComplete="off"
        // Autofocused because the overlay exists only to take this one input, and it replaced a
        // control the operator just clicked — landing focus anywhere else would cost them a tab.
        autoFocus
        onChange={(event) => rename.setDraft(event.target.value)}
        onPaste={namePasteHandler({ setName: rename.setDraft })}
        // Escape cancels, Enter submits when Save is enabled. See `renameInputKeyDown`.
        onKeyDown={renameInputKeyDown({ rename, id: project.id })}
        disabled={rename.saving}
      />
      {invalid && <p className="card__confirmerror">A name must be 1 to 200 characters, not counting spaces at either end.</p>}
      {/* Main's own sentence, verbatim — every refusal it raises names the fix. */}
      {rename.renameError && <p className="card__confirmerror">{rename.renameError}</p>}
      <div className="card__confirmacts">
        <button type="button" className="button button--quiet" onClick={rename.cancelRename} disabled={rename.saving}>
          Cancel
        </button>
        <button
          type="button"
          className="button button--contrast"
          onClick={() => void rename.submitRename({ id: project.id })}
          disabled={!rename.canSave}
        >
          {rename.saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  );
}

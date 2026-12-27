/** @file A site card's ⋮ overflow menu (`SiteGrid.tsx`'s `SiteCard`): Rename, Open in browser, Hide and Delete. */
import { closeMenuThen } from '@jini-ai/ui/site-card';
import { useDismissibleDropdown, useMenuKeyboard } from '@jini-ai/ui/browser';
import { KeyboardMenuSurface } from './KeyboardMenuSurface.js';
import type { DeleteActionCopy } from './SiteGrid.hooks.js';
import type { SiteRecord } from '../contracts/project.js';
import type { SiteActions } from './use-site-actions.hooks.js';

/** The vertical three-dot glyph on the menu's trigger. */
function MenuDotsIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <circle cx="8" cy="3.25" r="1.35" />
      <circle cx="8" cy="8" r="1.35" />
      <circle cx="8" cy="12.75" r="1.35" />
    </svg>
  );
}

/**
 * The open menu's entries, in order: Rename, Open in browser (running sites only), Hide/Show and
 * Delete/Remove. Each one closes the menu first through `choose`, then acts; see `SiteCardMenu`'s
 * doc for why each entry is there, and why Start and Stop are not.
 *
 * @complexity O(1) — a fixed list of at most four entries.
 */
function SiteCardMenuItems({
  project, copy, hidden, running, renameDisabled, onRename, onToggleHidden, onRequestDelete, actions, choose,
}: {
  project: SiteRecord;
  copy: DeleteActionCopy;
  hidden: boolean;
  running: boolean;
  renameDisabled: boolean;
  onRename: () => void;
  onToggleHidden: () => void;
  onRequestDelete: (id: string) => void;
  actions: SiteActions;
  choose: ReturnType<typeof closeMenuThen>;
}) {
  return (
    <>
      {/* An unavailable menu item stays focusable without allowing activation. */}
      <button type="button" role="menuitem" className="card__menuitem" aria-disabled={renameDisabled || undefined}
        onClick={renameDisabled ? undefined : choose({ act: onRename })}>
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
    </>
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
 * @complexity O(1) — three fixed entries (Rename, Hide, Delete/Remove) plus one conditional
 *   (Open in browser).
 */
export function SiteCardMenu({ useMenuKeyboardHook = useMenuKeyboard,
  project,
  status,
  copy,
  hidden,
  onToggleHidden,
  renameDisabled = false,
  onRename,
  onRequestDelete,
  actions, useDismissibleDropdownHook = useDismissibleDropdown,
}: {
  project: SiteRecord;
  status: SiteRecord['status'];
  copy: DeleteActionCopy;
  hidden: boolean;
  onToggleHidden: () => void;
  renameDisabled?: boolean;
  onRename: () => void;
  onRequestDelete: (id: string) => void;
  actions: SiteActions; useDismissibleDropdownHook?: typeof useDismissibleDropdown;
} & { useMenuKeyboardHook?: typeof useMenuKeyboard }) {
  const { open, setOpen, containerRef } = useDismissibleDropdownHook<HTMLDivElement>();
  const keyboard = useMenuKeyboardHook<HTMLDivElement, HTMLButtonElement>({ open });
  const { triggerRef } = keyboard;
  const menuLabel = `More actions for ${project.displayName}`;

  // Every entry closes the menu first, then acts. See `closeMenuThen`.
  const choose = closeMenuThen({ setOpen });

  return (
    <div
      className="card__menu" ref={containerRef}
      // The card is the open target for BOTH clicks and keys, so every event that starts in here
      // must stop here. See `CardConfirmOverlay` below, which carries the identical pair.
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        className="card__menubutton" ref={triggerRef}
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        aria-haspopup="true"
        title={menuLabel}
        aria-label={menuLabel}
      >
        <MenuDotsIcon />
      </button>
      {open && (
        <KeyboardMenuSurface className="card__menulist" label={menuLabel} keyboard={keyboard}>
          <SiteCardMenuItems
            project={project}
            copy={copy}
            hidden={hidden}
            running={status === 'running'}
            renameDisabled={renameDisabled}
            onRename={onRename}
            onToggleHidden={onToggleHidden}
            onRequestDelete={onRequestDelete}
            actions={actions}
            choose={choose}
          />
        </KeyboardMenuSurface>
      )}
    </div>
  );
}

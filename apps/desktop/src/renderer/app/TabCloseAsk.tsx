/**
 * @file The modal that asks whether a closing tab's site should stop too. See
 * `use-tab-close-ask.hooks.ts` for when it shows and what each answer does.
 */
import { useEffect, useRef, type MouseEvent, type SyntheticEvent } from 'react';
import type { SiteRecord } from '../../contracts/project.js';
import { tabCloseCopy } from '../use-tab-close-ask.hooks.js';
import { codeSpans } from '../use-site-power.hooks.js';

interface TabCloseAskProps {
  project: SiteRecord | null;
  stopping: boolean;
  error: string | null;
  onStop: () => void;
  onKeepRunning: () => void;
  onCancel: () => void;
}

/** Nothing is drawn with no `project` to ask about. Focus starts on Keep running, the answer that
 *  changes least, so a stray Enter stops nothing. */
export function TabCloseAsk({ project, ...rest }: TabCloseAskProps) {
  if (project === null) return null;
  return <TabCloseDialog project={project} {...rest} />;
}

/** A native modal, like `SharedKeys`: focus containment, the inert page behind it and the backdrop
 *  are the browser's. The app state, not the browser, decides when it closes, so it is mounted only
 *  while asking and every way out goes through `onCancel`. */
function TabCloseDialog({ project, stopping, error, onStop, onKeepRunning, onCancel }: TabCloseAskProps & { project: SiteRecord }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const keepRunning = useRef<HTMLButtonElement>(null);
  const copy = tabCloseCopy({ project });
  useEffect(() => {
    const node = dialog.current;
    if (!node) throw new Error('tab close dialog is missing when opened');
    node.showModal();
    // showModal focuses the first control, which is Cancel; the safest answer takes it instead.
    keepRunning.current?.focus();
    return () => node.close();
  }, []);
  // Escape cancels, except mid-stop; preventDefault keeps the browser from closing it behind our back.
  const cancelled = (event: SyntheticEvent) => { event.preventDefault(); if (!stopping) onCancel(); };
  // The padding lives on the inner panel, so a click whose target is the dialog itself hit the backdrop.
  const backdropClicked = (event: MouseEvent) => { if (event.target === event.currentTarget && !stopping) onCancel(); };
  // A second Escape with no click between is not cancelable and closes it natively. A stop in
  // flight must still be answerable, or its failure would show in a dialog nobody can see.
  const closedNatively = () => { const node = dialog.current; if (stopping && node && !node.open) node.showModal(); };
  return (
    <dialog ref={dialog} className="tab-close" aria-labelledby="tab-close-title" aria-describedby={copy.body === null ? undefined : 'tab-close-body'}
      onCancel={cancelled} onClick={backdropClicked} onClose={closedNatively}>
      <div className="tab-close__panel">
        <div className="tab-close__text">
          <h2 id="tab-close-title" className="tab-close__title">{copy.title}</h2>
          {copy.body !== null && <p id="tab-close-body" className="tab-close__body">{codeSpans({ text: copy.body }).map((part, index) => (part.code ? <code key={index}>{part.text}</code> : part.text))}</p>}
          {error !== null && <p className="card__confirmerror" role="alert">{error}</p>}
        </div>
        <div className="tab-close__actions">
          <button type="button" className="button button--quiet" onClick={onCancel} disabled={stopping}>{copy.cancel}</button>
          <button ref={keepRunning} type="button" className="button button--quiet" onClick={onKeepRunning} disabled={stopping}>{copy.keepRunning}</button>
          <button type="button" className="button button--primary" onClick={onStop} disabled={stopping}>{stopping ? copy.stopping : copy.stop}</button>
        </div>
      </div>
    </dialog>
  );
}

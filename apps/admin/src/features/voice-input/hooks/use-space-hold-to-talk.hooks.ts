/**
 * @file Binds hold-Space to the composer's textarea. This hook owns the empty-draft and IME
 * guards, the hold threshold, key-repeat suppression, and release on keyup or focus loss.
 *
 * **How it reaches the textarea.** `@jini-ai/chat`'s `Composer` renders host content into
 * `.jini-composer-leading` inside `.jini-composer`, and exposes no ref to its own textarea. This
 * hook therefore scopes by DOM lookup off the anchor element the caller already has —
 * `closest('.jini-composer')` then `querySelector('.jini-composer-input')` — which is the same
 * idiom `Composer.tsx` itself uses internally for its popovers ("Scoped by DOM lookup
 * (`closest`/`querySelector`) off `textareaRef`, not new refs threaded through"). No Jini change is
 * needed for this, and none was made.
 *
 * Reading `textarea.value` rather than a mirrored copy of the draft is deliberate: it is the live
 * rendered state, so the emptiness gate can never disagree with what the operator is actually
 * looking at.
 */

import { useEffect, useRef, type RefObject } from "react";

import { SPACE_HOLD_TO_TALK_MS, SPACE_KEY } from "@jini-ai/admin/screens/voice-input/hooks/space-hold-config";

/** The class `@jini-ai/chat`'s `Composer` puts on its root element. */
const COMPOSER_ROOT_SELECTOR = ".jini-composer";
/** The class `@jini-ai/chat`'s `Composer` puts on its textarea. */
const COMPOSER_INPUT_SELECTOR = ".jini-composer-input";

/**
 * Finds the composer textarea that owns `anchor`.
 *
 * @param required.anchor - Any element rendered inside the composer — in practice the mic button itself.
 * @returns The textarea, or `null` when the anchor is detached or the composer chrome changed.
 * @complexity Time/space: O(d) in DOM depth for the ancestor walk.
 */
export function findComposerTextarea({ anchor }: { anchor: HTMLElement | null }, _options = {}): HTMLTextAreaElement | null {
  const root = anchor?.closest(COMPOSER_ROOT_SELECTOR) ?? null;
  return root?.querySelector<HTMLTextAreaElement>(COMPOSER_INPUT_SELECTOR) ?? null;
}

interface UseSpaceHoldToTalkOptions {
  /** Any element inside the composer; the textarea is found from it. */
  anchorRef: RefObject<HTMLElement | null>;
  /** Voice input confirmed available. `false` unbinds the gesture entirely. */
  enabled: boolean;
  /** Opens the microphone. Same effect as pressing and holding the mic button. */
  onEngage: () => void;
  /** Stops recording and transcribes. Same effect as releasing the mic button. */
  onRelease: () => void;
}

/**
 * Wires hold-space-to-talk to the composer textarea for as long as `enabled` holds.
 *
 * A hold that is still open when the textarea loses focus, or when this component unmounts, is
 * released rather than abandoned — the microphone must never stay live with nothing driving it.
 *
 * @complexity Time/space: O(1) per event; one timer at a time.
 */
type HoldGesture = {
  phaseRef: RefObject<"released" | "armed" | "engaged">;
  timerRef: RefObject<ReturnType<typeof setTimeout> | null>;
  callbacksRef: RefObject<Pick<UseSpaceHoldToTalkOptions, "onEngage" | "onRelease">>;
};

export function useSpaceHoldToTalk(options: UseSpaceHoldToTalkOptions, _optional = {}): void {
  const { anchorRef, enabled, onEngage, onRelease } = options;
  const phaseRef = useRef<HoldGesture["phaseRef"]["current"]>("released");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Read at fire time, so a re-render with fresh callbacks never re-binds the listeners. */
  const callbacksRef = useRef({ onEngage, onRelease });
  callbacksRef.current = { onEngage, onRelease };
  useEffect(() => {
    const composer = anchorRef.current?.closest(COMPOSER_ROOT_SELECTOR);
    if (!enabled || !composer) return undefined;
    let textarea: HTMLTextAreaElement | null = null;
    let unbind: (() => void) | undefined;
    const rebind = () => {
      const next = findComposerTextarea({ anchor: anchorRef.current });
      if (next === textarea) return;
      unbind?.();
      textarea = next;
      unbind = next ? bindSpaceHoldListeners({ textarea: next, phaseRef, timerRef, callbacksRef }) : undefined;
    };
    rebind();
    // The chat package can replace its textarea without rerendering this slot.
    const observer = new MutationObserver(rebind);
    observer.observe(composer, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      unbind?.();
    };
  }, [anchorRef, enabled]);
}

function clearHoldTimer({ timerRef }: Pick<HoldGesture, "timerRef">, _optional = {}) {
  if (timerRef.current === null) return;
  clearTimeout(timerRef.current);
  timerRef.current = null;
}

/** Ends whatever is in flight; stops the microphone only if it was actually opened. */
function abandonHold({ phaseRef, timerRef, callbacksRef }: HoldGesture, _optional = {}) {
  const wasEngaged = phaseRef.current === "engaged";
  clearHoldTimer({ timerRef });
  phaseRef.current = "released";
  if (wasEngaged) callbacksRef.current.onRelease();
}

/** Restore the empty draft without swallowing an ordinary tap or touching later edits. */
function clearHoldSpace({ textarea }: { textarea: HTMLTextAreaElement }, _optional = {}) {
  if (textarea.value !== SPACE_KEY) return;
  textarea.setRangeText("", 0, 1, "end");
  // A native edit plus input keeps the controlled composer draft in sync with the DOM.
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

function handleSpaceKeyDown({ event, textarea, phaseRef, timerRef, callbacksRef }: HoldGesture & { event: KeyboardEvent; textarea: HTMLTextAreaElement }, _optional = {}) {
  if (event.key !== SPACE_KEY || event.isComposing) return;
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  if (phaseRef.current !== "released") {
    event.preventDefault();
    return;
  }
  if (event.repeat || textarea.value !== "") return;
  // Let the browser type normally while a tap and a hold are still indistinguishable.
  phaseRef.current = "armed";
  timerRef.current = setTimeout(() => {
    timerRef.current = null;
    if (textarea.value !== "" && textarea.value !== SPACE_KEY) {
      phaseRef.current = "released";
      return;
    }
    phaseRef.current = "engaged";
    clearHoldSpace({ textarea });
    callbacksRef.current.onEngage();
  }, SPACE_HOLD_TO_TALK_MS);
}

function bindSpaceHoldListeners({ textarea, ...gesture }: HoldGesture & { textarea: HTMLTextAreaElement }, _optional = {}) {
  const view = textarea.ownerDocument.defaultView;
  let composing = false;
  const handleKeyDown = (event: KeyboardEvent) => {
    if (!composing) handleSpaceKeyDown({ event, textarea, ...gesture });
  };
  const release = () => abandonHold(gesture);
  const handleKeyUp = (event: KeyboardEvent) => {
    if (event.key === SPACE_KEY) release();
  };
  const startComposition = () => {
    composing = true;
    release();
  };
  const endComposition = () => { composing = false; };
  const blur = () => {
    endComposition();
    if (gesture.phaseRef.current === "armed") clearHoldSpace({ textarea });
    release();
  };
  textarea.addEventListener("keydown", handleKeyDown);
  textarea.addEventListener("keyup", handleKeyUp);
  textarea.addEventListener("compositionstart", startComposition);
  textarea.addEventListener("compositionend", endComposition);
  textarea.addEventListener("blur", blur);
  view?.addEventListener("blur", blur);
  return () => {
    textarea.removeEventListener("keydown", handleKeyDown);
    textarea.removeEventListener("keyup", handleKeyUp);
    textarea.removeEventListener("compositionstart", startComposition);
    textarea.removeEventListener("compositionend", endComposition);
    textarea.removeEventListener("blur", blur);
    view?.removeEventListener("blur", blur);
    release();
  };
}

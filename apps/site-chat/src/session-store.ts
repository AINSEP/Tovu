import { createBrowserSessionStore } from "@jini-ai/chat/browser/session-store";
import type { BrowserSessionStore, SessionStoragePort } from "@jini-ai/chat/browser/session-store";
import { readSiteChatComparisonVariant } from "./site-chat-comparison";

/** Per-tab visitor transcript and pane state. Jini owns envelope validation and caps;
 * this host keeps its key, message allowlist, comparison isolation and failure policy. */
export const TRANSCRIPT_STORAGE_KEY = "tovu.site-assistant.transcript.v1";

/** Oldest-dropped-first message cap. Generous enough for a real visitor conversation; small enough
 *  that nothing here approaches `sessionStorage`'s much larger real-world quota on its own. */
const MAX_MESSAGES = 50;
/** Serialized byte cap enforced independently of the message-count cap: `PublicEntryDetail.text` (up
 *  to 4000 chars, `assistant/site/tools.ts`) can appear inside an assistant reply, so a handful of
 *  long messages could otherwise blow the budget well under `MAX_MESSAGES`. An unbounded transcript
 *  is a quota-exceeded exception mid-conversation, which is the failure this cap exists to prevent. */
const MAX_BYTES = 200_000;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Structural allowlist for one persisted `ChatMessage`, not a full schema — this is a
 * fail-soft-rehydrate gate (REQ-1), not a REQ-6-style security boundary; the transcript is rendered
 * by `@jini-ai/chat`'s own message list either way. Only the fields this widget actually reads back
 * are checked; anything else on a real `ChatMessage` (`events`, `attachments`, …) is passed through
 * unchecked if present, same as it always was before this file existed.
 */
function isValidMessage({ value }: { value: unknown }): boolean {
  if (!isPlainRecord(value)) return false;
  return typeof value.id === "string" && (value.role === "user" || value.role === "assistant") && typeof value.content === "string";
}

/**
 * The Jini store bound to this module's key, caps and allowlist. `overCapReads: "read"` keeps
 * rehydrating an envelope stored over the caps (this module never capped reads, so an existing
 * visitor transcript must survive) while every new write is still capped. Load, decode, save and
 * clear failures stay silent, as they always were here. A serialization failure (circular data)
 * was never caught here, so it still throws to the caller.
 */
export function createSiteSessionStore(
  { storage }: { storage: SessionStoragePort },
  _optional: Record<string, never> = {},
): BrowserSessionStore {
  return createBrowserSessionStore({
    storage, transcriptKey: TRANSCRIPT_STORAGE_KEY, maxMessages: MAX_MESSAGES, maxBytes: MAX_BYTES,
    validateMessage: isValidMessage, overCapReads: "read",
    onFailure: ({ operation, error }) => { if (operation === "serialize") throw error; },
  });
}

// Access the browser getter inside Jini's existing storage failure handling: private browsing
// may throw even when reading sessionStorage itself, before getItem can run.
const browserStorage: SessionStoragePort = {
  getItem: (key) => sessionStorage.getItem(siteStorageKey({ key })),
  setItem: (key, value) => sessionStorage.setItem(siteStorageKey({ key }), value),
  removeItem: (key) => sessionStorage.removeItem(siteStorageKey({ key })),
};

/** One bound store for the loader and both widgets; comparison keys are resolved on every operation. */
export const siteAssistantSessionStore = createSiteSessionStore({ storage: browserStorage });

/** Same-origin frames share session storage. Keep each comparison transcript apart from
 * both its sibling and the visitor's real thread, while retaining this module's caps and guards. */
export function siteStorageKey({ key }: { key: string }, options: { root?: HTMLElement | null } = {}): string {
  const root = options.root === undefined ? globalThis.document?.getElementById('tovu-site-assistant-root') : options.root;
  const variant = root ? readSiteChatComparisonVariant({ document: root.ownerDocument }) : null;
  return variant === 'react' || variant === 'vanilla' ? `${key}.compare.${variant}` : key;
}

function reportDraftStorageFailure(error: unknown) {
  if (error instanceof DOMException && (error.name === "SecurityError" || error.name === "QuotaExceededError")) return;
  console.debug("Visitor draft storage is unavailable", typeof error);
}

const DRAFT_KEY = 'tovu.site-assistant.draft.v1';

/** Restore only plain text. Browser storage cannot establish who authored a draft. */
export function readVisitorDraft(): string {
  try {
    return sessionStorage.getItem(siteStorageKey({ key: DRAFT_KEY })) ?? '';
  } catch (error) {
    reportDraftStorageFailure(error);
    return '';
  }
}

/** Snapshot at navigation so edits, suggestions, sends and confirmed resets all use
 * the composer's final value. Keep unsent questions inside this tab and comparison variant. */
export function trackVisitorDraft({ root }: { root: HTMLElement }) {
  const key = siteStorageKey({ key: DRAFT_KEY }, { root });
  const view = root.ownerDocument.defaultView;
  const save = () => {
    const field = root.querySelector('textarea');
    if (!field) return;
    try {
      if (field.value) sessionStorage.setItem(key, field.value);
      else sessionStorage.removeItem(key);
    } catch (error) {
      reportDraftStorageFailure(error);
      // Storage can be unavailable or full. Navigation must still work.
    }
  };
  view?.addEventListener('pagehide', save);
  return () => view?.removeEventListener('pagehide', save);
}

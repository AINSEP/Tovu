import { act, renderHook } from "@/__tests__/fetch-query-render";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  useStandingDraftAutosave,
  type StandingDraftAutosaveInput,
  type StandingDraftAutosaveSnapshot,
} from "../use-standing-draft-autosave.hooks";
import type { StandingDraftAutosavePort } from "@jini-ai/ui/panel-kit";
import { defaultPageEditorPort } from "../../features/pages/hooks/page-editor-dependencies.hooks";
import { defaultPostEditorPort } from "../../features/posts/hooks/post-editor-dependencies.hooks";
import { standingDraftLocalBackup } from "../../lib/shell-collaborators";

/**
 * @file Standing-draft autosave hook — the load-bearing property under test is the ORDERING
 * guarantee `clearStandingDraft`'s own doc names, not merely "a write eventually happens": a
 * pending (not yet fired) autosave must never fire after a clear, and an ALREADY in-flight one
 * must reach the server before the clear does. A test that only checks "putAutosave was called"
 * would still pass under a version with no ordering guarantee at all — every test below asserts on
 * the actual sequence, or on a call that provably never happened.
 */

const DOC_DRAFT: StandingDraftAutosaveInput = {
  bodyFormat: "doc",
  bodyJson: { type: "doc", content: [] },
  title: "Hello",
  slug: "hello",
  baseVersion: 1,
};

function fakeSnapshot(overrides: Partial<StandingDraftAutosaveSnapshot> = {}): StandingDraftAutosaveSnapshot {
  return {
    bodyFormat: "doc",
    bodyJson: { type: "doc", content: [] },
    title: "Hello",
    slug: "hello",
    baseVersion: 1,
    savedAt: "2026-09-06T00:00:00.000Z",
    savedByPrincipalId: "user-local",
    ...overrides,
  };
}

function createFakePort(overrides: Partial<StandingDraftAutosavePort> = {}): StandingDraftAutosavePort & {
  putAutosaveCalls: StandingDraftAutosaveInput[];
  discardAutosaveCalls: number;
} {
  const putAutosaveCalls: StandingDraftAutosaveInput[] = [];
  let discardAutosaveCalls = 0;
  return {
    getAutosave: vi.fn(async () => ({ autosave: null })),
    putAutosave: vi.fn(async ({ draft }: { id: string; draft: StandingDraftAutosaveInput }) => {
      putAutosaveCalls.push(draft);
      return { applied: true };
    }),
    discardAutosave: vi.fn(async () => {
      discardAutosaveCalls += 1;
      return { ok: true };
    }),
    ...overrides,
    get putAutosaveCalls() {
      return putAutosaveCalls;
    },
    get discardAutosaveCalls() {
      return discardAutosaveCalls;
    },
  };
}

describe("useStandingDraftAutosave", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // The stale-basis local backup below is real `localStorage` under jsdom — shared across every
    // test in this file, so it is wiped here rather than leaking a previous test's parked text.
    localStorage.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("preserves the newest text after a 401 and offers it after re-login without changing the server", async () => {
    const port = createFakePort({ putAutosave: vi.fn(async () => { throw { status: 401, code: "UNAUTHENTICATED" }; }) });
    const first = renderHook(() => useStandingDraftAutosave({ port, entryId: "expired-post", enabled: true }));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    act(() => first.result.current.scheduleAutosave({ ...DOC_DRAFT, title: "Typed before expiry" }));
    await act(async () => vi.advanceTimersByTimeAsync(IDLE_MS_PLUS_MARGIN));
    first.unmount();
    const afterLogin = createFakePort();
    const recovered = renderHook(() => useStandingDraftAutosave({ port: afterLogin, entryId: "expired-post", enabled: true }));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(recovered.result.current.recoverableDraft?.title).toBe("Typed before expiry");
    expect(afterLogin.putAutosave).not.toHaveBeenCalled();
    await act(async () => recovered.result.current.clearStandingDraft());
    expect(standingDraftLocalBackup.read({ entryId: "expired-post" })).toBeNull();
  });

  it("scopes failed saves to the captured operator and entry, and clears only that draft", async () => {
    const alice = createFakePort({ getBackupPrincipalId: () => "alice" });
    const first = renderHook(() => useStandingDraftAutosave({ port: alice, entryId: "same-entry", enabled: true }));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    act(() => first.result.current.preserveFailedSave({ error: { status: 401 }, draft: { ...DOC_DRAFT, title: "Alice text" } }));
    first.unmount();
    const bob = createFakePort({ getBackupPrincipalId: () => "bob" });
    const other = renderHook(() => useStandingDraftAutosave({ port: bob, entryId: "same-entry", enabled: true }));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(other.result.current.recoverableDraft).toBeNull();
    other.unmount();
    const recovered = renderHook(() => useStandingDraftAutosave({ port: alice, entryId: "same-entry", enabled: true, serverUpdatedAt: "2099-01-01T00:00:00.000Z" }));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(recovered.result.current.recoverableDraft).toMatchObject({ title: "Alice text", savedByPrincipalId: "alice", serverUpdatedAt: "2099-01-01T00:00:00.000Z" });
    await act(async () => recovered.result.current.clearStandingDraft());
    expect(standingDraftLocalBackup.read({ entryId: "same-entry" }, { principalId: "alice" })).toBeNull();
  });

  it("a 403 never parks a draft as a session expiry", async () => {
    const port = createFakePort();
    const { result } = renderHook(() => useStandingDraftAutosave({ port, entryId: "forbidden", enabled: true }));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    act(() => result.current.preserveFailedSave({ error: { status: 403 }, draft: DOC_DRAFT }));
    expect(standingDraftLocalBackup.read({ entryId: "forbidden" })).toBeNull();
  });

  it("a late 401 cannot recreate a backup after Save or Discard clears it", async () => {
    let rejectWrite!: (error: unknown) => void;
    const port = createFakePort({ putAutosave: vi.fn(() => new Promise<{ applied: boolean }>((_resolve, reject) => { rejectWrite = reject; })) });
    const { result } = renderHook(() => useStandingDraftAutosave({ port, entryId: "late-401", enabled: true }));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    act(() => result.current.scheduleAutosave(DOC_DRAFT));
    await act(async () => vi.advanceTimersByTimeAsync(IDLE_MS_PLUS_MARGIN));
    let clearing!: Promise<{ discarded: boolean }>;
    act(() => { clearing = result.current.clearStandingDraft(); });
    await act(async () => { rejectWrite({ status: 401 }); await clearing; });
    expect(standingDraftLocalBackup.read({ entryId: "late-401" })).toBeNull();
  });

  it("a late failure stays scoped to the original operator after the host switches identities", async () => {
    let operator = "alice";
    const port = createFakePort({ getBackupPrincipalId: () => operator });
    const { result } = renderHook(() => useStandingDraftAutosave({ port, entryId: "late-operator", enabled: true }));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    operator = "bob";
    act(() => result.current.preserveFailedSave({ error: { status: 401 }, draft: DOC_DRAFT }));
    expect(standingDraftLocalBackup.read({ entryId: "late-operator" }, { principalId: "alice" })?.title).toBe("Hello");
    expect(standingDraftLocalBackup.read({ entryId: "late-operator" }, { principalId: "bob" })).toBeNull();
  });

  it("checks for a recoverable draft exactly once on mount, and never auto-applies it", async () => {
    const port = createFakePort({ getAutosave: vi.fn(async () => ({ autosave: fakeSnapshot() })) });
    const { result } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(result.current.recoverableDraft).toEqual(fakeSnapshot());
    expect(port.getAutosave).toHaveBeenCalledTimes(1);
    expect(port.getAutosave).toHaveBeenCalledWith({ id: "post-1" }, {});
    // Nothing calls putAutosave/discardAutosave just from a recoverable draft existing — recovery
    // is inert until the caller explicitly acts on it.
    expect(port.putAutosave).not.toHaveBeenCalled();
    expect(port.discardAutosave).not.toHaveBeenCalled();
  });

  it("does not check for a recoverable draft when disabled or before an entryId exists", () => {
    const port = createFakePort();
    renderHook(() => useStandingDraftAutosave({ port, entryId: null, enabled: true }));
    renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: false }));
    expect(port.getAutosave).not.toHaveBeenCalled();
  });

  it("debounces: several scheduleAutosave calls inside the idle window produce exactly one PUT, after the idle delay from the LAST call", async () => {
    const port = createFakePort();
    const { result } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    act(() => result.current.scheduleAutosave(DOC_DRAFT));
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    act(() => result.current.scheduleAutosave(DOC_DRAFT)); // resets the idle window
    await act(async () => vi.advanceTimersByTimeAsync(2999));
    expect(port.putAutosave).not.toHaveBeenCalled(); // still inside the reset window

    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(port.putAutosave).toHaveBeenCalledTimes(1);
  });

  it("fires once the 15s hard ceiling is reached even under continuous typing, without waiting for a further idle gap", async () => {
    const port = createFakePort();
    const { result } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    // A keystroke every 2s, well inside the 3s idle window each time, so the debounce alone would
    // never fire — only the 15s ceiling should force a PUT.
    for (let i = 0; i < 8; i += 1) {
      act(() => result.current.scheduleAutosave({ ...DOC_DRAFT, title: `Edit ${i}` }));
      if (i < 7) await act(async () => vi.advanceTimersByTimeAsync(2000));
    }
    await act(async () => vi.advanceTimersByTimeAsync(999));
    expect(port.putAutosave).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(port.putAutosave).toHaveBeenCalledTimes(1);
    expect(port.putAutosave).toHaveBeenCalledWith({ id: "post-1", draft: { ...DOC_DRAFT, title: "Edit 7" } }, { keepalive: false });
  });

  it("clearStandingDraft cancels a still-pending (not yet fired) autosave — the timer never fires at all", async () => {
    const port = createFakePort();
    const { result } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    act(() => result.current.scheduleAutosave(DOC_DRAFT));
    await act(async () => result.current.clearStandingDraft());
    await act(async () => vi.advanceTimersByTimeAsync(IDLE_MS_PLUS_MARGIN));

    expect(port.putAutosave).not.toHaveBeenCalled();
    expect(port.discardAutosave).toHaveBeenCalledTimes(1);
  });

  it("clearStandingDraft waits for an ALREADY in-flight autosave to reach the server before discarding — the exact race the feature exists to prevent", async () => {
    let resolvePut!: () => void;
    const putOrder: string[] = [];
    const discardOrder: string[] = [];
    const port = createFakePort({
      putAutosave: vi.fn(async () => {
        putOrder.push("start");
        await new Promise<void>((resolve) => {
          resolvePut = resolve;
        });
        putOrder.push("end");
        return { applied: true };
      }),
      discardAutosave: vi.fn(async () => {
        discardOrder.push("start");
        return { ok: true };
      }),
    });
    const { result } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    act(() => result.current.scheduleAutosave(DOC_DRAFT));
    await act(async () => vi.advanceTimersByTimeAsync(IDLE_MS_PLUS_MARGIN)); // the autosave PUT is now in flight
    expect(putOrder).toEqual(["start"]);
    expect(port.discardAutosave).not.toHaveBeenCalled();

    const clearPromise = result.current.clearStandingDraft();
    // Give the microtask queue a chance to run anything that ISN'T waiting on the in-flight PUT —
    // discardAutosave must still not have run, because it is queued behind the PUT, not racing it.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(port.discardAutosave).not.toHaveBeenCalled();

    resolvePut();
    await act(async () => clearPromise);

    expect(putOrder).toEqual(["start", "end"]);
    expect(discardOrder).toEqual(["start"]);
    expect(port.discardAutosave).toHaveBeenCalledTimes(1);
  });

  it("dismissRecoverable clears local state without telling the server", async () => {
    const port = createFakePort({ getAutosave: vi.fn(async () => ({ autosave: fakeSnapshot() })) });
    const { result } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(result.current.recoverableDraft).not.toBeNull();

    act(() => result.current.dismissRecoverable());

    expect(result.current.recoverableDraft).toBeNull();
    expect(port.discardAutosave).not.toHaveBeenCalled();
  });

  /**
   * The "don't lose the last seconds of typing" half of the cadence. The debounce means there is
   * always a window (up to `IDLE_DEBOUNCE_MS`) in which the operator's newest edit exists ONLY in
   * React state — if the editor unmounts or the tab goes away inside that window and the pending
   * tick is merely CANCELLED, that work is gone. Proven in a real browser on 2026-09-06: typed
   * into the Pages editor, clicked the in-app "Pages" link one second later, and no PUT was ever
   * issued (`autosave_json` stayed NULL). Every test below asserts the draft actually REACHED the
   * port, not just that some timer was cleared.
   */
  it("flushes a pending autosave on unmount instead of cancelling it — the in-app-navigation case", async () => {
    const port = createFakePort();
    const { result, unmount } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    act(() => result.current.scheduleAutosave(DOC_DRAFT));
    // Unmount INSIDE the idle window, before the debounce could ever have fired on its own.
    unmount();
    await act(async () => vi.advanceTimersByTimeAsync(0));

    expect(port.putAutosaveCalls).toEqual([DOC_DRAFT]);
  });

  it("flushes a pending autosave on pagehide — the tab-close / reload case", async () => {
    const port = createFakePort();
    const { result } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    act(() => result.current.scheduleAutosave(DOC_DRAFT));
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(port.putAutosaveCalls).toEqual([DOC_DRAFT]);
  });

  it("flushes a pending autosave when the document becomes hidden — the tab-switch / app-background case", async () => {
    const port = createFakePort();
    const { result } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    act(() => result.current.scheduleAutosave(DOC_DRAFT));
    const restore = hideDocument();
    try {
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(port.putAutosaveCalls).toEqual([DOC_DRAFT]);
    } finally {
      restore();
    }
  });

  it("does NOT flush on a visibilitychange that leaves the document visible", async () => {
    const port = createFakePort();
    const { result } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    act(() => result.current.scheduleAutosave(DOC_DRAFT));
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange")); // jsdom default: "visible"
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(port.putAutosave).not.toHaveBeenCalled();
  });

  it("flushes a pending autosave when the window loses focus — the switched-to-another-app case", async () => {
    const port = createFakePort();
    const { result } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    act(() => result.current.scheduleAutosave(DOC_DRAFT));
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(port.putAutosaveCalls).toEqual([DOC_DRAFT]);
  });

  it("a flush writes the NEWEST scheduled draft, not the first one of the debounce window", async () => {
    const port = createFakePort();
    const newest: StandingDraftAutosaveInput = { ...DOC_DRAFT, title: "Newest" };
    const { result } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    act(() => result.current.scheduleAutosave(DOC_DRAFT));
    act(() => result.current.scheduleAutosave({ ...DOC_DRAFT, title: "Middle" }));
    act(() => result.current.scheduleAutosave(newest));
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(port.putAutosaveCalls).toEqual([newest]);
  });

  it("a flush fires exactly ONE write even when several exit events land, and the debounce never fires a second one afterwards", async () => {
    const port = createFakePort();
    const { result } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    act(() => result.current.scheduleAutosave(DOC_DRAFT));
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("pagehide"));
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => vi.advanceTimersByTimeAsync(IDLE_MS_PLUS_MARGIN));

    expect(port.putAutosaveCalls).toHaveLength(1);
  });

  it("a flush after clearStandingDraft writes NOTHING — a real Save must never be undone by an exit event", async () => {
    const port = createFakePort();
    const { result, unmount } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    act(() => result.current.scheduleAutosave(DOC_DRAFT));
    await act(async () => result.current.clearStandingDraft()); // the real Save landed
    // Every exit route the flush is wired to, after the clear — none may resurrect the draft.
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("pagehide"));
      await vi.advanceTimersByTimeAsync(0);
    });
    unmount();
    await act(async () => vi.advanceTimersByTimeAsync(IDLE_MS_PLUS_MARGIN));

    expect(port.putAutosave).not.toHaveBeenCalled();
    expect(port.discardAutosaveCalls).toBe(1);
  });

  it("nothing pending means an exit event is a no-op — no empty or stale write on every tab switch", async () => {
    const port = createFakePort();
    renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
      window.dispatchEvent(new Event("blur"));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(port.putAutosave).not.toHaveBeenCalled();
  });

  it("a failed autosave PUT does not permanently wedge the chain — the next tick still reaches the server", async () => {
    const port = createFakePort({
      putAutosave: vi
        .fn()
        .mockRejectedValueOnce(new Error("network blip"))
        .mockResolvedValue({ applied: true }),
    });
    const { result } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    act(() => result.current.scheduleAutosave(DOC_DRAFT));
    await act(async () => vi.advanceTimersByTimeAsync(IDLE_MS_PLUS_MARGIN));
    expect(port.putAutosave).toHaveBeenCalledTimes(1);

    act(() => result.current.scheduleAutosave(DOC_DRAFT));
    await act(async () => vi.advanceTimersByTimeAsync(IDLE_MS_PLUS_MARGIN));
    expect(port.putAutosave).toHaveBeenCalledTimes(2);
  });

  /**
   * Stale basis — the server answered `applied: false` (another save moved the row's `version`, so
   * this tab's whole in-memory edit is built on a superseded basis). Before 2026-09-06 the hook
   * threw that flag away: every later tick was refused too, nothing was ever parked, and the
   * operator was told nothing — an hour of typing could evaporate with no banner on reload. Each
   * test below asserts on a request that provably did NOT happen, or on the operator's text still
   * being reachable afterwards; asserting only "putAutosave was called" would pass under the bug.
   */
  it("stops scheduling further autosaves once the server reports applied:false", async () => {
    const port = createFakePort({ putAutosave: vi.fn(async () => ({ applied: false })) });
    const { result } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    act(() => result.current.scheduleAutosave(DOC_DRAFT));
    await act(async () => vi.advanceTimersByTimeAsync(IDLE_MS_PLUS_MARGIN));
    expect(port.putAutosave).toHaveBeenCalledTimes(1); // the one tick that discovered the stale basis

    // An hour of further typing against that same superseded basis. Every one of these would be
    // refused by the server's version guard, so none of them may be sent at all.
    for (let i = 0; i < 5; i += 1) {
      act(() => result.current.scheduleAutosave({ ...DOC_DRAFT, title: `Kept typing ${i}` }));
      await act(async () => vi.advanceTimersByTimeAsync(IDLE_MS_PLUS_MARGIN));
    }

    expect(port.putAutosave).toHaveBeenCalledTimes(1);
  });

  it("surfaces staleBasis carrying the refused draft, so the editor can say something true", async () => {
    const port = createFakePort({ putAutosave: vi.fn(async () => ({ applied: false })) });
    const { result } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));
    expect(result.current.staleBasis).toBeNull();

    const typed = { ...DOC_DRAFT, title: "An hour of work" };
    act(() => result.current.scheduleAutosave(typed));
    await act(async () => vi.advanceTimersByTimeAsync(IDLE_MS_PLUS_MARGIN));

    // The refused text itself is carried, not merely a boolean — losing the operator's work while
    // telling them about a conflict would be worse than the silent drop this fixes.
    expect(result.current.staleBasis).toEqual({ baseVersion: 1, draft: typed });
  });

  it("resumes autosaving on its own once the caller supplies a fresh basis — a reload needs no manual reset", async () => {
    const port = createFakePort({
      putAutosave: vi.fn(async ({ draft }: { id: string; draft: StandingDraftAutosaveInput }) => ({ applied: draft.baseVersion !== 1 })),
    });
    const { result } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    act(() => result.current.scheduleAutosave(DOC_DRAFT));
    await act(async () => vi.advanceTimersByTimeAsync(IDLE_MS_PLUS_MARGIN));
    // Exact, not `.not.toBeNull()` — an absent property is `undefined`, which passes that check
    // while proving nothing about the state this test is here to pin.
    expect(result.current.staleBasis).toEqual({ baseVersion: 1, draft: DOC_DRAFT });

    // The editor reloaded the row and now edits version 2 — the gate must lift by itself.
    const fresh = { ...DOC_DRAFT, baseVersion: 2, title: "After the reload" };
    act(() => result.current.scheduleAutosave(fresh));
    await act(async () => vi.advanceTimersByTimeAsync(IDLE_MS_PLUS_MARGIN));

    expect(result.current.staleBasis).toBeNull();
    // Read off the mock, not `putAutosaveCalls` — this test supplies its OWN `putAutosave`, which
    // does not feed the fake's recorder.
    expect(port.putAutosave).toHaveBeenCalledTimes(2);
    expect(vi.mocked(port.putAutosave).mock.calls.map(([{ draft }]) => draft)).toEqual([DOC_DRAFT, fresh]);
  });

  it("keeps the refused text in a per-tab local backup, and offers it as a recoverable draft after a reload the server has nothing parked for", async () => {
    const port = createFakePort({ putAutosave: vi.fn(async () => ({ applied: false })) });
    const typed = { ...DOC_DRAFT, title: "An hour of work" };
    const first = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    act(() => first.result.current.scheduleAutosave(typed));
    await act(async () => vi.advanceTimersByTimeAsync(IDLE_MS_PLUS_MARGIN));
    first.unmount();

    // The reload. The other tab's real save already cleared the server-side draft, so the mount
    // check finds nothing there — without the local backup this operator gets no banner at all.
    const second = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));
    await act(async () => vi.advanceTimersByTimeAsync(0));

    expect(second.result.current.recoverableDraft).toMatchObject({ title: "An hour of work", baseVersion: 1 });
  });

  it("clearStandingDraft drops the stale-basis state and the local backup — a real save must not leave a ghost banner behind", async () => {
    const port = createFakePort({ putAutosave: vi.fn(async () => ({ applied: false })) });
    const first = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    act(() => first.result.current.scheduleAutosave(DOC_DRAFT));
    await act(async () => vi.advanceTimersByTimeAsync(IDLE_MS_PLUS_MARGIN));
    expect(first.result.current.staleBasis).toEqual({ baseVersion: 1, draft: DOC_DRAFT });

    await act(async () => first.result.current.clearStandingDraft());
    expect(first.result.current.staleBasis).toBeNull();
    first.unmount();

    const second = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(second.result.current.recoverableDraft).toBeNull();
  });

  it("clears a local backup the operator discarded on a LATER mount — the gate that wrote it is long gone by then", async () => {
    const port = createFakePort({ putAutosave: vi.fn(async () => ({ applied: false })) });
    const first = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));
    act(() => first.result.current.scheduleAutosave(DOC_DRAFT));
    await act(async () => vi.advanceTimersByTimeAsync(IDLE_MS_PLUS_MARGIN));
    first.unmount();

    // The reload the operator actually performs. The banner offers the mirrored text; they discard.
    const second = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(second.result.current.recoverableDraft).not.toBeNull();
    await act(async () => second.result.current.clearStandingDraft());
    second.unmount();

    // A discarded draft must stay discarded. Asserting on a THIRD mount, not on `localStorage`
    // directly, because the ghost the operator would actually see is the banner, not the key.
    const third = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(third.result.current.recoverableDraft).toBeNull();
  });

  it("keeps the local backup while the gate lifts — editing on a fresh basis has persisted nothing yet", async () => {
    const port = createFakePort({ putAutosave: vi.fn(async () => ({ applied: false })) });
    const { result, unmount } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    act(() => result.current.scheduleAutosave({ ...DOC_DRAFT, title: "An hour of work" }));
    await act(async () => vi.advanceTimersByTimeAsync(IDLE_MS_PLUS_MARGIN));
    // The editor reloads the row: the gate lifts and a retry is merely SCHEDULED (timers are not
    // advanced). At this exact instant nothing has been written anywhere — so a version that
    // dropped the mirror alongside the gate has just thrown the operator's only durable copy away,
    // and this asserts on the mirror itself rather than on a later mount, which a refused retry
    // would silently repopulate.
    act(() => result.current.scheduleAutosave({ ...DOC_DRAFT, baseVersion: 2, title: "After the reload" }));

    expect(standingDraftLocalBackup.read({ entryId: "post-1" })).toMatchObject({ title: "An hour of work", baseVersion: 1 });
    unmount();
  });

  it("does not carry a stale basis across an entryId change — a gate for one entry must not silence another", async () => {
    const port = createFakePort({
      putAutosave: vi.fn(async ({ id }: { id: string; draft: StandingDraftAutosaveInput }) => ({ applied: id === "post-1" ? false : true })),
    });
    const { result, rerender } = renderHook(
      ({ entryId }: { entryId: string }) => useStandingDraftAutosave({ port, entryId, enabled: true }),
      { initialProps: { entryId: "post-1" } }
    );

    act(() => result.current.scheduleAutosave(DOC_DRAFT));
    await act(async () => vi.advanceTimersByTimeAsync(IDLE_MS_PLUS_MARGIN));
    expect(result.current.staleBasis).toEqual({ baseVersion: 1, draft: DOC_DRAFT });

    // A different entry that happens to be on version 1 too — the overwhelmingly common case.
    rerender({ entryId: "post-2" });
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(result.current.staleBasis).toBeNull();

    act(() => result.current.scheduleAutosave(DOC_DRAFT));
    await act(async () => vi.advanceTimersByTimeAsync(IDLE_MS_PLUS_MARGIN));
    expect(vi.mocked(port.putAutosave).mock.calls.map(([{ id }]) => id)).toEqual(["post-1", "post-2"]);
  });

  /**
   * `supersedeBasis` (2026-09-16, reviewer finding 2) — the editor replaced its basis with an
   * externally-written row. Before it existed, a write built on the old basis could still reach the
   * server after that (queued in the debounce, scheduled by a render that committed just before the
   * replacement, or already in flight), be refused, and pause autosaving plus mirror text for a
   * version the editor had already left. Each test asserts on a write or a mirror that provably did
   * not happen.
   */
  it("supersedeBasis cancels a pending write built on an older basis — it never fires", async () => {
    const port = createFakePort({ putAutosave: vi.fn(async () => ({ applied: false })) });
    const { result } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    act(() => result.current.scheduleAutosave(DOC_DRAFT));
    act(() => result.current.supersedeBasis(2));
    await act(async () => vi.advanceTimersByTimeAsync(IDLE_MS_PLUS_MARGIN));

    expect(port.putAutosave).not.toHaveBeenCalled();
    expect(result.current.staleBasis).toBeNull();
    expect(standingDraftLocalBackup.read({ entryId: "post-1" })).toBeNull();
  });

  it("supersedeBasis drops an older-basis schedule that arrives AFTER it, and still sends one on the new basis", async () => {
    const port = createFakePort();
    const { result } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    act(() => result.current.supersedeBasis(2));
    // A render that committed before the replacement runs its autosave effect late.
    act(() => result.current.scheduleAutosave(DOC_DRAFT));
    await act(async () => vi.advanceTimersByTimeAsync(IDLE_MS_PLUS_MARGIN));
    expect(port.putAutosaveCalls).toEqual([]);

    const onNewBasis = { ...DOC_DRAFT, baseVersion: 2, title: "Typed after the reload" };
    act(() => result.current.scheduleAutosave(onNewBasis));
    await act(async () => vi.advanceTimersByTimeAsync(IDLE_MS_PLUS_MARGIN));
    expect(port.putAutosaveCalls).toEqual([onNewBasis]);
  });

  it("supersedeBasis ignores the refusal of an older-basis write already in flight — no pause, no mirror", async () => {
    let refuse!: () => void;
    const port = createFakePort({
      putAutosave: vi.fn(
        () =>
          new Promise<{ applied: boolean }>((resolve) => {
            refuse = () => resolve({ applied: false });
          })
      ),
    });
    const { result } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    act(() => result.current.scheduleAutosave(DOC_DRAFT));
    await act(async () => vi.advanceTimersByTimeAsync(IDLE_MS_PLUS_MARGIN));
    expect(port.putAutosave).toHaveBeenCalledTimes(1);

    act(() => result.current.supersedeBasis(2));
    await act(async () => {
      refuse();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(result.current.staleBasis).toBeNull();
    expect(standingDraftLocalBackup.read({ entryId: "post-1" })).toBeNull();
  });

  it("supersedeBasis lifts a gate recorded on an older basis, but keeps that refusal's mirror", async () => {
    const port = createFakePort({ putAutosave: vi.fn(async () => ({ applied: false })) });
    const { result } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    act(() => result.current.scheduleAutosave({ ...DOC_DRAFT, title: "Refused before the replacement" }));
    await act(async () => vi.advanceTimersByTimeAsync(IDLE_MS_PLUS_MARGIN));
    expect(result.current.staleBasis).not.toBeNull();

    act(() => result.current.supersedeBasis(2));

    expect(result.current.staleBasis).toBeNull();
    // Nothing has accepted that text anywhere, so the mirror is still its only durable copy.
    expect(standingDraftLocalBackup.read({ entryId: "post-1" })).toMatchObject({ title: "Refused before the replacement" });
  });

  it("supersedeBasis does not carry across an entryId change — another entry's version 1 is not 'older'", async () => {
    const port = createFakePort();
    const { result, rerender } = renderHook(
      ({ entryId }: { entryId: string }) => useStandingDraftAutosave({ port, entryId, enabled: true }),
      { initialProps: { entryId: "post-1" } }
    );

    act(() => result.current.supersedeBasis(7));
    rerender({ entryId: "post-2" });
    await act(async () => vi.advanceTimersByTimeAsync(0));

    act(() => result.current.scheduleAutosave(DOC_DRAFT));
    await act(async () => vi.advanceTimersByTimeAsync(IDLE_MS_PLUS_MARGIN));
    expect(port.putAutosaveCalls).toEqual([DOC_DRAFT]);
  });

  it("prefers the newer local draft over an older server autosave when both exist", async () => {
    const port = createFakePort({
      putAutosave: vi.fn(async () => ({ applied: false })),
      getAutosave: vi.fn(async () => ({ autosave: fakeSnapshot({ title: "From the server" }) })),
    });
    const first = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    act(() => first.result.current.scheduleAutosave({ ...DOC_DRAFT, title: "From this tab" }));
    await act(async () => vi.advanceTimersByTimeAsync(IDLE_MS_PLUS_MARGIN));
    first.unmount();

    const second = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));
    await act(async () => vi.advanceTimersByTimeAsync(0));

    expect(second.result.current.recoverableDraft).toMatchObject({ title: "From this tab" });
  });
});

/** One millisecond past the hook's own `IDLE_DEBOUNCE_MS` — kept local to the test (not imported)
 *  so this suite pins observable behavior, not the module's internal constant. */
const IDLE_MS_PLUS_MARGIN = 3001;

/** Forces `document.visibilityState` to `"hidden"` for one assertion — jsdom hard-codes it to
 *  `"visible"` and offers no setter, so the property is redefined and restored around the test
 *  rather than mutated globally. Returns the restore function. */
function hideDocument(): () => void {
  const original = Object.getOwnPropertyDescriptor(Document.prototype, "visibilityState");
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
  return () => {
    delete (document as unknown as Record<string, unknown>).visibilityState;
    if (original) Object.defineProperty(Document.prototype, "visibilityState", original);
  };
}

/**
 * REGRESSION (2026-09-07 audit claim #3): the exit flush must use an unload-safe transport.
 *
 * `pagehide` / `visibilitychange`→hidden are the last events a page reliably gets. An ordinary
 * `fetch` started from one of them is cancelled when the browser tears the document down, so the
 * very write these listeners exist to make — the newest edit, still sitting in the debounce window
 * — was the one most likely to be dropped. `fetch(..., { keepalive: true })` is what survives; the
 * flush that runs on UNMOUNT must NOT ask for it, because the SPA is still alive there and
 * `keepalive` carries a 64 KiB body ceiling an ordinary request does not.
 */
describe("exit flushes use an unload-safe transport", () => {
  // Own timer setup: this block sits outside the `useStandingDraftAutosave` describe above and so
  // does not inherit its `beforeEach`.
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** Every `putAutosave` call's options bag, in call order — `createFakePort` records only drafts. */
  function portRecordingOptions() {
    const optionsSeen: Array<{ keepalive?: boolean } | undefined> = [];
    const port = createFakePort({
      putAutosave: vi.fn(async (_required: { id: string; draft: StandingDraftAutosaveInput }, options?: { keepalive?: boolean }) => {
        optionsSeen.push(options);
        return { applied: true };
      }),
    });
    return { port, optionsSeen };
  }

  it("asks for keepalive on pagehide — the tab-close / reload case", async () => {
    const { port, optionsSeen } = portRecordingOptions();
    const { result } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    act(() => result.current.scheduleAutosave(DOC_DRAFT));
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(optionsSeen).toEqual([{ keepalive: true }]);
  });

  it("asks for keepalive when the document becomes hidden", async () => {
    const { port, optionsSeen } = portRecordingOptions();
    const { result } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    act(() => result.current.scheduleAutosave(DOC_DRAFT));
    const restore = hideDocument();
    try {
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(optionsSeen).toEqual([{ keepalive: true }]);
    } finally {
      restore();
    }
  });

  it("does NOT ask for keepalive on unmount — the SPA is still alive, and keepalive caps the body", async () => {
    const { port, optionsSeen } = portRecordingOptions();
    const { result, unmount } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    act(() => result.current.scheduleAutosave(DOC_DRAFT));
    unmount();
    await act(async () => vi.advanceTimersByTimeAsync(0));

    expect(optionsSeen).toEqual([{ keepalive: false }]);
  });

  it("does NOT ask for keepalive on an ordinary debounced tick", async () => {
    const { port, optionsSeen } = portRecordingOptions();
    const { result } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));

    act(() => result.current.scheduleAutosave(DOC_DRAFT));
    await act(async () => vi.advanceTimersByTimeAsync(3001));

    expect(optionsSeen).toEqual([{ keepalive: false }]);
  });
});

// Exercise both live dependency bindings, rather than stopping at a fake port.
describe.each([["page", defaultPageEditorPort], ["post", defaultPostEditorPort]] as const)("%s autosave binding", (_name, port) => {
  it("forwards the exit keepalive flag to fetch and leaves ordinary ticks uncapped", async () => {
    vi.useFakeTimers();
    const calls: RequestInit[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      calls.push(init);
      return new Response(JSON.stringify({ autosave: null, applied: true }), { status: 200 });
    }));
    const { result, unmount } = renderHook(() => useStandingDraftAutosave({ port, entryId: "post-1", enabled: true }));
    try {
      await act(async () => vi.advanceTimersByTimeAsync(0));
      act(() => result.current.scheduleAutosave(DOC_DRAFT));
      await act(async () => vi.advanceTimersByTimeAsync(3000));
      act(() => result.current.scheduleAutosave({ ...DOC_DRAFT, title: "Exit edit" }));
      await act(async () => {
        window.dispatchEvent(new Event("pagehide"));
        await vi.advanceTimersByTimeAsync(0);
      });
      const writes = calls.filter((init) => init.method === "PUT");
      expect(writes).toHaveLength(2);
      expect(writes[0].keepalive).toBeUndefined();
      expect(writes[1].keepalive).toBe(true);
      expect(JSON.parse(String(writes[1].body)).title).toBe("Exit edit");
    } finally {
      unmount();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});

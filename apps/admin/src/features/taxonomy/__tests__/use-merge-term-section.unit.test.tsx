import { act, renderHook, waitFor } from "@/__tests__/render-with-jini-kits";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { useMergeTermSection } from "@jini-ai/admin/screens/taxonomy/hooks/use-merge-term-section.hooks";
import { useWiredMergeTermSection } from "../taxonomy-wired.hooks";
import { createFakeMergeTermSectionPort } from "@jini-ai/admin/screens/taxonomy/hooks/merge-term-section-dependencies.hooks";
import type { AdminTerm, MergeTermPlanDetails } from "@jini-ai/admin/screens/taxonomy/api/taxonomy-api.types";
import type { GatedPlanResult } from "@jini-ai/core/contracts/site/gated-results";
import { taxonomyHostKit } from "../taxonomy-host-ports";

/**
 * @file `useMergeTermSection` — the plan/confirm/execute merge-term ceremony (ADR-044,
 * SPEC-018 C-207). The state machine is the point of this hook: `step` must only ever advance
 * (idle → planned → confirmed) on a successful call, an error at any step must NOT advance it, and
 * changing `term` mid-wizard must reset everything rather than let a stale plan/confirmation token
 * survive onto a different term.
 *
 * `wrapper` (2026-08-12, `@jini-ai/ui/fetch-query` migration): plan/confirm/execute now go through
 * `useFetchMutation`, which throws without a `FetchQueryProvider` ancestor.
 *
 * `error` assertions below are wrapped in `waitFor` (same migration): `error` is now DERIVED from
 * three independent `useMutation`s' own `.error`, which — unlike `step`/`plan`/`confirmationToken`
 * (plain `useState`, already settled synchronously inside the same handler) — updates on a render
 * Jini schedules after `mutate` settles. Reading it as a bare synchronous `expect` right
 * after `act()` raced that render under this file's own three-mutation-per-hook load (flaky, not
 * deterministically failing) — the other four migrated taxonomy hook test files, each with only one
 * mutation in flight at a time, did not need this.
 */

function wrapper({ children }: { children: React.ReactNode }) {
  return <FetchQueryProvider>{children}</FetchQueryProvider>;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function termFixture(overrides: Partial<AdminTerm> = {}): AdminTerm {
  return {
    id: "from1",
    taxonomyId: "tax1",
    parentId: null,
    name: "From Term",
    status: "active",
    updatedAt: "2026-08-01T00:00:00.000Z",
    version: 1,
    ...overrides,
  };
}

const PLAN_RESPONSE = {
  planId: "plan1",
  planHash: "hash1",
  details: { fromTermId: "from1", intoTermId: "into1", overlapLossDisclosed: true, overlappingContentCount: 3 },
};
const CONFIRM_RESPONSE = { confirmationToken: "token1" };

let fetchMock: ReturnType<typeof vi.fn<(...args: any[]) => any>>;

beforeEach(() => {
  fetchMock = vi.fn();
  // `useMergeTermSection` now also calls `useAdminLocale()` (real `fetch`, not this hook's own
  // concern), which would otherwise consume one of this file's strictly-ordered
  // `mockResolvedValueOnce` slots and shift every later assertion by one call. Routed to a fixed
  // default-locale response outside `fetchMock`'s own call queue — same interceptor pattern
  // `Members.unit.test.tsx` uses.
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (String(url).includes("/settings/effective") && String(url).includes("namespace=core.language")) {
      return Promise.resolve(
        new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } }),
      );
    }
    return fetchMock(url, init);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("startPlan", () => {
  it("is a no-op with no intoTermId chosen — no fetch, step stays idle", async () => {
    const { result } = renderHook(() => useWiredMergeTermSection({ term: termFixture(), onMerged: vi.fn() }), { wrapper });
    await act(async () => {
      await result.current.startPlan();
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.step).toBe("idle");
  });

  it("advances to 'planned' and stores plan details on success", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(PLAN_RESPONSE));
    const { result } = renderHook(() => useWiredMergeTermSection({ term: termFixture(), onMerged: vi.fn() }), { wrapper });
    act(() => result.current.setIntoTermId("into1"));

    await act(async () => {
      await result.current.startPlan();
    });

    expect(fetchMock.mock.calls[0][0]).toMatch(/\/taxonomy\/terms\/from1\/merge\/plan$/);
    expect(fetchMock.mock.calls[0][1].method).toBe("POST");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ intoTermId: "into1" });
    expect(result.current.step).toBe("planned");
    expect(result.current.plan).toEqual({ planId: "plan1", planHash: "hash1", overlappingContentCount: 3 });
    expect(result.current.busy).toBe(false);
  });

  it("stays on 'idle' and sets an error when planning fails", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "cycle detected" }, 409));
    const { result } = renderHook(() => useWiredMergeTermSection({ term: termFixture(), onMerged: vi.fn() }), { wrapper });
    act(() => result.current.setIntoTermId("into1"));

    await act(async () => {
      await result.current.startPlan();
    });

    expect(result.current.step).toBe("idle");
    await waitFor(() => expect(result.current.error).toBe("cycle detected"));
    expect(result.current.plan).toBeNull();
  });
});

describe("doConfirm", () => {
  it("is a no-op with no plan yet — no fetch, step stays idle", async () => {
    const { result } = renderHook(() => useWiredMergeTermSection({ term: termFixture(), onMerged: vi.fn() }), { wrapper });
    await act(async () => {
      await result.current.doConfirm();
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.step).toBe("idle");
  });

  async function planned() {
    fetchMock.mockResolvedValueOnce(jsonResponse(PLAN_RESPONSE));
    const view = renderHook(() => useWiredMergeTermSection({ term: termFixture(), onMerged: vi.fn() }), { wrapper });
    act(() => view.result.current.setIntoTermId("into1"));
    await act(async () => {
      await view.result.current.startPlan();
    });
    return view;
  }

  it("advances to 'confirmed' and stores the confirmation token on success", async () => {
    const { result } = await planned();
    fetchMock.mockResolvedValueOnce(jsonResponse(CONFIRM_RESPONSE));

    await act(async () => {
      await result.current.doConfirm();
    });

    expect(result.current.step).toBe("confirmed");
    expect(result.current.confirmationToken).toBe("token1");
  });

  it("stays on 'planned' (does not advance) and sets an error when confirming fails", async () => {
    const { result } = await planned();
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "plan expired" }, 409));

    await act(async () => {
      await result.current.doConfirm();
    });

    expect(result.current.step).toBe("planned");
    await waitFor(() => expect(result.current.error).toBe("plan expired"));
    expect(result.current.confirmationToken).toBeNull();
  });
});

describe("doExecute", () => {
  it("is a no-op with no confirmationToken yet — no fetch, onMerged not called", async () => {
    const onMerged = vi.fn();
    const { result } = renderHook(() => useWiredMergeTermSection({ term: termFixture(), onMerged }), { wrapper });
    await act(async () => {
      await result.current.doExecute();
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onMerged).not.toHaveBeenCalled();
  });

  async function confirmed(onMerged: () => void) {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(PLAN_RESPONSE))
      .mockResolvedValueOnce(jsonResponse(CONFIRM_RESPONSE));
    const view = renderHook(() => useWiredMergeTermSection({ term: termFixture(), onMerged }), { wrapper });
    act(() => view.result.current.setIntoTermId("into1"));
    await act(async () => {
      await view.result.current.startPlan();
    });
    await act(async () => {
      await view.result.current.doConfirm();
    });
    return view;
  }

  it("calls onMerged on a successful execute", async () => {
    const onMerged = vi.fn();
    const { result } = await confirmed(onMerged);
    fetchMock.mockResolvedValueOnce(jsonResponse({ mergedCount: 3 }));

    await act(async () => {
      await result.current.doExecute();
    });

    expect(onMerged).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const [index, stage, body] of [
      [0, "plan", { intoTermId: "into1" }],
      [1, "confirm", { planId: "plan1", planHash: "hash1" }],
      [2, "execute", { intoTermId: "into1", confirmationToken: "token1" }],
    ] as const) {
      const [url, init] = fetchMock.mock.calls[index];
      expect(url).toMatch(new RegExp(`/taxonomy/terms/from1/merge/${stage}$`));
      expect(init.method).toBe("POST");
      expect(JSON.parse(init.body)).toEqual(body);
    }
    await waitFor(() => expect(result.current.error).toBeNull());
  });

  it("sets an error and does NOT call onMerged when execute fails", async () => {
    const onMerged = vi.fn();
    const { result } = await confirmed(onMerged);
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "already merged" }, 409));

    await act(async () => {
      await result.current.doExecute();
    });

    expect(onMerged).not.toHaveBeenCalled();
    await waitFor(() => expect(result.current.error).toBe("already merged"));
    // Still confirmed — a failed execute must not silently drop the token the operator would need
    // to retry.
    expect(result.current.step).toBe("confirmed");
  });
});

describe("resetting when the term changes mid-wizard", () => {
  it("clears intoTermId/step/plan/confirmationToken/error when a new term id is passed in", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(PLAN_RESPONSE))
      .mockResolvedValueOnce(jsonResponse(CONFIRM_RESPONSE))
      .mockResolvedValueOnce(jsonResponse({ error: "merge refused" }, 409));
    const { result, rerender } = renderHook(({ term }) => useWiredMergeTermSection({ term, onMerged: vi.fn() }), {
      initialProps: { term: termFixture({ id: "from1" }) },
      wrapper,
    });
    act(() => result.current.setIntoTermId("into1"));
    await act(async () => {
      await result.current.startPlan();
    });
    expect(result.current.step).toBe("planned");
    await act(async () => { await result.current.doConfirm(); });
    expect(result.current.step).toBe("confirmed");
    expect(result.current.confirmationToken).toBe("token1");
    await act(async () => { await result.current.doExecute(); });
    await waitFor(() => expect(result.current.error).toBe("merge refused"));

    rerender({ term: termFixture({ id: "from2", name: "Different Term" }) });

    await waitFor(() => expect(result.current.step).toBe("idle"));
    expect(result.current.intoTermId).toBe("");
    expect(result.current.plan).toBeNull();
    expect(result.current.confirmationToken).toBeNull();
    expect(result.current.error).toBeNull();
  });
});

describe("stale settlement across a term switch mid-wizard (no key={term.id} remount)", () => {
  it.each(["confirm", "execute"] as const)("drops a stale %s settlement after switching terms", async (stage) => {
    const port = createFakeMergeTermSectionPort();
    const onMerged = vi.fn();
    let settle!: () => void;
    const held = new Promise<void>((resolve) => { settle = resolve; });
    const method = stage === "confirm" ? "confirmMergeTerm" : "executeMergeTerm";
    if (stage === "confirm") {
      vi.spyOn(port, "confirmMergeTerm").mockImplementation(async () => {
        await held;
        return { confirmationToken: "stale-token" };
      });
    } else {
      vi.spyOn(port, "executeMergeTerm").mockImplementation(async () => {
        await held;
        return { mergedCount: 1 };
      });
    }
    const { result, rerender } = renderHook(
      ({ term }) => useMergeTermSection({ options: { term, onMerged }, port: port, locale: "en", kit: taxonomyHostKit }),
      { initialProps: { term: termFixture() }, wrapper }
    );
    act(() => result.current.setIntoTermId("into1"));
    await act(async () => { await result.current.startPlan(); });
    if (stage === "execute") {
      await act(async () => { await result.current.doConfirm(); });
    }
    let pending!: Promise<void>;
    act(() => { pending = stage === "confirm" ? result.current.doConfirm() : result.current.doExecute(); });
    await waitFor(() => expect(port[method]).toHaveBeenCalledTimes(1));
    rerender({ term: termFixture({ id: "from2" }) });
    act(() => result.current.setIntoTermId("into2"));
    await act(async () => { settle(); await pending; });
    expect(result.current.intoTermId).toBe("into2");
    expect(result.current.step).toBe("idle");
    expect(result.current.plan).toBeNull();
    expect(result.current.confirmationToken).toBeNull();
    expect(result.current.error).toBeNull();
    expect(result.current.busy).toBe(false);
    expect(onMerged).not.toHaveBeenCalled();
  });

  /**
   * `Taxonomy.tsx` mounts `MergeTermSection` (inside `TermDetailPanel`) with no `key={term.id}` —
   * switching the selected term re-renders the SAME hook instance with a new `term` prop rather than
   * remounting a fresh one. The term-change effect resets `step`/`plan`/`error` the moment `term`
   * changes, but a `startPlan()` call already in flight for the PREVIOUS term has no way to know
   * that happened: its `then` still unconditionally advances `step`/`plan`, landing them onto the
   * NEW term's wizard. Same class of bug `use-widget-instance-editor.hooks.ts`'s `activeEntityRef`
   * guard fixes for its own save()-after-navigate case, and `use-term-detail-panel.hooks.ts`'s
   * `activeTermIdRef` now fixes for its sibling `rename()` case.
   */
  it("a plan started for term A that settles AFTER switching to term B must not advance B's wizard", async () => {
    const port = createFakeMergeTermSectionPort({ overlappingContentCount: 3 });
    let resolvePlan!: (v: GatedPlanResult<MergeTermPlanDetails>) => void;
    port.planMergeTerm = vi.fn(
      () => new Promise<GatedPlanResult<MergeTermPlanDetails>>((resolve) => (resolvePlan = resolve))
    );

    const { result, rerender } = renderHook(
      ({ term }) => useMergeTermSection({ options: { term, onMerged: vi.fn() }, port: port, locale: "en", kit: taxonomyHostKit }),
      { initialProps: { term: termFixture({ id: "from1" }) }, wrapper }
    );
    act(() => result.current.setIntoTermId("into1"));
    act(() => {
      void result.current.startPlan();
    });
    await waitFor(() => expect(port.planMergeTerm).toHaveBeenCalledTimes(1));

    // Operator switches the selected term to a DIFFERENT one while A's plan is still in flight.
    rerender({ term: termFixture({ id: "from2", name: "Different Term" }) });
    await waitFor(() => expect(result.current.intoTermId).toBe(""));
    expect(result.current.step).toBe("idle");

    // A's stale plan now settles.
    await act(async () => {
      resolvePlan({
        planId: "plan1",
        planHash: "hash1",
        details: { fromTermId: "from1", intoTermId: "into1", overlapLossDisclosed: true, overlappingContentCount: 3 },
      });
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    // Must still read as term B's untouched wizard — A's late plan must not advance `step` or
    // populate `plan` on a wizard that is now showing a different term.
    expect(result.current.step).toBe("idle");
    expect(result.current.plan).toBeNull();
  });
});

describe("useMergeTermSection — injected port", () => {
  it("plans through the fake port and stores plan details, with no fetch involved", async () => {
    const networkMock = vi.fn();
    vi.stubGlobal("fetch", networkMock);
    const port = createFakeMergeTermSectionPort({ overlappingContentCount: 5 });

    const { result } = renderHook(() => useMergeTermSection({ options: { term: termFixture(), onMerged: vi.fn() }, port: port, locale: "en", kit: taxonomyHostKit }), { wrapper });
    act(() => result.current.setIntoTermId("into1"));
    await act(async () => {
      await result.current.startPlan();
    });

    expect(result.current.step).toBe("planned");
    expect(result.current.plan?.overlappingContentCount).toBe(5);
    expect(networkMock).not.toHaveBeenCalled();
  });

  it("runs the full plan/confirm/execute ceremony through the port and calls onMerged", async () => {
    const port = createFakeMergeTermSectionPort();
    const planSpy = vi.spyOn(port, "planMergeTerm");
    const confirmSpy = vi.spyOn(port, "confirmMergeTerm");
    const executeSpy = vi.spyOn(port, "executeMergeTerm");
    const onMerged = vi.fn();
    const { result } = renderHook(() => useMergeTermSection({ options: { term: termFixture(), onMerged }, port: port, locale: "en", kit: taxonomyHostKit }), { wrapper });

    act(() => result.current.setIntoTermId("into1"));
    await act(async () => {
      await result.current.startPlan();
    });
    await act(async () => {
      await result.current.doConfirm();
    });
    await act(async () => {
      await result.current.doExecute();
    });

    expect(planSpy).toHaveBeenCalledWith({ fromTermId: "from1", intoTermId: "into1" });
    expect(confirmSpy).toHaveBeenCalledWith({ fromTermId: "from1", planId: "fake-plan-1", planHash: "fake-hash-1" });
    expect(executeSpy).toHaveBeenCalledWith({ fromTermId: "from1", intoTermId: "into1", confirmationToken: "fake-confirmation-token" });
    expect(onMerged).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(result.current.error).toBeNull());
  });

  it("surfaces a rejected planMergeTerm call's message on the error channel", async () => {
    const port = createFakeMergeTermSectionPort({ planError: "cycle detected" });
    const { result } = renderHook(() => useMergeTermSection({ options: { term: termFixture(), onMerged: vi.fn() }, port: port, locale: "en", kit: taxonomyHostKit }), { wrapper });
    act(() => result.current.setIntoTermId("into1"));

    await act(async () => {
      await result.current.startPlan();
    });

    expect(result.current.step).toBe("idle");
    await waitFor(() => expect(result.current.error).toBe("Failed to plan the merge"));
  });

  it("keeps the plan available when the fake rejects confirmation", async () => {
    const port = createFakeMergeTermSectionPort({ confirmError: "plan expired" });
    const onMerged = vi.fn();
    const { result } = renderHook(() => useMergeTermSection({ options: { term: termFixture(), onMerged }, port: port, locale: "en", kit: taxonomyHostKit }), { wrapper });
    act(() => result.current.setIntoTermId("into1"));
    await act(async () => { await result.current.startPlan(); });
    await act(async () => { await result.current.doConfirm(); });

    await waitFor(() => expect(result.current.error).toBe("Failed to confirm the merge"));
    expect(result.current.step).toBe("planned");
    expect(result.current.plan).toEqual({ planId: "fake-plan-1", planHash: "fake-hash-1", overlappingContentCount: 0 });
    expect(result.current.confirmationToken).toBeNull();
    expect(result.current.busy).toBe(false);
    expect(onMerged).not.toHaveBeenCalled();
  });

  it("retains the confirmed ceremony without reporting a merge when the fake rejects execution", async () => {
    const port = createFakeMergeTermSectionPort({ executeError: "merge refused" });
    const onMerged = vi.fn();
    const { result } = renderHook(() => useMergeTermSection({ options: { term: termFixture(), onMerged }, port: port, locale: "en", kit: taxonomyHostKit }), { wrapper });
    act(() => result.current.setIntoTermId("into1"));
    await act(async () => { await result.current.startPlan(); });
    await act(async () => { await result.current.doConfirm(); });
    await act(async () => { await result.current.doExecute(); });

    await waitFor(() => expect(result.current.error).toBe("Failed to execute the merge"));
    expect(result.current.step).toBe("confirmed");
    expect(result.current.confirmationToken).toBe("fake-confirmation-token");
    expect(result.current.busy).toBe(false);
    expect(onMerged).not.toHaveBeenCalled();
  });
});

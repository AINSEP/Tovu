import { act, renderHook, waitFor } from "@/__tests__/fetch-query-render";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import type { AdminSchemaState } from "@jini-ai/admin/core";
import { useMigrateForwardSection } from "@jini-ai/admin/screens/database/hooks/use-migrate-forward-section.hooks";
import { MIGRATE_FORWARD_SECTION_HOST, createFakeMigrateForwardSectionPort, useWiredMigrateForwardSection } from "../hooks/migrate-forward-section-dependencies.hooks";
import { useSchemaStateSection } from "@jini-ai/admin/screens/database/hooks/use-schema-state-section.hooks";
import { SCHEMA_STATE_SECTION_HOST } from "../hooks/schema-state-section-dependencies.hooks";
import { useTimelineSection } from "@jini-ai/admin/screens/database/hooks/use-timeline-section.hooks";
import { TIMELINE_SECTION_HOST, createFakeTimelineSectionPort } from "../hooks/timeline-section-dependencies.hooks";

/**
 * @file `useMigrateForwardSection` — the Database screen's plan/confirm/execute ceremony
 * (ADR-041 §3, SPEC-017 C-103/C-105). No initial fetch (unlike its two sibling sections): the
 * ceremony only starts on an explicit `startPlan()` call, so there is nothing to await before the
 * first assertion in most of these tests.
 *
 * The ordering guard worth pinning here: `doConfirm`/`doExecute` are no-ops without their
 * predecessor's output (`plan`/`confirmationToken`) — the ceremony cannot be driven out of order
 * even if a caller invoked the later step directly.
 *
 * `fetch-query` migration (2026-08-12): every `renderHook` now needs `wrapper: FetchQueryProvider`
 * — see `Jini redirects/react/__tests__/use-redirects.hooks.unit.test.tsx`'s identical wrapper for the pilot
 * precedent. `startPlan`/`doConfirm` have no `invalidates` — they write nothing another screen reads
 * — but `doExecute` invalidates `KEYS.schemaState` and `KEYS.timelineAll` (see the hook file's own
 * header and the "re-reads what a migration changes" describe below), so `useFetchMutation` needs a
 * `FetchQueryCache` in context both to call `useMutation` and to actually invalidate those keys.
 *
 * The bodies below drive the WIRED hook (real `fetch`); the "injected port" describe block at the
 * bottom (2026-08-14, Orc-BASH pass) proves the pure hook is independently testable against
 * `createFakeMigrateForwardSectionPort` with no `fetch` stub for the ceremony calls themselves.
 */

function wrapper({ children }: { children: React.ReactNode }) {
  return <FetchQueryProvider>{children}</FetchQueryProvider>;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

let fetchMock: ReturnType<typeof vi.fn<(...args: any[]) => any>>;

beforeEach(() => {
  fetchMock = vi.fn();
  // `useMigrateForwardSection` now also calls `useAdminLocale()` (real `fetch`, not this hook's
  // own concern), which would otherwise consume one of this file's strictly-ordered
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

describe("initial state", () => {
  it("starts idle, with no fetch call on mount", () => {
    const { result } = renderHook(() => useWiredMigrateForwardSection(), { wrapper });
    expect(result.current.step).toBe("idle");
    expect(result.current.busy).toBe(false);
    expect(result.current.plan).toBeNull();
    expect(result.current.confirmationToken).toBeNull();
    expect(result.current.done).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("startPlan", () => {
  it("sets busy during the request, then plan + step='planned' on success, and busy=false", async () => {
    const { result } = renderHook(() => useWiredMigrateForwardSection(), { wrapper });
    let resolvePlan: ((r: Response) => void) | undefined;
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => (resolvePlan = resolve)));

    let promise!: Promise<void>;
    act(() => {
      promise = result.current.startPlan();
    });
    // `busy` reads Jini's mutation status after React renders the state change. A bare read can
    // race that render; `waitFor` polls until the busy indicator has observed it.
    await waitFor(() => expect(result.current.busy).toBe(true));

    await act(async () => {
      resolvePlan?.(jsonResponse({ planId: "plan1", planHash: "hash1" }));
      await promise;
    });

    expect(result.current.busy).toBe(false);
    expect(result.current.step).toBe("planned");
    expect(result.current.plan).toEqual({ planId: "plan1", planHash: "hash1" });
  });

  it("POSTs to the plan endpoint with no body", async () => {
    const { result } = renderHook(() => useWiredMigrateForwardSection(), { wrapper });
    fetchMock.mockResolvedValueOnce(jsonResponse({ planId: "plan1", planHash: "hash1" }));
    await act(async () => {
      await result.current.startPlan();
    });
    const call = fetchMock.mock.calls[0];
    expect(String(call[0])).toContain("/database/migrate-forward/plan");
    expect((call[1] as RequestInit).method).toBe("POST");
    expect((call[1] as RequestInit).body).toBeUndefined();
  });

  it("on failure, sets the migrate-forward-specific fallback error and leaves step at idle", async () => {
    const { result } = renderHook(() => useWiredMigrateForwardSection(), { wrapper });
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "" }, 500));

    await act(async () => {
      await result.current.startPlan();
    });

    // Same deferred-notification race as `busy` above — `error` is also read off
    // `startPlanMutation.error`, not local state, so it needs the same `waitFor`.
    await waitFor(() => expect(result.current.error).toBe("Failed to plan the forward migration"));
    expect(result.current.step).toBe("idle");
    expect(result.current.busy).toBe(false);
  });
});

describe("doConfirm", () => {
  it("is a no-op with no plan yet — no fetch call, step unchanged", async () => {
    const { result } = renderHook(() => useWiredMigrateForwardSection(), { wrapper });
    await act(async () => {
      await result.current.doConfirm();
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.step).toBe("idle");
  });

  async function planned() {
    const view = renderHook(() => useWiredMigrateForwardSection(), { wrapper });
    fetchMock.mockResolvedValueOnce(jsonResponse({ planId: "plan1", planHash: "hash1" }));
    await act(async () => {
      await view.result.current.startPlan();
    });
    return view;
  }

  it("sends the plan's own planId/planHash, and on success sets confirmationToken + step='confirmed'", async () => {
    const { result } = await planned();
    fetchMock.mockResolvedValueOnce(jsonResponse({ confirmationToken: "tok1" }));

    await act(async () => {
      await result.current.doConfirm();
    });

    const call = fetchMock.mock.calls.at(-1)!;
    expect(JSON.parse(String((call[1] as RequestInit).body))).toEqual({ planId: "plan1", planHash: "hash1" });
    expect(result.current.confirmationToken).toBe("tok1");
    expect(result.current.step).toBe("confirmed");
  });

  it("on failure, sets the confirm-specific fallback error and leaves step at 'planned' (does not regress or advance)", async () => {
    const { result } = await planned();
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "" }, 409));

    await act(async () => {
      await result.current.doConfirm();
    });

    // Same deferred-notification race as `startPlan`'s failure test above.
    await waitFor(() => expect(result.current.error).toBe("Failed to confirm the forward migration"));
    expect(result.current.step).toBe("planned");
    expect(result.current.confirmationToken).toBeNull();
  });
});

describe("doExecute", () => {
  it("is a no-op with no confirmationToken yet — no fetch call even if a plan exists", async () => {
    const view = renderHook(() => useWiredMigrateForwardSection(), { wrapper });
    fetchMock.mockResolvedValueOnce(jsonResponse({ planId: "plan1", planHash: "hash1" }));
    await act(async () => {
      await view.result.current.startPlan();
    });
    const callsBefore = fetchMock.mock.calls.length;

    await act(async () => {
      await view.result.current.doExecute();
    });

    expect(fetchMock.mock.calls.length).toBe(callsBefore);
    expect(view.result.current.step).toBe("planned");
  });

  async function confirmed() {
    const view = renderHook(() => useWiredMigrateForwardSection(), { wrapper });
    fetchMock.mockResolvedValueOnce(jsonResponse({ planId: "plan1", planHash: "hash1" }));
    await act(async () => {
      await view.result.current.startPlan();
    });
    fetchMock.mockResolvedValueOnce(jsonResponse({ confirmationToken: "tok1" }));
    await act(async () => {
      await view.result.current.doConfirm();
    });
    return view;
  }

  it("sends the confirmationToken, and on success sets done=true + step='done'", async () => {
    const { result } = await confirmed();
    fetchMock.mockResolvedValueOnce(jsonResponse({}));

    await act(async () => {
      await result.current.doExecute();
    });

    const call = fetchMock.mock.calls.at(-1)!;
    expect(JSON.parse(String((call[1] as RequestInit).body))).toEqual({ confirmationToken: "tok1" });
    expect(result.current.done).toBe(true);
    expect(result.current.step).toBe("done");
  });

  it("on failure, sets the execute-specific fallback error and leaves done=false, step='confirmed'", async () => {
    const { result } = await confirmed();
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "" }, 500));

    await act(async () => {
      await result.current.doExecute();
    });

    // Same deferred-notification race as `startPlan`'s failure test above.
    await waitFor(() => expect(result.current.error).toBe("Failed to execute the forward migration"));
    expect(result.current.done).toBe(false);
    expect(result.current.step).toBe("confirmed");
  });
});

describe("reset", () => {
  it("clears step, error, plan, confirmationToken, and done back to their initial values from any point in the ceremony", async () => {
    const view = renderHook(() => useWiredMigrateForwardSection(), { wrapper });
    fetchMock.mockResolvedValueOnce(jsonResponse({ planId: "plan1", planHash: "hash1" }));
    await act(async () => {
      await view.result.current.startPlan();
    });
    fetchMock.mockResolvedValueOnce(jsonResponse({ confirmationToken: "tok1" }));
    await act(async () => {
      await view.result.current.doConfirm();
    });

    act(() => view.result.current.reset());

    expect(view.result.current.step).toBe("idle");
    expect(view.result.current.error).toBeNull();
    expect(view.result.current.plan).toBeNull();
    expect(view.result.current.confirmationToken).toBeNull();
    expect(view.result.current.done).toBe(false);
  });
  it("clears done after a completed execution", async () => {
    const port = createFakeMigrateForwardSectionPort();
    const { result } = renderHook(() => useMigrateForwardSection({ port, host: MIGRATE_FORWARD_SECTION_HOST }), { wrapper });
    await act(async () => { await result.current.startPlan(); });
    await act(async () => { await result.current.doConfirm(); });
    await act(async () => { await result.current.doExecute(); });
    expect(result.current.done).toBe(true);
    expect(result.current.step).toBe("done");

    act(() => result.current.reset());

    expect(result.current).toMatchObject({ step: "idle", error: null, plan: null, confirmationToken: null, done: false, busy: false });
  });

  it.each(["plan", "confirm", "execute"] as const)("clears a populated %s mutation error on reset", async (failure) => {
    const port = createFakeMigrateForwardSectionPort({ [`${failure}Error`]: new Error(`${failure} failed`) });
    const { result } = renderHook(() => useMigrateForwardSection({ port, host: MIGRATE_FORWARD_SECTION_HOST }), { wrapper });
    await act(async () => { await result.current.startPlan(); });
    if (failure !== "plan") {
      await act(async () => { await result.current.doConfirm(); });
    }
    if (failure === "execute") {
      await act(async () => { await result.current.doExecute(); });
    }
    // A plain Error is redacted to the step's own fallback (f4b1a253).
    await waitFor(() => expect(result.current.error).toBe(`Failed to ${failure} the forward migration`));

    act(() => result.current.reset());

    await waitFor(() => expect(result.current.error).toBeNull());
    expect(result.current).toMatchObject({ step: "idle", error: null, plan: null, confirmationToken: null, done: false, busy: false });
  });

});

describe("t/locale (2026-08-11, standing i18n rule)", () => {
  /** `Database.tsx` no longer imports `useAdminLocale`/`database-i18n` for this section — `t`/
   *  `locale` must reflect this hook's OWN already-resolved locale (the same one it already used
   *  for its own error strings), not a hardcoded English pass-through. */
  it("t/locale reflect the locale settings fetch's resolved value, not the DEFAULT_LOCALE this hook starts with", async () => {
    // Cast rather than calling `fetchMock` directly — this vitest version's `Mock` type is not
    // itself callable without narrowing (a pre-existing tsc gap this whole file's `beforeEach`
    // already carries; scoped locally here rather than touching that shared declaration).
    const network = fetchMock as unknown as (url: string, init?: RequestInit) => Promise<Response>;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      if (String(url).includes("/settings/effective") && String(url).includes("namespace=core.language")) {
        return Promise.resolve(jsonResponse({ data: [{ key: "locale", value: "es" }] }));
      }
      return network(url, init);
    });

    const { result } = renderHook(() => useWiredMigrateForwardSection(), { wrapper });

    await waitFor(() => expect(result.current.locale).toBe("es"));
    expect(result.current.t("Migrate forward")).toBe("Migrar hacia adelante");
  });
});

describe("injected port (2026-08-14, Orc-BASH pass)", () => {
  /** Drives the pure hook directly against `createFakeMigrateForwardSectionPort` — `fetchMock`
   *  (the real network `useWiredMigrateForwardSection` above goes through) is asserted NEVER
   *  called for the ceremony itself; only this file's own `beforeEach` locale-settings shim still
   *  uses real `fetch`, since `useAdminLocale()` is a separate, un-injected concern from this port. */
  it("runs the full plan -> confirm -> execute ceremony against the fake port with no real fetch call", async () => {
    const port = createFakeMigrateForwardSectionPort({
      plan: { planId: "plan-x", planHash: "hash-x", details: undefined },
      confirmationToken: "tok-x",
      executeResult: { migrated: true },
    });
    const { result } = renderHook(() => useMigrateForwardSection({ port, host: MIGRATE_FORWARD_SECTION_HOST }), { wrapper });

    await act(async () => {
      await result.current.startPlan();
    });
    expect(result.current.plan).toEqual({ planId: "plan-x", planHash: "hash-x" });
    expect(result.current.step).toBe("planned");

    await act(async () => {
      await result.current.doConfirm();
    });
    expect(result.current.confirmationToken).toBe("tok-x");
    expect(result.current.step).toBe("confirmed");

    await act(async () => {
      await result.current.doExecute();
    });
    expect(result.current.done).toBe(true);
    expect(result.current.step).toBe("done");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("surfaces a plan failure from the fake port's rejected planMigrateForward", async () => {
    const port = createFakeMigrateForwardSectionPort({ planError: new Error("boom from fake") });
    const { result } = renderHook(() => useMigrateForwardSection({ port, host: MIGRATE_FORWARD_SECTION_HOST }), { wrapper });

    await act(async () => {
      await result.current.startPlan();
    });

    await waitFor(() => expect(result.current.error).toBe("Failed to plan the forward migration"));
    expect(result.current.step).toBe("idle");
  });
});

describe("re-reads what a migration changes", () => {
  /** A successful (or rejected-but-possibly-committed) `doExecute` is the ceremony's one write that
   *  changes reads OTHER screens/sections own — the drift banner's `schemaState` and the Timeline's
   *  ledger. Everything here drives the three PURE hooks together inside one `renderHook` so they
   *  share one `QueryClient` — exactly the production wiring, where `Database.tsx` mounts all three
   *  under one `FetchQueryProvider`. */
  const BEHIND: AdminSchemaState = {
    status: "behind",
    siteMeta: { version: 1, tag: "t" },
    runtime: { version: 2, tag: "t" },
  };
  const IN_SYNC: AdminSchemaState = {
    status: "in-sync",
    siteMeta: { version: 2, tag: "t" },
    runtime: { version: 2, tag: "t" },
  };

  function renderCeremony(options: { executeError?: Error } = {}) {
    const schemaPort = {
      getDatabaseSchemaState: vi.fn().mockResolvedValueOnce(BEHIND).mockResolvedValue(IN_SYNC),
    };
    const timelinePort = createFakeTimelineSectionPort();
    const migratePort = createFakeMigrateForwardSectionPort({ executeError: options.executeError });

    const view = renderHook(
      () => ({
        schema: useSchemaStateSection({ port: schemaPort, host: SCHEMA_STATE_SECTION_HOST }),
        timeline: useTimelineSection({ port: timelinePort, host: TIMELINE_SECTION_HOST }),
        migrate: useMigrateForwardSection({ port: migratePort, host: MIGRATE_FORWARD_SECTION_HOST }),
      }),
      { wrapper },
    );

    return { ...view, schemaPort, timelinePort };
  }

  async function runFullCeremony(result: ReturnType<typeof renderCeremony>["result"]) {
    await act(async () => {
      await result.current.migrate.startPlan();
    });
    await act(async () => {
      await result.current.migrate.doConfirm();
    });
    await act(async () => {
      await result.current.migrate.doExecute();
    });
  }

  it("a successful execute re-reads the drift banner's schema state", async () => {
    const { result, schemaPort } = renderCeremony();
    await waitFor(() => expect(result.current.schema.warning?.title).toBe("Your database is out of date"));

    await runFullCeremony(result);

    await waitFor(() => expect(result.current.schema.warning).toBeNull());
    expect(schemaPort.getDatabaseSchemaState).toHaveBeenCalledTimes(2);
  });

  it("a successful execute re-reads the Timeline", async () => {
    const { result, timelinePort } = renderCeremony();
    await waitFor(() => expect(result.current.schema.warning?.title).toBe("Your database is out of date"));
    expect(timelinePort.calls.length).toBe(1);

    await runFullCeremony(result);

    await waitFor(() => expect(timelinePort.calls.length).toBe(2));
  });

  it("a rejected execute still re-reads both", async () => {
    const { result, schemaPort, timelinePort } = renderCeremony({ executeError: new Error("connection reset") });
    await waitFor(() => expect(result.current.schema.warning?.title).toBe("Your database is out of date"));

    await runFullCeremony(result);

    await waitFor(() => expect(result.current.migrate.error).toBe("Failed to execute the forward migration"));
    expect(result.current.migrate.step).toBe("confirmed");
    await waitFor(() => expect(schemaPort.getDatabaseSchemaState).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(timelinePort.calls.length).toBe(2));
  });

  it("plan and confirm do not re-read", async () => {
    const { result, schemaPort, timelinePort } = renderCeremony();
    await waitFor(() => expect(result.current.schema.warning?.title).toBe("Your database is out of date"));

    await act(async () => {
      await result.current.migrate.startPlan();
    });
    await act(async () => {
      await result.current.migrate.doConfirm();
    });

    await waitFor(() => expect(result.current.migrate.step).toBe("confirmed"));
    expect(schemaPort.getDatabaseSchemaState).toHaveBeenCalledTimes(1);
    expect(timelinePort.calls.length).toBe(1);
  });
});

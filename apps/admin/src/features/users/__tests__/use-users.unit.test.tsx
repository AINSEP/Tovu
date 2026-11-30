import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AdminIdentityUser } from "@jini-ai/core/contracts/site/user-management-react";
import { UserManagementKitProvider } from "@jini-ai/user-management/react/kit";
import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { userManagementKit } from "@/integrations/jini-kits";
import { createFakeUsersPort } from "@jini-ai/user-management/react/testing";
import { defaultUsersPort } from "../users-host-binding";
import { useUsers, useWiredUsers } from "../hooks/use-wired-users.hooks";
import { ADMIN_BASE } from "@jini-ai/admin/shell/lib/router";

/**
 * @file First dedicated hook-level test file for `useUsers` (0% before this pass — the highest-
 * state screen in the app, 25 `useState` calls, was previously exercised only indirectly through
 * `Users.unit.test.tsx`/`Users.crud.unit.test.tsx`'s full-component renders). Written as a
 * CHARACTERIZATION suite against CURRENT behavior — documents what the code DOES — so it proves
 * equivalence across the `useAsyncAction` adoption this pass also makes for `onCreate` and
 * `confirmResetPassword`, the same discipline `MediaPickerDialog.unit.test.tsx` used.
 *
 * Follows `use-roles.unit.test.ts`'s exact harness: mock global `fetch`, not the `api` module —
 * asserting the actual request shape (and the EXACT string `describeApiError` produces) is part of
 * the point, since that translation moved verbatim off `Users.tsx` in the original extraction.
 *
 * Scope note: `grantSaving`/`grantError` (shared by `onAssignRole`/`onAttachPolicy`/`onSaveEmail`)
 * and `toggleSavingId`/`toggleError` (shared by `onToggleStatus`/`confirmDisable`, keyed by
 * principalId rather than a plain boolean) are covered here as-is — they are NOT migrated onto
 * `useAsyncAction` in this pass; see that hook's own file header and the refactor report for why.
 *
 * `wrapper` (2026-08-12, `@jini-ai/ui/fetch-query` migration): the combined users+roles+policies read and
 * every write now go through `useFetchQuery`/`useFetchMutation`, which throw without a
 * `FetchQueryProvider` ancestor.
 *
 * `useWiredUsers` (2026-08-14, `useX(dependencies)` / `useWiredX()` conversion): every call below
 * that used to render bare `useUsers()` now renders `useWiredUsers()` instead — same real `fetch`
 * harness, same assertions, only the entry point renamed now that `useUsers` takes an injected
 * `UsersDependencies` argument. Matches `use-posts.unit.test.ts`/`Jini redirects/react/__tests__/use-redirects.hooks.unit.test.tsx`'s
 * identical split: this file's bulk stays a `fetch`-stubbed `useWiredUsers` suite, and a new
 * "injected port" group at the bottom composes `useUsers` directly against `createFakeUsersPort`
 * with no `fetch` stub at all.
 */

function wrapper({ children }: { children: React.ReactNode }) {
  return <FetchQueryProvider><UserManagementKitProvider kit={userManagementKit}>{children}</UserManagementKitProvider></FetchQueryProvider>;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const USER_A = {
  principalId: "u1",
  workspaceId: "w1",
  username: "alice",
  email: "alice@example.com",
  status: "active" as const,
  createdAt: "2026-08-01T00:00:00.000Z",
  roleIds: [] as string[],
  policyIds: [] as string[],
};
const USER_B = {
  principalId: "u2",
  workspaceId: "w1",
  username: "bob",
  email: "bob@example.com",
  status: "active" as const,
  createdAt: "2026-08-01T00:00:00.000Z",
  roleIds: [] as string[],
  policyIds: [] as string[],
};
const ROLE = { id: "r1", workspaceId: "w1", name: "Editor", isBuiltin: false, version: 1 };
const POLICY = { id: "p1", workspaceId: "w1", name: "Content", description: "d", isBuiltin: false, version: 1, isFrozen: false };

let fetchMock: ReturnType<typeof vi.fn<(...args: any[]) => any>>;

beforeEach(() => {
  fetchMock = vi.fn();
  // `useUsers` now also calls `useAdminLocale()` (real `fetch`, not this hook's own concern),
  // which would otherwise consume one of this file's strictly-ordered `mockResolvedValueOnce`
  // slots and shift every later assertion by one call. Routed to a fixed default-locale response
  // outside `fetchMock`'s own call queue — same interceptor pattern `Members.unit.test.tsx` uses.
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    // The auth read is independent of the users/roles/policies request queue.
    if (String(url) === "/api/admin/v1/auth/me") {
      return Promise.resolve(jsonResponse({ user: { id: "admin-owner" }, canManageUserTrash: false }));
    }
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

async function renderLoaded() {
  fetchMock
    .mockResolvedValueOnce(jsonResponse({ users: [USER_A] }))
    .mockResolvedValueOnce(jsonResponse({ roles: [ROLE] }))
    .mockResolvedValueOnce(jsonResponse({ policies: [POLICY] }));
  const view = renderHook(() => useWiredUsers(), { wrapper });
  await waitFor(() => expect(view.result.current.users).not.toBeNull());
  return view;
}

describe("initial load", () => {
  it("loads users, roles, and policies together and exposes all three once settled", async () => {
    const { result } = await renderLoaded();
    expect(result.current.users).toEqual([USER_A]);
    expect(result.current.roles).toEqual([ROLE]);
    expect(result.current.policies).toEqual([POLICY]);
    expect(result.current.error).toBeNull();
  });

  it("sets a translated error and leaves all three null when any list call fails", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: "nope", code: "FORBIDDEN" }, 403))
      .mockResolvedValueOnce(jsonResponse({ roles: [ROLE] }))
      .mockResolvedValueOnce(jsonResponse({ policies: [POLICY] }));
    const { result } = renderHook(() => useWiredUsers(), { wrapper });
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.error).toBe("You do not have permission to do that.");
    expect(result.current.users).toBeNull();
  });

  // A `member.manage`/`user.manage` holder without `role.manage` may read the roster, but `/roles`
  // and `/policies` answer 403. Before, that rejection discarded the roster and the screen showed
  // only a permission error.
  it("keeps the roster and turns grant controls off when roles and policies are forbidden", async () => {
    const forbidden = () => jsonResponse({ error: "not authorized for 'role.manage'", code: "FORBIDDEN" }, 403);
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).endsWith("/roles") || String(url).endsWith("/policies")) return forbidden();
      return jsonResponse({ users: [USER_A] });
    });
    const { result } = renderHook(() => useWiredUsers(), { wrapper });
    await waitFor(() => expect(result.current.users).not.toBeNull());
    expect(result.current.users).toEqual([USER_A]);
    expect(result.current.roles).toEqual([]);
    expect(result.current.policies).toEqual([]);
    expect(result.current.canGrant).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("still fails the load when roles break for a reason other than permission", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).endsWith("/roles")) return jsonResponse({ error: "boom" }, 500);
      if (String(url).endsWith("/policies")) return jsonResponse({ policies: [POLICY] });
      return jsonResponse({ users: [USER_A] });
    });
    const { result } = renderHook(() => useWiredUsers(), { wrapper });
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.users).toBeNull();
    expect(result.current.canGrant).toBe(false);
  });

  it("reports canGrant once roles and policies load", async () => {
    const { result } = await renderLoaded();
    expect(result.current.canGrant).toBe(true);
  });
});

describe("onCreate", () => {
  it("creates, clears the form fields, closes the form, and reloads on success", async () => {
    const { result } = await renderLoaded();
    act(() => {
      result.current.setUsername("bob");
      result.current.setEmail("bob@example.com");
      result.current.setPassword("hunter22");
      result.current.setFormOpen(true);
    });

    fetchMock
      .mockResolvedValueOnce(jsonResponse({ user: { ...USER_A, principalId: "u2", username: "bob" } }))
      .mockResolvedValueOnce(jsonResponse({ users: [USER_A, { ...USER_A, principalId: "u2", username: "bob" }] }))
      .mockResolvedValueOnce(jsonResponse({ roles: [ROLE] }))
      .mockResolvedValueOnce(jsonResponse({ policies: [POLICY] }));

    await act(async () => {
      await result.current.onCreate({ preventDefault: () => {} } as unknown as React.FormEvent);
    });

    const writes = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(writes).toHaveLength(1);
    expect(writes[0][0]).toBe("/api/admin/v1/workspaces/workspace-local/users");
    expect(JSON.parse(String(writes[0][1].body))).toEqual({ username: "bob", password: "hunter22", email: "bob@example.com" });
    expect(result.current.username).toBe("");
    expect(result.current.email).toBe("");
    expect(result.current.password).toBe("");
    expect(result.current.formOpen).toBe(false);
    expect(result.current.saving).toBe(false);
    expect(result.current.formError).toBeNull();
    // `waitFor`, not a bare synchronous read (2026-08-12, `@jini-ai/ui/fetch-query` migration): the
    // reload triggered by `invalidates: [KEYS.list]` is a separate, un-awaited background
    // refetch, so the mutation's own promise resolving does not guarantee it has landed yet.
    await waitFor(() => expect(result.current.users).toHaveLength(2));
  });

  it("sets formError, stops saving, but keeps the typed fields, on failure", async () => {
    const { result } = await renderLoaded();
    act(() => {
      result.current.setUsername("dup");
      result.current.setPassword("hunter22");
    });

    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "dup", code: "RESOURCE_CONFLICT" }, 409));

    await act(async () => {
      await result.current.onCreate({ preventDefault: () => {} } as unknown as React.FormEvent);
    });

    expect(result.current.formError).toBe("That username is already in use.");
    expect(result.current.saving).toBe(false);
    expect(result.current.username).toBe("dup");
  });
});

describe("toggleExpanded", () => {
  it("opens the panel for a collapsed row, seeding editEmail and clearing pending grant fields", async () => {
    const { result } = await renderLoaded();
    act(() => {
      result.current.setPendingRoleId("stale-role");
      result.current.setPendingPolicyId("stale-policy");
    });

    act(() => result.current.toggleExpanded(USER_A));

    expect(result.current.expandedId).toBe(USER_A.principalId);
    expect(result.current.editEmail).toBe(USER_A.email);
    expect(result.current.pendingRoleId).toBe("");
    expect(result.current.pendingPolicyId).toBe("");
    expect(result.current.grantError).toBeNull();
  });

  it("closes the panel (back to null) when toggled a second time for the same row", async () => {
    const { result } = await renderLoaded();
    act(() => result.current.toggleExpanded(USER_A));
    act(() => result.current.toggleExpanded(USER_A));
    expect(result.current.expandedId).toBeNull();
  });
});

describe("onAssignRole / onAttachPolicy — shared grantSaving/grantError", () => {
  it("onAssignRole is a no-op with no fetch call when pendingRoleId is empty", async () => {
    const { result } = await renderLoaded();
    const callsBefore = fetchMock.mock.calls.length;
    await act(async () => {
      await result.current.onAssignRole({ principalId: USER_A.principalId });
    });
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
  });

  it("onAssignRole clears pendingRoleId and reloads on success", async () => {
    const { result } = await renderLoaded();
    act(() => result.current.setPendingRoleId(ROLE.id));

    fetchMock
      .mockResolvedValueOnce(jsonResponse({ assignment: {} }))
      .mockResolvedValueOnce(jsonResponse({ users: [{ ...USER_A, roleIds: [ROLE.id] }] }))
      .mockResolvedValueOnce(jsonResponse({ roles: [ROLE] }))
      .mockResolvedValueOnce(jsonResponse({ policies: [POLICY] }));

    await act(async () => {
      await result.current.onAssignRole({ principalId: USER_A.principalId });
    });

    const writes = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(writes).toHaveLength(1);
    expect(writes[0][0]).toBe("/api/admin/v1/workspaces/workspace-local/users/u1/roles");
    expect(JSON.parse(String(writes[0][1].body))).toEqual({ roleId: ROLE.id });
    expect(result.current.pendingRoleId).toBe("");
    expect(result.current.grantSaving).toBe(false);
    expect(result.current.grantError).toBeNull();
    // `waitFor`: the reload triggered by `invalidates: [KEYS.list]` is a separate, un-awaited
    // background refetch — see this file's identical note above.
    await waitFor(() => expect(result.current.users?.[0].roleIds).toEqual([ROLE.id]));
  });

  it("onAssignRole sets grantError on failure and keeps pendingRoleId", async () => {
    const { result } = await renderLoaded();
    act(() => result.current.setPendingRoleId(ROLE.id));
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "nope", code: "GRANT_EXCEEDS_ISSUER" }, 403));

    await act(async () => {
      await result.current.onAssignRole({ principalId: USER_A.principalId });
    });

    expect(result.current.grantError).toBe("You cannot grant a permission you do not hold.");
    expect(result.current.pendingRoleId).toBe(ROLE.id);
    expect(result.current.grantSaving).toBe(false);
  });

  it("onAttachPolicy shares the SAME grantError slot as onAssignRole — a fresh call clears a stale one", async () => {
    const { result } = await renderLoaded();
    act(() => result.current.setPendingRoleId(ROLE.id));
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "nope", code: "FORBIDDEN" }, 403));
    await act(async () => {
      await result.current.onAssignRole({ principalId: USER_A.principalId });
    });
    expect(result.current.grantError).not.toBeNull();

    act(() => result.current.setPendingPolicyId(POLICY.id));
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ attachment: {} }))
      .mockResolvedValueOnce(jsonResponse({ users: [{ ...USER_A, policyIds: [POLICY.id] }] }))
      .mockResolvedValueOnce(jsonResponse({ roles: [ROLE] }))
      .mockResolvedValueOnce(jsonResponse({ policies: [POLICY] }));

    await act(async () => {
      await result.current.onAttachPolicy({ principalId: USER_A.principalId });
    });

    // The stale error from the earlier onAssignRole failure is gone — same shared slot, cleared by
    // the next action's own attempt, not scoped per-action.
    expect(result.current.grantError).toBeNull();
  });
});

describe("onSaveEmail", () => {
  it("saves the edited email and reloads on success, tracked by its OWN emailSaving flag", async () => {
    const { result } = await renderLoaded();
    act(() => result.current.setEditEmail("alice+new@example.com"));

    let storedUser = { ...USER_A };
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        expect(url).toBe("/api/admin/v1/workspaces/workspace-local/users/u1");
        const patch = JSON.parse(String(init.body));
        expect(patch).toEqual({ email: "alice+new@example.com" });
        storedUser = { ...storedUser, ...patch };
        return jsonResponse({ user: storedUser });
      }
      if (url.endsWith("/users")) return jsonResponse({ users: [storedUser] });
      if (url.endsWith("/roles")) return jsonResponse({ roles: [ROLE] });
      if (url.endsWith("/policies")) return jsonResponse({ policies: [POLICY] });
      throw new Error(`Unexpected request: ${url}`);
    });

    await act(async () => {
      await result.current.onSaveEmail({ principalId: USER_A.principalId });
    });

    const writes = fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH");
    expect(writes).toHaveLength(1);
    expect(writes[0][0]).toBe("/api/admin/v1/workspaces/workspace-local/users/u1");
    expect(JSON.parse(String(writes[0][1].body))).toEqual({ email: "alice+new@example.com" });
    expect(result.current.emailSaving).toBe(false);
    expect(result.current.grantError).toBeNull();
    // `waitFor`: the reload triggered by `invalidates: [KEYS.list]` is a separate, un-awaited
    // background refetch — see this file's identical note above.
    await waitFor(() => expect(result.current.users?.[0].email).toBe("alice+new@example.com"));
  });

  it("on failure, writes into the same shared grantError slot the grant actions use", async () => {
    const { result } = await renderLoaded();
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "bad", code: "VALIDATION_ERROR" }, 400));

    await act(async () => {
      await result.current.onSaveEmail({ principalId: USER_A.principalId });
    });

    // `VALIDATION_ERROR`'s override is `e.message || "Please correct the highlighted fields."` — a
    // non-empty server message (like "bad" here) wins verbatim over the generic fallback.
    expect(result.current.grantError).toBe("bad");
    expect(result.current.emailSaving).toBe(false);
  });
});

describe("onToggleStatus — toggleSavingId is the busy row's id, not a plain boolean", () => {
  it("disables an active user and reloads, clearing toggleSavingId back to null", async () => {
    const { result } = await renderLoaded();
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ user: { ...USER_A, status: "disabled" } }))
      .mockResolvedValueOnce(jsonResponse({ users: [{ ...USER_A, status: "disabled" }] }))
      .mockResolvedValueOnce(jsonResponse({ roles: [ROLE] }))
      .mockResolvedValueOnce(jsonResponse({ policies: [POLICY] }));

    await act(async () => {
      await result.current.onToggleStatus(USER_A);
    });

    expect(result.current.toggleSavingId).toBeNull();
    expect(result.current.toggleError).toBeNull();
    // `waitFor`: the reload triggered by `invalidates: [KEYS.list]` is a separate, un-awaited
    // background refetch — see this file's identical note above.
    await waitFor(() => expect(result.current.users?.[0].status).toBe("disabled"));
  });

  it("enables a disabled user (calls the enable route, not disable)", async () => {
    const { result } = await renderLoaded();
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ user: { ...USER_A, status: "active" } }))
      .mockResolvedValueOnce(jsonResponse({ users: [USER_A] }))
      .mockResolvedValueOnce(jsonResponse({ roles: [ROLE] }))
      .mockResolvedValueOnce(jsonResponse({ policies: [POLICY] }));

    await act(async () => {
      await result.current.onToggleStatus({ ...USER_A, status: "disabled" });
    });

    const enableCall = fetchMock.mock.calls.find(([url]) => String(url).includes("/enable"));
    expect(enableCall).toBeTruthy();
    expect(enableCall![0]).toBe("/api/admin/v1/workspaces/workspace-local/users/u1/enable");
    expect(enableCall![1]?.method).toBe("POST");
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/enable"))).toHaveLength(1);
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/disable"))).toBe(false);
  });

  it("on failure, sets toggleError and clears toggleSavingId", async () => {
    const { result } = await renderLoaded();
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "nope", code: "OWNER_REQUIRED" }, 409));

    await act(async () => {
      await result.current.onToggleStatus(USER_A);
    });

    expect(result.current.toggleError).toBe("The workspace must keep at least one active owner.");
    expect(result.current.toggleSavingId).toBeNull();
  });
});

describe("requestDisable / confirmDisable — ConfirmDialog gate", () => {
  it("requestDisable opens the dialog without calling the API", async () => {
    const { result } = await renderLoaded();
    const callsBefore = fetchMock.mock.calls.length;
    act(() => result.current.requestDisable(USER_A));
    expect(result.current.confirmingDisable).toEqual(USER_A);
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
  });

  it("confirmDisable is a no-op with nothing pending", async () => {
    const { result } = await renderLoaded();
    const callsBefore = fetchMock.mock.calls.length;
    await act(async () => {
      await result.current.confirmDisable();
    });
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
  });

  it("confirmDisable calls onToggleStatus for the pending user and closes the dialog EITHER WAY, even on failure", async () => {
    const { result } = await renderLoaded();
    act(() => result.current.requestDisable(USER_A));
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "nope", code: "FORBIDDEN" }, 403));

    await act(async () => {
      await result.current.confirmDisable();
    });

    expect(result.current.confirmingDisable).toBeNull();
    expect(result.current.toggleError).toBe("You do not have permission to do that.");
  });
});

describe("openResetPassword / confirmResetPassword", () => {
  it("openResetPassword clears passwordError and seeds an empty password field", async () => {
    const { result } = await renderLoaded();
    act(() => result.current.setPasswordError("stale"));
    act(() => result.current.openResetPassword(USER_A));

    expect(result.current.resetPasswordFor).toEqual(USER_A);
    expect(result.current.newPassword).toBe("");
    expect(result.current.passwordError).toBeNull();
  });

  it("openResetPassword refuses to open while a toggle or another reset is already in flight", async () => {
    const { result } = await renderLoaded();
    // Simulate a reset already in flight by opening once, then trying to open a second time before
    // any save call — the real guard reads `toggleSavingId || passwordSaving` at call time, so this
    // exercises it through `confirmResetPassword`'s own saving window instead of poking state.
    const d: { resolve?: () => void } = {};
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => (d.resolve = () => resolve(jsonResponse({})))));
    act(() => result.current.openResetPassword(USER_A));
    act(() => result.current.setNewPassword("newpass1"));
    let confirmPromise!: Promise<void>;
    act(() => {
      confirmPromise = result.current.confirmResetPassword();
    });
    expect(result.current.passwordSaving).toBe(true);

    act(() => result.current.openResetPassword({ ...USER_A, principalId: "u9" }));
    // Still targeting the original user — the second open was refused.
    expect(result.current.resetPasswordFor).toEqual(USER_A);

    // `useFetchMutation` flips `passwordSaving` to `true` synchronously
    // on `mutate()`, same as the pre-migration `setSaving(true)` did — but defers actually INVOKING
    // `run` (and therefore this `fetch`), so `d.resolve` is not assigned yet at this exact point.
    // How many microtasks that takes is the adapter's business (TanStack's mutation awaits several
    // hooks first), so wait for the call to land rather than counting ticks — resolving too early
    // leaves this `act` pending forever — see `use-new-content-type-dialog.unit.test.tsx`'s
    // identical note in `collections`.
    await waitFor(() => expect(d.resolve).toBeTypeOf("function"));
    await act(async () => {
      d.resolve!();
      await confirmPromise;
    });
  });

  it("refuses to change a reset target or its draft while a status toggle is pending", async () => {
    const port = createFakeUsersPort({}, { users: [USER_A, USER_B], roles: [ROLE], policies: [POLICY] });
    let release!: (value: { user: AdminIdentityUser }) => void;
    const enable = vi.spyOn(port, "enableUser").mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const { result } = renderHook(() => useUsers({ port }), { wrapper });
    await waitFor(() => expect(result.current.users).not.toBeNull());
    act(() => result.current.openResetPassword(USER_A));
    act(() => result.current.setNewPassword("keep-this-draft"));
    let toggling!: Promise<void>;
    act(() => { toggling = result.current.onToggleStatus({ ...USER_B, status: "disabled" }); });
    await waitFor(() => expect(enable).toHaveBeenCalledTimes(1));
    expect(result.current.toggleSavingId).toBe(USER_B.principalId);
    act(() => result.current.openResetPassword(USER_B));
    expect(result.current.resetPasswordFor).toEqual(USER_A);
    expect(result.current.newPassword).toBe("keep-this-draft");
    await act(async () => { release({ user: USER_B }); await toggling; });
  });

  it("confirmResetPassword is a no-op with no user pending or an empty password", async () => {
    const { result } = await renderLoaded();
    const callsBefore = fetchMock.mock.calls.length;
    await act(async () => {
      await result.current.confirmResetPassword();
    });
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
    act(() => result.current.setNewPassword("nonempty-without-user"));
    await act(async () => { await result.current.confirmResetPassword(); });
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
    act(() => result.current.openResetPassword(USER_A));
    expect(result.current.newPassword).toBe("");
    await act(async () => { await result.current.confirmResetPassword(); });
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
    expect(result.current.resetPasswordFor).toEqual(USER_A);
  });

  it("on success: sets a notice, closes the dialog, and clears the password field", async () => {
    const { result } = await renderLoaded();
    act(() => result.current.openResetPassword(USER_A));
    act(() => result.current.setNewPassword("newpass1"));
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));

    await act(async () => {
      await result.current.confirmResetPassword();
    });

    const resetCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/users/u1/reset-password"));
    expect(resetCall).toBeDefined();
    expect(resetCall![1]?.method).toBe("POST");
    expect(JSON.parse(resetCall![1]?.body as string)).toEqual({ password: "newpass1" });
    expect(result.current.notice).toContain(USER_A.username);
    expect(result.current.resetPasswordFor).toBeNull();
    expect(result.current.newPassword).toBe("");
    expect(result.current.passwordSaving).toBe(false);
  });

  it("on failure: keeps the dialog OPEN (unlike Disable) and keeps the typed password", async () => {
    const { result } = await renderLoaded();
    act(() => result.current.openResetPassword(USER_A));
    act(() => result.current.setNewPassword("newpass1"));
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "weak", code: "VALIDATION_ERROR" }, 400));

    await act(async () => {
      await result.current.confirmResetPassword();
    });

    expect(result.current.resetPasswordFor).toEqual(USER_A);
    expect(result.current.newPassword).toBe("newpass1");
    // Same `e.message || fallback` behavior as onSaveEmail's failure above — "weak" is the server's
    // own message and wins over the generic fallback text.
    expect(result.current.passwordError).toBe("weak");
    expect(result.current.passwordSaving).toBe(false);
  });
});

describe("t/locale (2026-08-11, standing i18n rule)", () => {
  /** `Users.tsx` no longer imports `useAdminLocale`/`users-i18n` itself — `t`/`locale` must reflect
   *  this hook's OWN already-resolved locale (the same one it already used for its own error
   *  strings), not a hardcoded English pass-through. */
  it("t/locale reflect the locale settings fetch's resolved value, not the DEFAULT_LOCALE this hook starts with", async () => {
    const network = fetchMock as unknown as (url: string, init?: RequestInit) => Promise<Response>;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      if (String(url).includes("/settings/effective") && String(url).includes("namespace=core.language")) {
        return Promise.resolve(jsonResponse({ data: [{ key: "locale", value: "es" }] }));
      }
      return network(url, init);
    });
    fetchMock.mockResolvedValueOnce(jsonResponse({ users: [USER_A] }));
    fetchMock.mockResolvedValueOnce(jsonResponse({ roles: [ROLE] }));
    fetchMock.mockResolvedValueOnce(jsonResponse({ policies: [POLICY] }));

    const { result } = renderHook(() => useWiredUsers(), { wrapper });

    await waitFor(() => expect(result.current.locale).toBe("es"));
    expect(result.current.t("Users")).toBe("Usuarios");
  });
});

describe("injected port (useX(dependencies) / useWiredX() conversion coverage)", () => {
  /** `useUsers` still calls `useAdminLocale()` internally regardless of which port is injected —
   *  see this file's header note and `use-users.hooks.ts`'s own header on why that stays out of
   *  `UsersPort` (it is wired in a separate pass). This file's `beforeEach` already routes that one
   *  locale request to a fixed response, so every assertion below on `fetchMock` still only counts
   *  the calls `UsersPort` itself would have made. */

  it("loads users, roles, and policies through the injected port, without touching fetch", async () => {
    const port = createFakeUsersPort({}, { users: [USER_A], roles: [ROLE], policies: [POLICY] });
    const { result } = renderHook(() => useUsers({ port }), { wrapper });
    await waitFor(() => expect(result.current.users).not.toBeNull());

    expect(result.current.users).toEqual([USER_A]);
    expect(result.current.roles).toEqual([ROLE]);
    expect(result.current.policies).toEqual([POLICY]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("onCreate writes through the injected port and the list reflects the new user", async () => {
    const port = createFakeUsersPort({}, { users: [USER_A], roles: [ROLE], policies: [POLICY] });
    const { result } = renderHook(() => useUsers({ port }), { wrapper });
    await waitFor(() => expect(result.current.users).not.toBeNull());

    act(() => {
      result.current.setUsername("carol");
      result.current.setPassword("hunter22");
    });
    await act(async () => {
      await result.current.onCreate({ preventDefault: () => {} } as unknown as React.FormEvent);
    });

    expect(port.users).toHaveLength(2);
    await waitFor(() => expect(result.current.users).toHaveLength(2));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("onToggleStatus disables an active user through the injected port", async () => {
    const port = createFakeUsersPort({}, { meId: "another-admin", users: [USER_A], roles: [ROLE], policies: [POLICY] });
    const { result } = renderHook(() => useUsers({ port }), { wrapper });
    await waitFor(() => expect(result.current.users).not.toBeNull());

    await act(async () => {
      await result.current.onToggleStatus(USER_A);
    });

    expect(port.users[0]!.status).toBe("disabled");
    await waitFor(() => expect(result.current.users![0].status).toBe("disabled"));
  });

  it("passes the selected principal and draft values to injected mutation ports", async () => {
    const port = createFakeUsersPort({}, { users: [USER_A, USER_B], roles: [ROLE], policies: [POLICY] });
    const assign = vi.spyOn(port, "assignRole");
    const attach = vi.spyOn(port, "attachPolicy");
    const update = vi.spyOn(port, "updateUser");
    const reset = vi.spyOn(port, "resetUserPassword");
    const { result } = renderHook(() => useUsers({ port }), { wrapper });
    await waitFor(() => expect(result.current.users).not.toBeNull());

    act(() => result.current.setPendingRoleId(ROLE.id));
    await act(async () => result.current.onAssignRole({ principalId: USER_B.principalId }));
    expect(assign).toHaveBeenCalledWith({ principalId: USER_B.principalId, roleId: ROLE.id });

    act(() => result.current.setPendingPolicyId(POLICY.id));
    await act(async () => result.current.onAttachPolicy({ principalId: USER_B.principalId }));
    expect(attach).toHaveBeenCalledWith({ principalId: USER_B.principalId, policyId: POLICY.id });

    act(() => result.current.setEditEmail("bob+edited@example.com"));
    await act(async () => result.current.onSaveEmail({ principalId: USER_B.principalId }));
    expect(update).toHaveBeenCalledWith({ principalId: USER_B.principalId }, { email: "bob+edited@example.com" });

    act(() => result.current.openResetPassword(USER_B));
    act(() => result.current.setNewPassword("newpass1"));
    await act(async () => result.current.confirmResetPassword());
    expect(reset).toHaveBeenCalledWith({ principalId: USER_B.principalId, password: "newpass1" });
  });

  it("onAssignRole sets grantError from the injected port's configured failure", async () => {
    const port = createFakeUsersPort({}, {
      users: [USER_A],
      roles: [ROLE],
      policies: [POLICY],
      assignRoleError: new Error("boom"),
    });
    const { result } = renderHook(() => useUsers({ port }), { wrapper });
    await waitFor(() => expect(result.current.users).not.toBeNull());

    act(() => result.current.setPendingRoleId(ROLE.id));
    await act(async () => {
      await result.current.onAssignRole({ principalId: USER_A.principalId });
    });

    expect(result.current.grantError).toBe("boom");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // Delete-user plan v2 (2026-09-24), Slice 4.
  describe("requestDelete / confirmDelete — ConfirmDialog gate", () => {
    it("canManageUserTrash resolves from the injected port's me()", async () => {
      const port = createFakeUsersPort({}, { users: [USER_A], roles: [ROLE], policies: [POLICY], canManageUserTrash: true });
      const { result } = renderHook(() => useUsers({ port }), { wrapper });
      await waitFor(() => expect(result.current.canManageUserTrash).toBe(true));
    });

    it("confirmDelete calls the fake deleteUser once and closes the dialog", async () => {
      const port = createFakeUsersPort({}, { meId: "another-admin", users: [USER_A], roles: [ROLE], policies: [POLICY] });
      const spy = vi.spyOn(port, "deleteUser");
      const { result } = renderHook(() => useUsers({ port }), { wrapper });
      await waitFor(() => expect(result.current.users).not.toBeNull());

      act(() => result.current.requestDelete(USER_A));
      expect(result.current.confirmingDelete).toEqual(USER_A);

      await act(async () => {
        await result.current.confirmDelete();
      });

      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith({ principalId: USER_A.principalId });
      expect(result.current.confirmingDelete).toBeNull();
      await waitFor(() => expect(result.current.users).toEqual([]));
    });

    it("on failure, sets toggleError and still closes the dialog", async () => {
      const port = createFakeUsersPort({}, { meId: "another-admin",
        users: [USER_A],
        roles: [ROLE],
        policies: [POLICY],
        deleteUserError: new Error("cannot delete"),
      });
      const { result } = renderHook(() => useUsers({ port }), { wrapper });
      await waitFor(() => expect(result.current.users).not.toBeNull());

      act(() => result.current.requestDelete(USER_A));
      await act(async () => {
        await result.current.confirmDelete();
      });

      expect(result.current.confirmingDelete).toBeNull();
      expect(result.current.toggleError).toBe("cannot delete");
    });

    it("confirmDelete is a no-op with nothing pending", async () => {
      const port = createFakeUsersPort({}, { users: [USER_A], roles: [ROLE], policies: [POLICY] });
      const spy = vi.spyOn(port, "deleteUser");
      const { result } = renderHook(() => useUsers({ port }), { wrapper });
      await waitFor(() => expect(result.current.users).not.toBeNull());

      await act(async () => {
        await result.current.confirmDelete();
      });
      expect(spy).not.toHaveBeenCalled();
    });
  });

  // `onAssignRole`/`onAttachPolicy` (via the shared `runGrantMutation` helper) cleared
  // `pendingRoleId` unconditionally on success — nothing gates opening a DIFFERENT user's Manage
  // panel while a grant for the previously expanded one is still in flight. See
  // `runGrantMutation`'s own doc comment.
  it("onAssignRole: a stale success settling after the operator switched panels and picked a NEW role must not clear it", async () => {
    let resolveA!: (v: { assignment: unknown }) => void;
    const port = createFakeUsersPort({}, { users: [USER_A, USER_B], roles: [ROLE], policies: [POLICY] });
    port.assignRole = vi.fn(() => new Promise<{ assignment: unknown }>((resolve) => { resolveA = resolve; }));

    const { result } = renderHook(() => useUsers({ port }), { wrapper });
    await waitFor(() => expect(result.current.users).not.toBeNull());

    act(() => result.current.toggleExpanded(USER_A));
    act(() => result.current.setPendingRoleId(ROLE.id));
    act(() => {
      void result.current.onAssignRole({ principalId: USER_A.principalId });
    });
    await waitFor(() => expect(port.assignRole).toHaveBeenCalledTimes(1));

    // Before A's assign settles, the operator switches to B's panel and picks a NEW role there.
    act(() => result.current.toggleExpanded(USER_B));
    act(() => result.current.setPendingRoleId("some-other-role"));
    expect(result.current.pendingRoleId).toBe("some-other-role");

    await act(async () => {
      resolveA({ assignment: {} });
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(result.current.pendingRoleId).toBe("some-other-role");
  });

  // `confirmDisable` closed `confirmingDisable` unconditionally after `onToggleStatus` settled —
  // `setConfirmingDisable` is exposed directly on the controller, so nothing at the hook level
  // stops opening a DIFFERENT user's Disable confirmation while this one's toggle is in flight.
  // See `confirmDisable`'s own doc comment.
  it("confirmDisable: a stale settlement after the operator opened a DIFFERENT user's confirm dialog must not silently close it", async () => {
    let resolveA!: (v: { user: AdminIdentityUser }) => void;
    const port = createFakeUsersPort({}, { meId: "another-admin", users: [USER_A, USER_B], roles: [ROLE], policies: [POLICY] });
    port.disableUser = vi.fn(() => new Promise<{ user: AdminIdentityUser }>((resolve) => { resolveA = resolve; }));

    const { result } = renderHook(() => useUsers({ port }), { wrapper });
    await waitFor(() => expect(result.current.users).not.toBeNull());

    act(() => result.current.requestDisable(USER_A));
    act(() => {
      void result.current.confirmDisable();
    });
    await waitFor(() => expect(port.disableUser).toHaveBeenCalledTimes(1));

    // Before A's disable settles, the operator opens a confirm dialog for a DIFFERENT user.
    act(() => result.current.requestDisable(USER_B));
    expect(result.current.confirmingDisable).toEqual(USER_B);

    await act(async () => {
      resolveA({ user: { ...USER_A, status: "disabled" as const } });
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(result.current.confirmingDisable).toEqual(USER_B);
  });

  // C8 (plan-access.md §8, N3, terra review triage 2026-09-20): `runGrantMutation`'s success path is
  // guarded by `toggleGenerationRef`, but its `catch` (`setGrantError`) and `finally`
  // (`setGrantSaving(false)`) are not — same bug shape as the stale-success test above, one step
  // earlier in the same function. A stale FAILURE for A must not paint onto B's now-open panel.
  it("onAssignRole: a stale failure settling after the operator switched panels must not show on the new panel", async () => {
    let rejectA!: (e: unknown) => void;
    const port = createFakeUsersPort({}, { users: [USER_A, USER_B], roles: [ROLE], policies: [POLICY] });
    port.assignRole = vi.fn(() => new Promise<{ assignment: unknown }>((_resolve, reject) => { rejectA = reject; }));

    const { result } = renderHook(() => useUsers({ port }), { wrapper });
    await waitFor(() => expect(result.current.users).not.toBeNull());

    act(() => result.current.toggleExpanded(USER_A));
    act(() => result.current.setPendingRoleId(ROLE.id));
    let p!: Promise<void>;
    act(() => {
      p = result.current.onAssignRole({ principalId: USER_A.principalId });
    });
    await waitFor(() => expect(port.assignRole).toHaveBeenCalledTimes(1));

    // Before A's assign settles, the operator switches to B's panel.
    act(() => result.current.toggleExpanded(USER_B));

    rejectA(new Error("boom-A"));
    await act(async () => {
      await p;
    });

    // Fails today: A's unguarded catch/finally set grantError to "boom-A" on B's open panel.
    expect(result.current.grantError).toBeNull();
  });

  // a3-review-6 (2026-09-21): the C8 test above only pins the `catch` guard. Removing the `finally`
  // guard or `toggleExpanded`'s own `setGrantSaving(false)` left every test in this file green, so
  // each of those two arms gets its own test here.
  it("onAssignRole: a stale grant's finally must not clear the saving flag of a newer grant still in flight on another panel", async () => {
    let rejectA!: (e: unknown) => void;
    let resolveB!: (v: { assignment: unknown }) => void;
    const port = createFakeUsersPort({}, { users: [USER_A, USER_B], roles: [ROLE], policies: [POLICY] });
    port.assignRole = vi
      .fn()
      .mockImplementationOnce(() => new Promise<{ assignment: unknown }>((_resolve, reject) => { rejectA = reject; }))
      .mockImplementationOnce(() => new Promise<{ assignment: unknown }>((resolve) => { resolveB = resolve; }));

    const { result } = renderHook(() => useUsers({ port }), { wrapper });
    await waitFor(() => expect(result.current.users).not.toBeNull());

    act(() => result.current.toggleExpanded(USER_A));
    act(() => result.current.setPendingRoleId(ROLE.id));
    let pA!: Promise<void>;
    act(() => {
      pA = result.current.onAssignRole({ principalId: USER_A.principalId });
    });
    await waitFor(() => expect(port.assignRole).toHaveBeenCalledTimes(1));

    // Switch to B and start B's own grant while A's is still in flight.
    act(() => result.current.toggleExpanded(USER_B));
    act(() => result.current.setPendingRoleId(ROLE.id));
    let pB!: Promise<void>;
    act(() => {
      pB = result.current.onAssignRole({ principalId: USER_B.principalId });
    });
    await waitFor(() => expect(port.assignRole).toHaveBeenCalledTimes(2));
    expect(result.current.grantSaving).toBe(true);

    // A settles late. Its `finally` belongs to a superseded generation and must leave B's flag alone.
    rejectA(new Error("boom-A"));
    await act(async () => {
      await pA;
    });
    expect(result.current.grantSaving).toBe(true);

    await act(async () => {
      resolveB({ assignment: {} });
      await pB;
    });
    expect(result.current.grantSaving).toBe(false);
  });

  it("toggleExpanded: switching panels mid-grant clears the saving flag, and the stale grant's settle leaves it cleared", async () => {
    let resolveA!: (v: { assignment: unknown }) => void;
    const port = createFakeUsersPort({}, { users: [USER_A, USER_B], roles: [ROLE], policies: [POLICY] });
    port.assignRole = vi.fn(() => new Promise<{ assignment: unknown }>((resolve) => { resolveA = resolve; }));

    const { result } = renderHook(() => useUsers({ port }), { wrapper });
    await waitFor(() => expect(result.current.users).not.toBeNull());

    act(() => result.current.toggleExpanded(USER_A));
    act(() => result.current.setPendingRoleId(ROLE.id));
    let pA!: Promise<void>;
    act(() => {
      pA = result.current.onAssignRole({ principalId: USER_A.principalId });
    });
    await waitFor(() => expect(port.assignRole).toHaveBeenCalledTimes(1));
    expect(result.current.grantSaving).toBe(true);

    // B's panel must not open already "saving": A's own `finally` is now generation-guarded and will
    // never clear this, so `toggleExpanded` is the only thing that can.
    act(() => result.current.toggleExpanded(USER_B));
    expect(result.current.grantSaving).toBe(false);

    await act(async () => {
      resolveA({ assignment: {} });
      await pA;
    });
    expect(result.current.grantSaving).toBe(false);
  });
});

describe("openOwnPasswordReset deep link (password-banner plan, 2026-09-24 Slice 3)", () => {
  it("auto-opens the reset dialog on the caller's OWN row (from me()), not another row", async () => {
    const port = createFakeUsersPort({}, { users: [USER_A, USER_B], roles: [ROLE], policies: [POLICY], meId: USER_B.principalId });
    const { result } = renderHook(() => useUsers({ port, openOwnPasswordReset: true }), { wrapper });
    await waitFor(() => expect(result.current.users).not.toBeNull());

    await waitFor(() => expect(result.current.resetPasswordFor).toEqual(USER_B));
  });

  it("does not auto-open the dialog when the flag is false (or omitted)", async () => {
    const port = createFakeUsersPort({}, { users: [USER_A, USER_B], roles: [ROLE], policies: [POLICY], meId: USER_B.principalId });
    const { result } = renderHook(() => useUsers({ port }), { wrapper });
    await waitFor(() => expect(result.current.users).not.toBeNull());

    // Give the (absent) auto-open effect a tick to have fired if it were wrongly unconditional.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current.resetPasswordFor).toBeNull();
  });

  it("navigates to /users once the deep-link-opened dialog closes", async () => {
    const port = createFakeUsersPort({}, { users: [USER_A, USER_B], roles: [ROLE], policies: [POLICY], meId: USER_B.principalId });
    const navigate = vi.fn();
    const { result } = renderHook(() => useUsers({ port, openOwnPasswordReset: true, navigate }), { wrapper });
    await waitFor(() => expect(result.current.resetPasswordFor).toEqual(USER_B));

    act(() => result.current.setResetPasswordFor(null));

    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/users"));
  });

  it("does NOT navigate when a normal (non-deep-link) reset dialog is opened and closed", async () => {
    const port = createFakeUsersPort({}, { users: [USER_A, USER_B], roles: [ROLE], policies: [POLICY] });
    const navigate = vi.fn();
    const { result } = renderHook(() => useUsers({ port, navigate }), { wrapper });
    await waitFor(() => expect(result.current.users).not.toBeNull());

    act(() => result.current.openResetPassword(USER_A));
    act(() => result.current.setResetPasswordFor(null));

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(navigate).not.toHaveBeenCalled();
  });

  it("on a successful self-reset, sets the 'sign in again' notice instead of the per-username notice", async () => {
    const port = createFakeUsersPort({}, { users: [USER_A, USER_B], roles: [ROLE], policies: [POLICY], meId: USER_B.principalId });
    const { result } = renderHook(() => useUsers({ port, openOwnPasswordReset: true }), { wrapper });
    await waitFor(() => expect(result.current.resetPasswordFor).toEqual(USER_B));

    act(() => result.current.setNewPassword("newpass1"));
    await act(async () => {
      await result.current.confirmResetPassword();
    });

    expect(result.current.notice).toBe("Password changed. Sign in again with your new password.");
    expect(result.current.notice).not.toContain(USER_B.username);
  });
});


it("the wired own-password deep link returns to the Users route when its dialog closes", async () => {
  const previousUrl = window.location.href;
  const ownUser = { ...USER_A, principalId: "admin-owner" };
  fetchMock.mockImplementation(async (url: string) => {
    if (url.endsWith("/users")) return jsonResponse({ users: [ownUser, USER_B] });
    if (url.endsWith("/roles")) return jsonResponse({ roles: [ROLE] });
    if (url.endsWith("/policies")) return jsonResponse({ policies: [POLICY] });
    return jsonResponse({ error: "Unexpected users request" }, 404);
  });
  window.history.replaceState(null, "", `${ADMIN_BASE}/users/change-password`);
  const view = renderHook(() => useWiredUsers({ openOwnPasswordReset: true }), { wrapper });
  try {
    await waitFor(() => expect(view.result.current.resetPasswordFor).toEqual(ownUser));
    expect(window.location.pathname).toBe(`${ADMIN_BASE}/users/change-password`);
    act(() => view.result.current.setResetPasswordFor(null));
    await waitFor(() => expect(window.location.pathname).toBe(`${ADMIN_BASE}/users`));
    expect(view.result.current.resetPasswordFor).toBeNull();
    expect(view.result.current.users).toEqual([ownUser, USER_B]);
  } finally {
    view.unmount();
    window.history.replaceState(null, "", previousUrl);
  }
});

describe("users dependency port contracts", () => {
  it("the live me adapter defaults fields omitted by older servers and preserves explicit permissions", async () => {
    const responses = [
      { user: { id: "legacy-admin" } },
      { user: { id: "new-admin" }, canManageUserTrash: true, effectivePermissions: ["users:manage"] },
      { user: { id: "limited-admin" }, canManageUserTrash: false, effectivePermissions: [] },
    ];
    vi.stubGlobal("fetch", async (url: string) => {
      expect(String(url)).toBe("/api/admin/v1/auth/me");
      if (responses.length === 0) throw new Error("Unexpected extra auth read");
      return jsonResponse(responses.shift());
    });
    await expect(defaultUsersPort.me({})).resolves.toEqual({ user: { id: "legacy-admin" }, canManageUserTrash: false, effectivePermissions: [] });
    await expect(defaultUsersPort.me({})).resolves.toEqual({ user: { id: "new-admin" }, canManageUserTrash: true, effectivePermissions: ["users:manage"] });
    await expect(defaultUsersPort.me({})).resolves.toEqual({ user: { id: "limited-admin" }, canManageUserTrash: false, effectivePermissions: [] });
  });

  it("the live password-reset adapter sends the principal and new password", async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      requests.push({ url: String(url), init });
      return new Response(null, { status: 204 });
    });
    await defaultUsersPort.resetUserPassword({ principalId: "u2", password: "new-password" });
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe("/api/admin/v1/workspaces/workspace-local/users/u2/reset-password");
    expect(requests[0].init?.method).toBe("POST");
    expect(JSON.parse(String(requests[0].init?.body))).toEqual({ password: "new-password" });
  });

  it("the live delete adapter sends DELETE for the encoded principal id", async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      requests.push({ url: String(url), init });
      return new Response(null, { status: 204 });
    });
    await defaultUsersPort.deleteUser({ principalId: "u 2" });
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe("/api/admin/v1/workspaces/workspace-local/users/u%202");
    expect(requests[0].init?.method).toBe("DELETE");
  });

  it("an empty fake uses its fallback caller id and creates users with or without email", async () => {
    const port = createFakeUsersPort({});
    await expect(port.me({})).resolves.toEqual({ user: { id: "fake-user-1" }, canManageUserTrash: true });
    await expect(port.listRoles({})).resolves.toEqual({ roles: [] });
    await expect(port.listPolicies({})).resolves.toEqual({ policies: [] });
    await port.createUser({ username: "first", password: "password" });
    await port.createUser({ username: "second", password: "password" }, { email: "second@example.test" });
    expect((await port.listUsers({})).users.map(({ principalId, username, email }) => ({ principalId, username, email }))).toEqual([
      { principalId: "fake-user-1", username: "first", email: undefined },
      { principalId: "fake-user-2", username: "second", email: "second@example.test" },
    ]);
  });

  it("Jini's object-shaped status and delete adapters change the backing user list", async () => {
    const fake = createFakeUsersPort({}, { users: [USER_A, USER_B], canManageUserTrash: false });
    const port = fake;
    await expect(port.me({})).resolves.toEqual({ user: { id: "u1" }, canManageUserTrash: false });
    await port.disableUser({ principalId: "u2" });
    expect((await port.listUsers({})).users).toEqual([USER_A, { ...USER_B, status: "disabled" }]);
    await port.enableUser({ principalId: "u2" });
    expect((await port.listUsers({})).users).toEqual([USER_A, USER_B]);
    await port.deleteUser({ principalId: "u2" });
    expect((await port.listUsers({})).users).toEqual([USER_A]);
  });

  it("the fake rejects a missing user without changing the store", async () => {
    const port = createFakeUsersPort({}, { users: [USER_A] });
    await expect(port.updateUser({ principalId: "missing" })).rejects.toThrow("fake user not found: missing");
    expect((await port.listUsers({})).users).toEqual([USER_A]);
  });

  it.each([
    ["toggleStatusError", "disable"], ["toggleStatusError", "enable"],
    ["resetPasswordError", "reset"], ["attachPolicyError", "attach"],
    ["updateUserError", "update"], ["createUserError", "create"],
  ] as const)("the fake preserves users when %s rejects %s", async (option, operation) => {
    const port = createFakeUsersPort({}, { users: [USER_A], [option]: new Error(`${operation} unavailable`) });
    const attempts = {
      disable: () => port.disableUser({ principalId: "u1" }), enable: () => port.enableUser({ principalId: "u1" }),
      reset: () => port.resetUserPassword({ principalId: "u1", password: "new-password" }),
      attach: () => port.attachPolicy({ principalId: "u1", policyId: "p1" }),
      update: () => port.updateUser({ principalId: "u1" }, { email: "changed@example.test" }),
      create: () => port.createUser({ username: "new", password: "password" }),
    };
    await expect(attempts[operation]()).rejects.toThrow(`${operation} unavailable`);
    expect((await port.listUsers({})).users).toEqual([USER_A]);
  });
});

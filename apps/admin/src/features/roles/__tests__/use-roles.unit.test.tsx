import { StrictMode } from "react";
import { act, renderHook, waitFor } from "@/__tests__/render-with-jini-kits";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AdminPolicyPermission } from "@jini-ai/core/contracts/site/user-management-react";
import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { createFakeRolesPort } from "@jini-ai/user-management/react/testing";
import { defaultRolesPort } from "../hooks/roles-dependencies.hooks";
import { useRoles } from "@jini-ai/admin/roles/hooks/use-roles.hooks";
import { useWiredRoles } from "../hooks/use-wired-roles.hooks";
import { ROLES_API_ERRORS } from "../roles-host-binding";
import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";

/**
 * @file `useRoles` — the "Roles & Permissions" screen's entire state machine, extracted so it is
 * reachable from `renderHook` with no table, no `RowMenu`, no `ConfirmDialog`. Follows the fetch-
 * mocking harness `PostEditor.unit.test.tsx`/`Comments.unit.test.tsx` established for this package
 * (mock global `fetch`, not the `api` module — asserting the actual request shape is part of the
 * point).
 *
 * Error paths assert the EXACT string `describeApiError` produces — that translation moved verbatim
 * off `Roles.tsx` in this extraction, and a drifted string here is the bug class two other files in
 * this same migration already produced once.
 *
 * `wrapper` (2026-08-12, `@jini-ai/ui/fetch-query` migration): the combined roles+policies read and every
 * write now go through `useFetchQuery`/`useFetchMutation`, which throw without a
 * `FetchQueryProvider` ancestor.
 *
 * `useWiredRoles` (2026-08-14, `useX(dependencies)` / `useWiredX()` conversion): every call below
 * that used to render bare `useRoles()` now renders `useWiredRoles()` instead — same real `fetch`
 * harness, same assertions, only the entry point renamed now that `useRoles` takes an injected
 * `RolesDependencies` argument. Matches `use-users.unit.test.tsx`/`use-posts.unit.test.ts`'s
 * identical split: this file's bulk stays a `fetch`-stubbed `useWiredRoles` suite, and a new
 * "injected port" group at the bottom composes `useRoles` directly against `createFakeRolesPort`
 * with no `fetch` stub at all.
 *
 * The Jini in-memory RolesPort fake — "every port gets a fake" (see `assistant-chats-
 * dependencies.hooks.ts`) — mirrors `posts-list-dependencies.hooks.ts`'s `createFakePostsListPort`:
 * mutations write through to the same backing arrays the list methods read, so a test can assert a
 * write's outcome by reading the exposed `roles`/`policies` arrays back, with no `fetch` stub.
 * Seeded permission rows let a test open a policy that already has permissions without writing
 * them one call at a time; the exposed permission store lets removal tests read the outcome back.
 * The fake's role/policy IDs derive from store size, so callers can name each row explicitly.
 */

function wrapper({ children }: { children: React.ReactNode }) {
  return <FetchQueryProvider>{children}</FetchQueryProvider>;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const ROLE = { id: "r1", workspaceId: "w1", name: "Editor", isBuiltin: false, version: 3 };
const POLICY = { id: "p1", workspaceId: "w1", name: "Content", description: "d", isBuiltin: false, isFrozen: false, version: 3 };

describe("roles port contracts", () => {
  it("the default createPolicy port sends its name and description through the API client", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ policy: POLICY }));
    await expect(defaultRolesPort.createPolicy({ name: "Content" }, { description: "d" })).resolves.toEqual({ policy: POLICY });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/admin/v1/workspaces/workspace-local/policies");
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe("POST");
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body)).toEqual({ name: "Content", description: "d" });
  });

  it("the default updatePolicy port preserves the target and partial update", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ policy: { ...POLICY, name: "Renamed" } }));
    await expect(defaultRolesPort.updatePolicy({ policyId: "policy/one" }, { name: "Renamed" })).resolves.toEqual({ policy: { ...POLICY, name: "Renamed" } });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/admin/v1/workspaces/workspace-local/policies/policy%2Fone");
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe("PATCH");
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body)).toEqual({ name: "Renamed" });
  });

  it("the default permission port reads and deletes through the authenticated policy endpoints", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ policyPermissions: [] }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(defaultRolesPort.listPolicyPermissions({ policyId: "policy/one" })).resolves.toEqual({ policyPermissions: [] });
    await expect(defaultRolesPort.removePolicyPermission({ policyId: "policy/one", policyPermissionId: "permission/one" })).resolves.toEqual({});
    expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      ["/api/admin/v1/workspaces/workspace-local/policies/policy%2Fone/permissions", "GET"],
      ["/api/admin/v1/workspaces/workspace-local/policies/policy%2Fone/permissions/permission%2Fone", "DELETE"],
    ]);
  });

  it("an unseeded fake starts empty and keeps created and renamed records in its list results", async () => {
    const port = createFakeRolesPort({});
    expect(await port.listRoles({})).toEqual({ roles: [] });
    expect(await port.listPolicies({})).toEqual({ policies: [] });
    const { role } = await port.createRole({ name: "Writer" });
    const { policy } = await port.createPolicy({ name: "Read" });
    expect(role).toEqual({ id: "fake-role-1", workspaceId: "fake-ws", name: "Writer", isBuiltin: false, version: 1 });
    expect(policy).toEqual({ id: "fake-policy-1", workspaceId: "fake-ws", name: "Read", description: undefined, isBuiltin: false, isFrozen: false, version: 1 });
    await port.updateRole({ roleId: role.id, name: "Editor" });
    await port.updatePolicy({ policyId: policy.id });
    expect(await port.listRoles({})).toEqual({ roles: [{ ...role, name: "Editor" }] });
    expect(await port.listPolicies({})).toEqual({ policies: [policy] });
    await port.deleteRole({ roleId: role.id });
    await port.deletePolicy({ policyId: policy.id });
    expect(port.roles).toEqual([]);
    expect(port.policies).toEqual([]);
  });

  it("fake writes to missing roles and policies reject without changing siblings", async () => {
    const port = createFakeRolesPort({}, { roles: [ROLE], policies: [POLICY] });
    await expect(port.updateRole({ roleId: "absent", name: "Overwrite" })).rejects.toThrow("fake role not found: absent");
    await expect(port.deleteRole({ roleId: "absent" })).rejects.toThrow("fake role not found: absent");
    await expect(port.updatePolicy({ policyId: "absent" }, { name: "Overwrite" })).rejects.toThrow("fake policy not found: absent");
    await expect(port.deletePolicy({ policyId: "absent" })).rejects.toThrow("fake policy not found: absent");
    await expect(port.listPolicyPermissions({ policyId: "absent" })).rejects.toThrow("fake policy not found: absent");
    await expect(port.writePolicyPermission({ policyId: "absent", permission: "content.read" })).rejects.toThrow("fake policy not found: absent");
    expect(port.roles).toEqual([ROLE]);
    expect(port.policies).toEqual([POLICY]);
    expect(port.policyPermissions).toEqual([]);
  });

  // Mirrors the server's membership proof: a row is only removable through the policy it
  // actually belongs to, so a test cannot get a cross-policy delete past the fake either.
  it("permission removal proves policy membership and leaves another policy's row intact", async () => {
    const permission: AdminPolicyPermission = { id: "permission", workspaceId: "w1", policyId: "other", permission: "content.read", resourceType: null, constraintJson: null };
    const port = createFakeRolesPort({}, { policies: [POLICY, { ...POLICY, id: "other" }], initialPolicyPermissions: [permission] });
    await expect(port.removePolicyPermission({ policyId: POLICY.id, policyPermissionId: permission.id })).rejects.toThrow("policy permission 'permission' was not found on policy 'p1'");
    await expect(port.removePolicyPermission({ policyId: "absent", policyPermissionId: permission.id })).rejects.toThrow("fake policy not found: absent");
    expect(await port.listPolicyPermissions({ policyId: POLICY.id })).toEqual({ policyPermissions: [] });
    expect(await port.listPolicyPermissions({ policyId: "other" })).toEqual({ policyPermissions: [permission] });
    expect(port.policyPermissions).toEqual([permission]);
  });

  for (const operation of ["createRole", "updateRole", "deleteRole", "createPolicy", "updatePolicy", "deletePolicy", "listPermissions"] as const) {
    it(`the fake propagates configured ${operation} failures without changing its state`, async () => {
      const failure = new Error(`${operation} denied`);
      const port = createFakeRolesPort({}, { roles: [ROLE], policies: [POLICY], [`${operation}Error`]: failure });
      const actions = {
        createRole: () => port.createRole({ name: "New" }), updateRole: () => port.updateRole({ roleId: ROLE.id, name: "New" }),
        deleteRole: () => port.deleteRole({ roleId: ROLE.id }), createPolicy: () => port.createPolicy({ name: "New" }),
        updatePolicy: () => port.updatePolicy({ policyId: POLICY.id }, { name: "New" }), deletePolicy: () => port.deletePolicy({ policyId: POLICY.id }),
        listPermissions: () => port.listPolicyPermissions({ policyId: POLICY.id }),
      };
      await expect(actions[operation]()).rejects.toBe(failure);
      expect(port.roles).toEqual([ROLE]);
      expect(port.policies).toEqual([POLICY]);
      expect(port.policyPermissions).toEqual([]);
    });
  }
});

let fetchMock: ReturnType<typeof vi.fn<(...args: any[]) => any>>;

beforeEach(() => {
  fetchMock = vi.fn();
  // `useRoles` now also calls `useAdminLocale()` (real `fetch`, not this hook's own concern),
  // which would otherwise consume one of this file's strictly-ordered `mockResolvedValueOnce`
  // slots and shift every later assertion by one call. Routed to a fixed default-locale response
  // outside `fetchMock`'s own call queue — same interceptor pattern `Members.unit.test.tsx` uses.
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

async function renderLoaded() {
  fetchMock
    .mockResolvedValueOnce(jsonResponse({ roles: [ROLE] }))
    .mockResolvedValueOnce(jsonResponse({ policies: [POLICY] }));
  const view = renderHook(() => useWiredRoles(), { wrapper });
  await waitFor(() => expect(view.result.current.roles).not.toBeNull());
  return view;
}

describe("initial load", () => {
  it("loads roles and policies in parallel and exposes both once settled", async () => {
    const { result } = await renderLoaded();
    expect(result.current.roles).toEqual([ROLE]);
    expect(result.current.policies).toEqual([POLICY]);
    expect(result.current.error).toBeNull();
  });

  it("sets a translated error and leaves roles/policies null when either list call fails", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: "nope", code: "FORBIDDEN" }, 403))
      .mockResolvedValueOnce(jsonResponse({ policies: [POLICY] }));
    const { result } = renderHook(() => useWiredRoles(), { wrapper });
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.error).toBe("You do not have permission to do that.");
    expect(result.current.roles).toBeNull();
    expect(result.current.policies).toBeNull();
  });
});

describe("onCreateRole", () => {
  it("creates, clears the name field, and reloads on success", async () => {
    const { result } = await renderLoaded();
    act(() => result.current.setRoleName("New Role"));

    fetchMock
      .mockResolvedValueOnce(jsonResponse({ role: { ...ROLE, id: "r2", name: "New Role" } }))
      .mockResolvedValueOnce(jsonResponse({ roles: [ROLE, { ...ROLE, id: "r2", name: "New Role" }] }))
      .mockResolvedValueOnce(jsonResponse({ policies: [POLICY] }));

    await act(async () => {
      await result.current.onCreateRole({ preventDefault: () => {} } as unknown as React.FormEvent);
    });

    const postCall = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(String(postCall?.[0])).toMatch(/\/roles$/);
    expect(JSON.parse(postCall![1].body)).toEqual({ name: "New Role" });
    expect(result.current.roleName).toBe("");
    expect(result.current.roleSaving).toBe(false);
    expect(result.current.roleError).toBeNull();
    // `waitFor`, not a bare synchronous read (2026-08-12, `@jini-ai/ui/fetch-query` migration): the reload
    // triggered by `invalidates: [KEYS.list]` is a separate, un-awaited background refetch, so
    // `onCreateRole()`'s own promise resolving does not guarantee it has landed yet.
    await waitFor(() => expect(result.current.roles).toHaveLength(2));
  });

  it("sets roleError and stops saving, but keeps the typed name, on failure", async () => {
    const { result } = await renderLoaded();
    act(() => result.current.setRoleName("Dup Role"));

    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "dup", code: "RESOURCE_CONFLICT" }, 409));

    await act(async () => {
      await result.current.onCreateRole({ preventDefault: () => {} } as unknown as React.FormEvent);
    });

    // `waitFor`: `roleError` is now derived from `createRoleMutation`'s own `.error`, which can land
    // one render after `onCreateRole()` itself resolves — see `use-merge-term-section.unit.test.tsx`'s
    // identical note in `taxonomy`.
    await waitFor(() => expect(result.current.roleError).toBe("It is still in use — remove that assignment/attachment first."));
    expect(result.current.roleSaving).toBe(false);
    expect(result.current.roleName).toBe("Dup Role");
  });
});

describe("onDeleteRole", () => {
  it("is a no-op with no pending delete — no fetch call", async () => {
    const { result } = await renderLoaded();
    const callsBefore = fetchMock.mock.calls.length;
    await act(async () => {
      await result.current.onDeleteRole();
    });
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
  });

  it("deletes the pending role, reloads, and clears pendingRoleDelete even on failure", async () => {
    const { result } = await renderLoaded();
    act(() => result.current.setPendingRoleDelete(ROLE));

    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "still referenced", code: "RESOURCE_CONFLICT" }, 409));

    await act(async () => {
      await result.current.onDeleteRole();
    });

    expect(result.current.pendingRoleDelete).toBeNull();
    expect(result.current.rowSavingId).toBeNull();
    expect(result.current.rowError).toBe("It is still in use — remove that assignment/attachment first.");
  });

  it("on success: deletes, reloads, and clears both pendingRoleDelete and rowSavingId", async () => {
    const { result } = await renderLoaded();
    act(() => result.current.setPendingRoleDelete(ROLE));

    fetchMock
      .mockResolvedValueOnce(jsonResponse({ deletedRoleId: ROLE.id })) // DELETE
      .mockResolvedValueOnce(jsonResponse({ roles: [] })) // reload: roles
      .mockResolvedValueOnce(jsonResponse({ policies: [POLICY] })); // reload: policies

    await act(async () => {
      await result.current.onDeleteRole();
    });

    expect(result.current.pendingRoleDelete).toBeNull();
    expect(result.current.rowSavingId).toBeNull();
    expect(result.current.rowError).toBeNull();
    // `waitFor`: the reload triggered by `invalidates: [KEYS.list]` is a separate, un-awaited
    // background refetch — see this file's identical note above.
    await waitFor(() => expect(result.current.roles).toEqual([]));
    const deleteCall = fetchMock.mock.calls[2];
    expect(String(deleteCall[0])).toContain(`/roles/${ROLE.id}`);
    expect(deleteCall[1]?.method).toBe("DELETE");
  });
});

// `onDeletePolicy` had no test at all before this pass — characterisation tests first, per this
// scope's coverage rule, since `runRowDelete` (the extraction below) now carries its behavior too.
describe("onDeletePolicy", () => {
  it("is a no-op with no pending delete — no fetch call", async () => {
    const { result } = await renderLoaded();
    const callsBefore = fetchMock.mock.calls.length;
    await act(async () => {
      await result.current.onDeletePolicy();
    });
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
  });

  it("on success: deletes, reloads, and clears both pendingPolicyDelete and rowSavingId", async () => {
    const { result } = await renderLoaded();
    act(() => result.current.setPendingPolicyDelete(POLICY));

    fetchMock
      .mockResolvedValueOnce(jsonResponse({ deletedPolicyId: POLICY.id })) // DELETE
      .mockResolvedValueOnce(jsonResponse({ roles: [ROLE] })) // reload: roles
      .mockResolvedValueOnce(jsonResponse({ policies: [] })); // reload: policies

    await act(async () => {
      await result.current.onDeletePolicy();
    });

    expect(result.current.pendingPolicyDelete).toBeNull();
    expect(result.current.rowSavingId).toBeNull();
    expect(result.current.rowError).toBeNull();
    // `waitFor`: the reload triggered by `invalidates: [KEYS.list]` is a separate, un-awaited
    // background refetch — see this file's identical note above.
    await waitFor(() => expect(result.current.policies).toEqual([]));
    const deleteCall = fetchMock.mock.calls[2];
    expect(String(deleteCall[0])).toContain(`/policies/${POLICY.id}`);
    expect(deleteCall[1]?.method).toBe("DELETE");
  });

  it("deletes, reloads, and clears pendingPolicyDelete even on failure", async () => {
    const { result } = await renderLoaded();
    act(() => result.current.setPendingPolicyDelete(POLICY));

    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "still referenced", code: "RESOURCE_CONFLICT" }, 409));

    await act(async () => {
      await result.current.onDeletePolicy();
    });

    expect(result.current.pendingPolicyDelete).toBeNull();
    expect(result.current.rowSavingId).toBeNull();
    expect(result.current.rowError).toBe("It is still in use — remove that assignment/attachment first.");
  });
});

describe("identity editor compare-and-set basis", () => {
  // The basis is the version the editor was SEEDED from, not whatever the list holds at save time:
  // a refresh mid-edit must not quietly advance it past a change the operator never saw.
  it("identity saves the loaded basis and preserves the draft on conflict", async () => {
    const { result } = await renderLoaded();
    act(() => result.current.startEditRole({ ...ROLE, version: 7 }));
    act(() => result.current.setEditingRoleName("Draft name"));
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "stale", code: "VERSION_CONFLICT", expectedVersion: 7, currentVersion: 8 }, 409));

    await act(async () => {
      await result.current.onSaveRole({ roleId: ROLE.id });
    });

    const rolePatches = fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH");
    expect(rolePatches).toHaveLength(1);
    expect(JSON.parse(rolePatches[0]![1].body)).toEqual({ name: "Draft name", expectedVersion: 7 });
    expect(result.current.editingRoleId).toBe(ROLE.id);
    expect(result.current.editingRoleName).toBe("Draft name");
    expect(result.current.rowError).toMatch(/Someone else changed this while you were editing/);

    act(() => result.current.startEditPolicy({ ...POLICY, version: 4 }));
    act(() => result.current.setEditingPolicyDescription("Draft description"));
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "stale", code: "VERSION_CONFLICT", expectedVersion: 4, currentVersion: 5 }, 409));

    await act(async () => {
      await result.current.onSavePolicy({ policyId: POLICY.id });
    });

    const patches = fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH");
    // Exactly one more PATCH: a conflict is reported, never resubmitted on the operator's behalf.
    expect(patches).toHaveLength(2);
    expect(JSON.parse(patches[1]![1].body)).toEqual({ name: POLICY.name, description: "Draft description", expectedVersion: 4 });
    expect(result.current.editingPolicyId).toBe(POLICY.id);
    expect(result.current.editingPolicyDescription).toBe("Draft description");
    expect(result.current.rowError).toMatch(/reload to see their version/);
  });
});

describe("onSaveRole", () => {
  it("sends only one PATCH when the same row is submitted again before a render", async () => {
    const { result } = await renderLoaded();
    act(() => result.current.startEditRole(ROLE));
    let finish!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    let first!: Promise<void>;
    let duplicate!: Promise<void>;
    act(() => {
      first = result.current.onSaveRole({ roleId: ROLE.id });
      duplicate = result.current.onSaveRole({ roleId: ROLE.id });
    });
    await waitFor(() => expect(finish).toBeDefined());
    await act(async () => {
      finish(jsonResponse({ error: "bad name", code: "VALIDATION_ERROR" }, 400));
      await Promise.all([first, duplicate]);
    });
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH")).toHaveLength(1);
    expect(result.current.editingRoleId).toBe(ROLE.id);
  });

  it("on failure, leaves editingRoleId set so the row stays in edit mode", async () => {
    const { result } = await renderLoaded();
    act(() => result.current.startEditRole(ROLE));
    expect(result.current.editingRoleId).toBe(ROLE.id);

    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "bad name", code: "VALIDATION_ERROR" }, 400));

    await act(async () => {
      await result.current.onSaveRole({ roleId: ROLE.id });
    });

    expect(result.current.editingRoleId).toBe(ROLE.id);
    expect(result.current.rowError).toBe("bad name");
  });

  it("on success, clears editingRoleId and reloads", async () => {
    const { result } = await renderLoaded();
    act(() => result.current.startEditRole(ROLE));
    act(() => result.current.setEditingRoleName("Renamed"));

    fetchMock
      .mockResolvedValueOnce(jsonResponse({ role: { ...ROLE, name: "Renamed" } }))
      .mockResolvedValueOnce(jsonResponse({ roles: [{ ...ROLE, name: "Renamed" }] }))
      .mockResolvedValueOnce(jsonResponse({ policies: [POLICY] }));

    await act(async () => {
      await result.current.onSaveRole({ roleId: ROLE.id });
    });

    expect(result.current.editingRoleId).toBeNull();
    const patchCall = fetchMock.mock.calls.find(([, init]) => init?.method === "PATCH");
    expect(String(patchCall?.[0])).toMatch(/\/roles\/r1$/);
    expect(JSON.parse(patchCall![1].body)).toEqual({ name: "Renamed", expectedVersion: ROLE.version });
    // `waitFor`: the reload triggered by `invalidates: [KEYS.list]` is a separate, un-awaited
    // background refetch — see this file's identical note above.
    await waitFor(() => expect(result.current.roles?.[0].name).toBe("Renamed"));
  });
});

describe("togglePermissionForm", () => {
  it("opens a closed form for the given policy id and clears its inputs", async () => {
    const { result } = await renderLoaded();
    act(() => {
      result.current.setPermissionInput("stale.permission");
      result.current.setResourceTypeInput("stale-type");
    });

    act(() => result.current.togglePermissionForm({ policyId: POLICY.id }));

    expect(result.current.permissionPolicyId).toBe(POLICY.id);
    expect(result.current.permissionInput).toBe("");
    expect(result.current.resourceTypeInput).toBe("");
  });

  it("closes the form (back to null) when toggled a second time for the same policy", async () => {
    const { result } = await renderLoaded();
    act(() => result.current.togglePermissionForm({ policyId: POLICY.id }));
    act(() => result.current.togglePermissionForm({ policyId: POLICY.id }));
    expect(result.current.permissionPolicyId).toBeNull();
  });

  it("switches to a different policy's form rather than closing, when a different id is toggled", async () => {
    const { result } = await renderLoaded();
    act(() => result.current.togglePermissionForm({ policyId: POLICY.id }));
    act(() => result.current.togglePermissionForm({ policyId: "other-policy" }));
    expect(result.current.permissionPolicyId).toBe("other-policy");
  });
});

describe("onWritePermission", () => {
  it("is a no-op with an empty permission input — no fetch call", async () => {
    const { result } = await renderLoaded();
    const callsBefore = fetchMock.mock.calls.length;
    await act(async () => {
      await result.current.onWritePermission({ policyId: POLICY.id });
    });
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
  });

  it("writes the permission and clears both inputs on success", async () => {
    const { result } = await renderLoaded();
    // The Add-permission form is only reachable through the open panel (C2/N1 fix, 2026-09-20):
    // `onWritePermission`'s trailing refresh now only runs while `permissionPolicyIdRef` still
    // names this policy, which — outside a test calling the hook method directly — is exactly the
    // real UI's own constraint (the form only renders inside POLICY's own open panel).
    fetchMock.mockResolvedValueOnce(jsonResponse({ policyPermissions: [] }));
    await act(async () => result.current.togglePermissionForm({ policyId: POLICY.id }));
    await waitFor(() => expect(result.current.permissionRows).toEqual([]));

    act(() => {
      result.current.setPermissionInput("content.write");
      result.current.setResourceTypeInput("post");
    });

    // Two responses: the write itself, then the permission-list reload it triggers (OQ-10) so the
    // row it just created is present with the `id` its Remove button needs.
    fetchMock.mockResolvedValueOnce(jsonResponse({ policyPermission: {} }));
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        policyPermissions: [
          { id: "pp-new", workspaceId: "w1", policyId: POLICY.id, permission: "content.write", resourceType: "post" },
        ],
      }),
    );

    await act(async () => {
      await result.current.onWritePermission({ policyId: POLICY.id });
    });

    expect(result.current.permissionInput).toBe("");
    expect(result.current.resourceTypeInput).toBe("");
    expect(result.current.rowError).toBeNull();
    expect(result.current.permissionRows.map((row) => row.permission)).toEqual(["content.write"]);
    expect(result.current.permissionRows[0]).toMatchObject({ policyId: POLICY.id, permission: "content.write", resourceType: "post" });
    const postCall = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(String(postCall?.[0])).toMatch(/\/policies\/p1\/permissions$/);
    expect(JSON.parse(postCall![1].body)).toEqual({ permission: "content.write", resourceType: "post" });
  });

  it("sets rowError with the unrecognized-permission copy and keeps the typed input on PERMISSION_UNKNOWN", async () => {
    const { result } = await renderLoaded();
    act(() => result.current.setPermissionInput("bogus.permission"));

    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "unknown", code: "PERMISSION_UNKNOWN" }, 422));

    await act(async () => {
      await result.current.onWritePermission({ policyId: POLICY.id });
    });

    expect(result.current.rowError).toBe("That permission is not recognized.");
    expect(result.current.permissionInput).toBe("bogus.permission");
  });
});

describe("t/locale (2026-08-11, standing i18n rule)", () => {
  /** `Roles.tsx` no longer imports `useAdminLocale`/`roles-i18n` itself — `t`/`locale` must reflect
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
    fetchMock.mockResolvedValueOnce(jsonResponse({ roles: [ROLE] }));
    fetchMock.mockResolvedValueOnce(jsonResponse({ policies: [POLICY] }));

    const { result } = renderHook(() => useWiredRoles(), { wrapper });

    await waitFor(() => expect(result.current.locale).toBe("es"));
    expect(result.current.t({ key: "Roles & Permissions" })).toBe("Roles y permisos");
  });
});

describe("injected port (useX(dependencies) / useWiredX() conversion coverage)", () => {
  /** `useRoles` still calls `useAdminLocale()` internally regardless of which port is injected —
   *  see this file's header note and `use-roles.hooks.ts`'s own header on why that stays out of
   *  `RolesPort` (it is wired in a separate pass). This file's `beforeEach` already routes that one
   *  locale request to a fixed response, so every assertion below on `fetchMock` still only counts
   *  the calls `RolesPort` itself would have made. */

  it("retains a written permission's resource type when listing the open policy", async () => {
    const port = createFakeRolesPort({}, { policies: [POLICY] });
    const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
    await waitFor(() => expect(result.current.policies).toEqual([POLICY]));
    act(() => result.current.togglePermissionForm({ policyId: POLICY.id }));
    await waitFor(() => expect(result.current.permissionsLoading).toBe(false));
    act(() => {
      result.current.setPermissionInput("content.write");
      result.current.setResourceTypeInput("post");
    });

    await act(async () => result.current.onWritePermission({ policyId: POLICY.id }));

    expect(result.current.permissionRows).toHaveLength(1);
    expect(result.current.permissionRows[0]).toMatchObject({
      policyId: POLICY.id, permission: "content.write", resourceType: "post",
    });
    expect(result.current.rowError).toBeNull();
  });

  it("loads roles and policies through the injected port, without touching fetch", async () => {
    const port = createFakeRolesPort({}, { roles: [ROLE], policies: [POLICY] });
    const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
    await waitFor(() => expect(result.current.roles).not.toBeNull());

    expect(result.current.roles).toEqual([ROLE]);
    expect(result.current.policies).toEqual([POLICY]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("onCreateRole writes through the injected port and the list reflects the new role", async () => {
    const port = createFakeRolesPort({}, { roles: [ROLE], policies: [POLICY] });
    const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
    await waitFor(() => expect(result.current.roles).not.toBeNull());

    act(() => result.current.setRoleName("New Role"));
    await act(async () => {
      await result.current.onCreateRole({ preventDefault: () => {} } as unknown as React.FormEvent);
    });

    expect(port.roles).toHaveLength(2);
    expect(port.roles[1]?.name).toBe("New Role");
    await waitFor(() => expect(result.current.roles).toHaveLength(2));
    expect(result.current.roles?.[1]?.name).toBe("New Role");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("onCreatePolicy stores the name and description, clears both fields, and reloads", async () => {
    const port = createFakeRolesPort({}, { roles: [ROLE], policies: [POLICY] });
    const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
    await waitFor(() => expect(result.current.policies).toEqual([POLICY]));
    act(() => {
      result.current.setPolicyName("New Policy");
      result.current.setPolicyDescription("Limits posts");
    });
    await act(async () => {
      await result.current.onCreatePolicy({ preventDefault: () => {} } as unknown as React.FormEvent);
    });
    expect(port.policies[1]).toMatchObject({ name: "New Policy", description: "Limits posts" });
    await waitFor(() => expect(result.current.policies).toEqual(port.policies));
    expect(result.current.policyName).toBe("");
    expect(result.current.policyDescription).toBe("");
    expect(result.current.policySaving).toBe(false);
    expect(result.current.policyError).toBeNull();
  });

  it("onCreatePolicy keeps both fields and reports a failed create", async () => {
    const port = createFakeRolesPort({}, { policies: [POLICY], createPolicyError: new Error("create denied") });
    const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
    await waitFor(() => expect(result.current.policies).toEqual([POLICY]));
    act(() => {
      result.current.setPolicyName("New Policy");
      result.current.setPolicyDescription("Limits posts");
    });
    await act(async () => {
      await result.current.onCreatePolicy({ preventDefault: () => {} } as unknown as React.FormEvent);
    });
    await waitFor(() => expect(result.current.policyError).toBe("failed to create policy"));
    expect(result.current.policyName).toBe("New Policy");
    expect(result.current.policyDescription).toBe("Limits posts");
    expect(result.current.policySaving).toBe(false);
    expect(port.policies).toEqual([POLICY]);
  });

  it("opens a policy without a description with an empty description draft", async () => {
    const { description: _description, ...fields } = POLICY;
    const policy = { ...fields, id: "p2", name: "No description" };
    const port = createFakeRolesPort({}, { policies: [POLICY, policy] });
    const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
    await waitFor(() => expect(result.current.policies).not.toBeNull());
    act(() => result.current.startEditPolicy(POLICY));
    expect(result.current.editingPolicyDescription).toBe("d");

    act(() => result.current.startEditPolicy(policy));

    expect(result.current.editingPolicyDescription).toBe("");
  });

  it("onSavePolicy persists both edited fields, closes the edit row, and reloads", async () => {
    const port = createFakeRolesPort({}, { roles: [ROLE], policies: [POLICY] });
    const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
    await waitFor(() => expect(result.current.policies).toEqual([POLICY]));
    act(() => result.current.startEditPolicy(POLICY));
    act(() => {
      result.current.setEditingPolicyName("Renamed Policy");
      result.current.setEditingPolicyDescription("Updated description");
    });
    await act(async () => result.current.onSavePolicy({ policyId: POLICY.id }));
    expect(port.policies).toEqual([{ ...POLICY, name: "Renamed Policy", description: "Updated description" }]);
    await waitFor(() => expect(result.current.policies).toEqual(port.policies));
    expect(result.current.editingPolicyId).toBeNull();
    expect(result.current.rowSavingId).toBeNull();
    expect(result.current.rowError).toBeNull();
  });

  it("onSavePolicy keeps the edit row and both drafts on failure", async () => {
    const port = createFakeRolesPort({}, { policies: [POLICY], updatePolicyError: new Error("update denied") });
    const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
    await waitFor(() => expect(result.current.policies).toEqual([POLICY]));
    act(() => result.current.startEditPolicy(POLICY));
    act(() => {
      result.current.setEditingPolicyName("Renamed Policy");
      result.current.setEditingPolicyDescription("Updated description");
    });
    await act(async () => result.current.onSavePolicy({ policyId: POLICY.id }));
    expect(result.current.rowError).toBe("failed to update policy");
    expect(result.current.editingPolicyId).toBe(POLICY.id);
    expect(result.current.editingPolicyName).toBe("Renamed Policy");
    expect(result.current.editingPolicyDescription).toBe("Updated description");
    expect(result.current.rowSavingId).toBeNull();
    expect(port.policies).toEqual([POLICY]);
  });

  it("onDeleteRole removes the pending role through the injected port", async () => {
    const port = createFakeRolesPort({}, { roles: [ROLE], policies: [POLICY] });
    const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
    await waitFor(() => expect(result.current.roles).not.toBeNull());

    act(() => result.current.setPendingRoleDelete(ROLE));
    await act(async () => {
      await result.current.onDeleteRole();
    });

    expect(port.roles).toEqual([]);
    await waitFor(() => expect(result.current.roles).toEqual([]));
  });

  // OQ-10 — a policy's permission set used to be append-only from this screen.
  const PERMISSION_ROW = {
    id: "pp-1",
    workspaceId: "w1",
    policyId: POLICY.id,
    permission: "content.write",
    resourceType: null,
    constraintJson: null,
  };

  it("togglePermissionForm loads the policy's current permissions when it opens", async () => {
    const port = createFakeRolesPort({}, {
      roles: [ROLE],
      policies: [POLICY],
      initialPolicyPermissions: [PERMISSION_ROW],
    });
    const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
    await waitFor(() => expect(result.current.roles).not.toBeNull());

    expect(result.current.permissionRows).toEqual([]);
    await act(async () => result.current.togglePermissionForm({ policyId: POLICY.id }));

    await waitFor(() => expect(result.current.permissionRows).toEqual([PERMISSION_ROW]));
    expect(result.current.permissionsLoading).toBe(false);
  });

  it("togglePermissionForm clears the loaded rows when it closes", async () => {
    const port = createFakeRolesPort({}, {
      roles: [ROLE],
      policies: [POLICY],
      initialPolicyPermissions: [PERMISSION_ROW],
    });
    const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
    await waitFor(() => expect(result.current.roles).not.toBeNull());

    await act(async () => result.current.togglePermissionForm({ policyId: POLICY.id }));
    await waitFor(() => expect(result.current.permissionRows).toEqual([PERMISSION_ROW]));

    await act(async () => result.current.togglePermissionForm({ policyId: POLICY.id }));
    expect(result.current.permissionPolicyId).toBeNull();
    expect(result.current.permissionRows).toEqual([]);
  });

  it("onRemovePermission removes the row through the injected port and refreshes the list", async () => {
    const other = { ...PERMISSION_ROW, id: "pp-2", permission: "content.read" };
    const port = createFakeRolesPort({}, {
      roles: [ROLE],
      policies: [POLICY],
      initialPolicyPermissions: [PERMISSION_ROW, other],
    });
    const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
    await waitFor(() => expect(result.current.roles).not.toBeNull());
    await act(async () => result.current.togglePermissionForm({ policyId: POLICY.id }));
    await waitFor(() => expect(result.current.permissionRows).toHaveLength(2));

    await act(async () => {
      await result.current.onRemovePermission({ policyId: POLICY.id, policyPermissionId: PERMISSION_ROW.id });
    });

    expect(port.policyPermissions).toEqual([other]);
    expect(result.current.permissionRows).toEqual([other]);
    expect(result.current.rowError).toBeNull();
    expect(result.current.removingPermissionId).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("onRemovePermission sets rowError from the injected port's configured failure and keeps the row", async () => {
    const port = createFakeRolesPort({}, {
      roles: [ROLE],
      policies: [POLICY],
      initialPolicyPermissions: [PERMISSION_ROW],
      removePermissionError: new Error("boom"),
    });
    const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
    await waitFor(() => expect(result.current.roles).not.toBeNull());
    await act(async () => result.current.togglePermissionForm({ policyId: POLICY.id }));
    await waitFor(() => expect(result.current.permissionRows).toHaveLength(1));

    await act(async () => {
      await result.current.onRemovePermission({ policyId: POLICY.id, policyPermissionId: PERMISSION_ROW.id });
    });

    expect(result.current.rowError).toBe("failed to remove permission");
    expect(port.policyPermissions).toEqual([PERMISSION_ROW]);
    expect(result.current.removingPermissionId).toBeNull();
  });

  it("onWritePermission sets rowError from the injected port's configured failure", async () => {
    const port = createFakeRolesPort({}, {
      roles: [ROLE],
      policies: [POLICY],
      writePermissionError: new Error("boom"),
    });
    const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
    await waitFor(() => expect(result.current.roles).not.toBeNull());

    act(() => result.current.setPermissionInput("content.write"));
    await act(async () => {
      await result.current.onWritePermission({ policyId: POLICY.id });
    });

    expect(result.current.rowError).toBe("failed to add permission");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  describe("pendingPermissionRemove / onConfirmRemovePermission (C1)", () => {
    it("setPendingPermissionRemove opens the confirmation without touching the port", async () => {
      const port = createFakeRolesPort({}, {
        roles: [ROLE],
        policies: [POLICY],
        initialPolicyPermissions: [PERMISSION_ROW],
      });
      const removeSpy = vi.spyOn(port, "removePolicyPermission");
      const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
      await waitFor(() => expect(result.current.roles).not.toBeNull());

      act(() => result.current.setPendingPermissionRemove({ policyId: POLICY.id, row: PERMISSION_ROW }));

      expect(result.current.pendingPermissionRemove).toEqual({ policyId: POLICY.id, row: PERMISSION_ROW });
      expect(removeSpy).not.toHaveBeenCalled();
      expect(port.policyPermissions).toEqual([PERMISSION_ROW]);
    });

    it("onConfirmRemovePermission removes the pending row, refreshes the list, and closes the confirmation", async () => {
      const other = { ...PERMISSION_ROW, id: "pp-2", permission: "content.read" };
      const port = createFakeRolesPort({}, {
        roles: [ROLE],
        policies: [POLICY],
        initialPolicyPermissions: [PERMISSION_ROW, other],
      });
      const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
      await waitFor(() => expect(result.current.roles).not.toBeNull());
      await act(async () => result.current.togglePermissionForm({ policyId: POLICY.id }));
      await waitFor(() => expect(result.current.permissionRows).toHaveLength(2));

      act(() => result.current.setPendingPermissionRemove({ policyId: POLICY.id, row: PERMISSION_ROW }));
      await act(async () => {
        await result.current.onConfirmRemovePermission();
      });

      expect(port.policyPermissions).toEqual([other]);
      expect(result.current.permissionRows).toEqual([other]);
      expect(result.current.pendingPermissionRemove).toBeNull();
      expect(result.current.removingPermissionId).toBeNull();
    });

    it("is a no-op with nothing pending", async () => {
      const port = createFakeRolesPort({}, { roles: [ROLE], policies: [POLICY], initialPolicyPermissions: [PERMISSION_ROW] });
      const removeSpy = vi.spyOn(port, "removePolicyPermission");
      const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
      await waitFor(() => expect(result.current.roles).not.toBeNull());

      await act(async () => {
        await result.current.onConfirmRemovePermission();
      });

      expect(removeSpy).not.toHaveBeenCalled();
    });

    it("a failed confirmed removal closes the confirmation and surfaces the exact error, keeping the row", async () => {
      const port = createFakeRolesPort({}, {
        roles: [ROLE],
        policies: [POLICY],
        initialPolicyPermissions: [PERMISSION_ROW],
        removePermissionError: new Error("boom"),
      });
      const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
      await waitFor(() => expect(result.current.roles).not.toBeNull());
      await act(async () => result.current.togglePermissionForm({ policyId: POLICY.id }));
      await waitFor(() => expect(result.current.permissionRows).toHaveLength(1));

      act(() => result.current.setPendingPermissionRemove({ policyId: POLICY.id, row: PERMISSION_ROW }));
      await act(async () => {
        await result.current.onConfirmRemovePermission();
      });

      expect(result.current.rowError).toBe("failed to remove permission");
      expect(result.current.pendingPermissionRemove).toBeNull();
      expect(port.policyPermissions).toEqual([PERMISSION_ROW]);
    });

    it("a removal settling while a second removal is in flight must not clear the second row's busy state", async () => {
      const other = { ...PERMISSION_ROW, id: "pp-2", permission: "content.read" };
      const port = createFakeRolesPort({}, {
        roles: [ROLE],
        policies: [POLICY],
        initialPolicyPermissions: [PERMISSION_ROW, other],
      });
      // Both calls are deferred, and resolved in a controlled order below, so the FIRST-issued
      // removal can be made to settle WHILE the second one is still in flight.
      const releasers: Array<() => void> = [];
      const realRemove = port.removePolicyPermission.bind(port);
      port.removePolicyPermission = vi.fn((input: { policyId: string; policyPermissionId: string }) => {
        return new Promise<void>((resolve) => {
          releasers.push(() => resolve(realRemove(input)));
        });
      });

      const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
      await waitFor(() => expect(result.current.roles).not.toBeNull());
      await act(async () => result.current.togglePermissionForm({ policyId: POLICY.id }));
      await waitFor(() => expect(result.current.permissionRows).toHaveLength(2));

      let p1!: Promise<void>;
      act(() => {
        p1 = result.current.onRemovePermission({ policyId: POLICY.id, policyPermissionId: PERMISSION_ROW.id });
      });
      expect(result.current.removingPermissionId).toBe(PERMISSION_ROW.id);
      // `useFetchMutation`'s `mutate` reaches the port call a microtask later than this synchronous
      // `act` — same reason the file's other "settling while a second call is already in flight"
      // tests (e.g. `onSaveRole`) `waitFor` the mock call count before triggering the second call.
      await waitFor(() => expect(port.removePolicyPermission).toHaveBeenCalledTimes(1));

      let p2!: Promise<void>;
      act(() => {
        p2 = result.current.onRemovePermission({ policyId: POLICY.id, policyPermissionId: other.id });
      });
      expect(result.current.removingPermissionId).toBe(other.id);
      await waitFor(() => expect(port.removePolicyPermission).toHaveBeenCalledTimes(2));

      // Release ONLY the first (PERMISSION_ROW) removal — the second (other) stays in flight.
      releasers[0]!();
      await act(async () => {
        await p1;
      });

      // The FIRST removal's settle must not have cleared the SECOND, still-in-flight row's busy id.
      // **Fails today** against the unconditional `setRemovingPermissionId(null)`.
      expect(result.current.removingPermissionId).toBe(other.id);

      releasers[1]!();
      await act(async () => {
        await p2;
      });
      expect(result.current.removingPermissionId).toBeNull();
    });
  });

  // `loadPermissions` (shared by `togglePermissionForm`/`onWritePermission`/`onRemovePermission`) had
  // no guard against a second, DIFFERENT policy's load starting before the first settled — network
  // completion order does not have to match start order. Same bug class `use-sites.hooks.ts`'s
  // `activate`, `use-themes.hooks.ts`'s `activate`/`download`, and `use-theme-explore.hooks.ts`'s
  // rename were fixed for; see `loadPermissions`'s `permissionsGenerationRef` doc comment.
  it("switching panels while the first load is in flight must not let the stale panel's rows win", async () => {
    const otherPolicy = { id: "p2", workspaceId: "w1", name: "Other", description: "", isBuiltin: false, version: 1, isFrozen: false };
    const deferred: Record<string, { resolve: (v: { policyPermissions: AdminPolicyPermission[] }) => void }> = {};
    const port = createFakeRolesPort({}, { roles: [ROLE], policies: [POLICY, otherPolicy] });
    port.listPolicyPermissions = vi.fn(({ policyId }: { policyId: string }) => {
      return new Promise<{ policyPermissions: AdminPolicyPermission[] }>((resolve) => {
        deferred[policyId] = { resolve };
      });
    });

    const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
    await waitFor(() => expect(result.current.roles).not.toBeNull());

    // Open POLICY's panel, then switch to `otherPolicy`'s before POLICY's load resolves.
    act(() => result.current.togglePermissionForm({ policyId: POLICY.id }));
    act(() => result.current.togglePermissionForm({ policyId: otherPolicy.id }));
    await waitFor(() => expect(port.listPolicyPermissions).toHaveBeenCalledTimes(2));
    expect(result.current.permissionPolicyId).toBe(otherPolicy.id);

    // `otherPolicy` (opened LAST) resolves first — the operator is looking at its panel.
    await act(async () => {
      deferred[otherPolicy.id]!.resolve({
        policyPermissions: [{ id: "other-perm", workspaceId: "w1", policyId: otherPolicy.id, permission: "other.read", resourceType: null, constraintJson: null }],
      });
    });
    await waitFor(() => expect(result.current.permissionRows).toHaveLength(1));
    expect(result.current.permissionRows[0]!.policyId).toBe(otherPolicy.id);

    // POLICY's stale, superseded load now arrives.
    await act(async () => {
      deferred[POLICY.id]!.resolve({
        policyPermissions: [{ id: "policy-perm", workspaceId: "w1", policyId: POLICY.id, permission: "policy.read", resourceType: null, constraintJson: null }],
      });
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    // The panel is still showing `otherPolicy` — POLICY's late rows must not have overwritten it.
    expect(result.current.permissionPolicyId).toBe(otherPolicy.id);
    expect(result.current.permissionRows).toHaveLength(1);
    expect(result.current.permissionRows[0]!.policyId).toBe(otherPolicy.id);
  });

  it("keeps the current panel's permissions and error state when a stale load fails", async () => {
    const otherPolicy = { ...POLICY, id: "p2", name: "Other" };
    const rows: AdminPolicyPermission[] = [{
      id: "other-perm", workspaceId: "w1", policyId: otherPolicy.id,
      permission: "other.read", resourceType: null, constraintJson: null,
    }];
    const port = createFakeRolesPort({}, { policies: [POLICY, otherPolicy], initialPolicyPermissions: rows });
    const listPermissions = port.listPolicyPermissions.bind(port);
    let rejectOld!: (reason: Error) => void;
    port.listPolicyPermissions = ({ policyId }) => policyId === POLICY.id
      ? new Promise((_resolve, reject) => { rejectOld = reject; })
      : listPermissions({ policyId });
    const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
    await waitFor(() => expect(result.current.policies).not.toBeNull());
    act(() => result.current.togglePermissionForm({ policyId: POLICY.id }));
    await act(async () => result.current.togglePermissionForm({ policyId: otherPolicy.id }));
    expect(result.current.permissionRows).toEqual(rows);

    await act(async () => { rejectOld(new Error("stale permission load failed")); });

    expect(result.current.permissionPolicyId).toBe(otherPolicy.id);
    expect(result.current.permissionRows).toEqual(rows);
    expect(result.current.rowError).toBeNull();
    expect(result.current.permissionsLoading).toBe(false);
  });

  // `onSaveRole` had no guard against its settle-time `editingRoleId`/`rowSavingId` writes closing a
  // DIFFERENT, still-open row's edit UI — nothing gates a second `onSaveRole` (on a different role)
  // from starting before the first settles, unlike a confirm-dialog-gated action. Same bug class as
  // `loadPermissions` above; see `onSaveRole`'s own doc comment.
  it("onSaveRole: a stale save settling after the operator moved to editing a DIFFERENT role must not close that row's edit UI", async () => {
    const roleB = { id: "rB", workspaceId: "w1", name: "Beta", isBuiltin: false, version: 1 };
    let resolveA!: (v: { role: typeof ROLE }) => void;
    const port = createFakeRolesPort({}, { roles: [ROLE, roleB], policies: [POLICY] });
    port.updateRole = vi.fn(() => new Promise<{ role: typeof ROLE }>((resolve) => { resolveA = resolve; }));

    const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
    await waitFor(() => expect(result.current.roles).not.toBeNull());

    act(() => result.current.startEditRole(ROLE));
    act(() => {
      void result.current.onSaveRole({ roleId: ROLE.id });
    });
    await waitFor(() => expect(port.updateRole).toHaveBeenCalledTimes(1));

    // Before ROLE's save settles, the operator moves on to editing a DIFFERENT, unsaved role.
    act(() => result.current.startEditRole(roleB));
    expect(result.current.editingRoleId).toBe(roleB.id);

    await act(async () => {
      resolveA({ role: ROLE });
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(result.current.editingRoleId).toBe(roleB.id);
  });

  // Same bug, the policy-editing counterpart — see `onSavePolicy`'s own doc comment.
  it("onSavePolicy: a stale save settling after the operator moved to editing a DIFFERENT policy must not close that row's edit UI", async () => {
    const policyB = { id: "pB", workspaceId: "w1", name: "Other", description: "", isBuiltin: false, version: 1, isFrozen: false };
    let resolveA!: (v: { policy: typeof POLICY }) => void;
    const port = createFakeRolesPort({}, { roles: [ROLE], policies: [POLICY, policyB] });
    port.updatePolicy = vi.fn(() => new Promise<{ policy: typeof POLICY }>((resolve) => { resolveA = resolve; }));

    const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
    await waitFor(() => expect(result.current.roles).not.toBeNull());

    act(() => result.current.startEditPolicy(POLICY));
    act(() => {
      void result.current.onSavePolicy({ policyId: POLICY.id });
    });
    await waitFor(() => expect(port.updatePolicy).toHaveBeenCalledTimes(1));

    act(() => result.current.startEditPolicy(policyB));
    expect(result.current.editingPolicyId).toBe(policyB.id);

    await act(async () => {
      resolveA({ policy: POLICY });
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(result.current.editingPolicyId).toBe(policyB.id);
  });

  // `runRowDelete`'s `clearPending` had no guard against a stale delete's settlement silently
  // dismissing a DIFFERENT row's delete confirmation the operator has since opened — nothing gates
  // opening a new confirmation while an earlier delete is still in flight at the hook level. See
  // `runRowDelete`'s own doc comment.
  it("onDeleteRole: a stale delete settling after the operator opened a DIFFERENT row's delete confirmation must not silently close it", async () => {
    const roleB = { id: "rB", workspaceId: "w1", name: "Beta", isBuiltin: false, version: 1 };
    let resolveA!: () => void;
    const port = createFakeRolesPort({}, { roles: [ROLE, roleB], policies: [POLICY] });
    port.deleteRole = vi.fn(() => new Promise<void>((resolve) => { resolveA = resolve; }));

    const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
    await waitFor(() => expect(result.current.roles).not.toBeNull());

    act(() => result.current.setPendingRoleDelete(ROLE));
    act(() => {
      void result.current.onDeleteRole();
    });
    await waitFor(() => expect(port.deleteRole).toHaveBeenCalledTimes(1));

    // Before ROLE's delete settles, the operator opens a delete confirmation for a DIFFERENT role.
    act(() => result.current.setPendingRoleDelete(roleB));
    expect(result.current.pendingRoleDelete).toEqual(roleB);

    await act(async () => {
      resolveA();
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(result.current.pendingRoleDelete).toEqual(roleB);
  });

  // `onWritePermission` cleared `permissionInput`/`resourceTypeInput` on success unconditionally —
  // nothing gates opening a DIFFERENT policy's permission form while a previous write is still in
  // flight. See `onWritePermission`'s own doc comment.
  it("onWritePermission: a stale write settling after the operator switched panels and typed a NEW value must not clear it", async () => {
    let resolveA!: (v: { policyPermission: unknown }) => void;
    const otherPolicy = { id: "p2", workspaceId: "w1", name: "Other", description: "", isBuiltin: false, version: 1, isFrozen: false };
    const port = createFakeRolesPort({}, { roles: [ROLE], policies: [POLICY, otherPolicy] });
    port.writePolicyPermission = vi.fn(() => new Promise<{ policyPermission: unknown }>((resolve) => { resolveA = resolve; }));

    const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
    await waitFor(() => expect(result.current.roles).not.toBeNull());

    await act(async () => result.current.togglePermissionForm({ policyId: POLICY.id }));
    act(() => result.current.setPermissionInput("a.perm"));
    act(() => {
      void result.current.onWritePermission({ policyId: POLICY.id });
    });
    await waitFor(() => expect(port.writePolicyPermission).toHaveBeenCalledTimes(1));

    // Before POLICY's write settles, the operator switches to a DIFFERENT policy's panel and
    // types a NEW, unrelated value there.
    await act(async () => result.current.togglePermissionForm({ policyId: otherPolicy.id }));
    act(() => result.current.setPermissionInput("b.perm"));
    expect(result.current.permissionInput).toBe("b.perm");

    await act(async () => {
      resolveA({ policyPermission: {} });
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(result.current.permissionInput).toBe("b.perm");
  });

  // C2 (N1) — `loadPermissions`'s trailing refresh in `onWritePermission`/`onRemovePermission` had
  // no check that the panel is still on the policy the write was FOR. `permissionsGenerationRef`
  // does not catch this: the trailing call is itself the newest generation, so it always wins even
  // though the operator has moved on to a different policy's panel. See `permissionPolicyIdRef`'s
  // doc comment in `use-roles.hooks.ts`.
  describe("a policy write's trailing refresh must not repaint a DIFFERENT, now-open panel (C2)", () => {
    it("onWritePermission: a write settling after the operator opened a DIFFERENT policy's panel must not paint the old policy's rows into it", async () => {
      const otherPolicy = { id: "p2", workspaceId: "w1", name: "Other", description: "", isBuiltin: false, version: 1, isFrozen: false };
      const rowA = { id: "pp-a", workspaceId: "w1", policyId: POLICY.id, permission: "content.read", resourceType: null, constraintJson: null };
      const rowB = { id: "pp-b", workspaceId: "w1", policyId: otherPolicy.id, permission: "other.read", resourceType: null, constraintJson: null };
      const port = createFakeRolesPort({}, {
        roles: [ROLE],
        policies: [POLICY, otherPolicy],
        initialPolicyPermissions: [rowA, rowB],
      });
      const realWrite = port.writePolicyPermission.bind(port);
      let release!: () => void;
      port.writePolicyPermission = vi.fn(
        (input: { policyId: string; permission: string }, opts?: { resourceType?: string }) => {
          return new Promise<{ policyPermission: unknown }>((resolve) => {
            release = () => resolve(realWrite(input, opts));
          });
        },
      );

      const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
      await waitFor(() => expect(result.current.roles).not.toBeNull());

      await act(async () => result.current.togglePermissionForm({ policyId: POLICY.id }));
      await waitFor(() => expect(result.current.permissionRows).toEqual([rowA]));

      act(() => result.current.setPermissionInput("content.write"));
      let p!: Promise<void>;
      act(() => {
        p = result.current.onWritePermission({ policyId: POLICY.id });
      });
      await waitFor(() => expect(port.writePolicyPermission).toHaveBeenCalledTimes(1));

      // Before POLICY's write settles, the operator switches to a DIFFERENT policy's panel.
      await act(async () => result.current.togglePermissionForm({ policyId: otherPolicy.id }));
      await waitFor(() => expect(result.current.permissionRows).toEqual([rowB]));

      release();
      await act(async () => {
        await p;
      });

      // **Fails today:** POLICY's trailing `loadPermissions(POLICY.id)` mints the newest generation
      // and overwrites `otherPolicy`'s rows with POLICY's.
      expect(result.current.permissionPolicyId).toBe(otherPolicy.id);
      expect(result.current.permissionRows).toEqual([rowB]);
      expect(result.current.permissionRows.every((row) => row.policyId === otherPolicy.id)).toBe(true);
    });

    it("onRemovePermission: a removal settling after the operator opened a DIFFERENT policy's panel must not paint the old policy's rows into it", async () => {
      const otherPolicy = { id: "p2", workspaceId: "w1", name: "Other", description: "", isBuiltin: false, version: 1, isFrozen: false };
      const rowA1 = { id: "pp-a1", workspaceId: "w1", policyId: POLICY.id, permission: "content.read", resourceType: null, constraintJson: null };
      const rowA2 = { id: "pp-a2", workspaceId: "w1", policyId: POLICY.id, permission: "content.write", resourceType: null, constraintJson: null };
      const rowB = { id: "pp-b", workspaceId: "w1", policyId: otherPolicy.id, permission: "other.read", resourceType: null, constraintJson: null };
      const port = createFakeRolesPort({}, {
        roles: [ROLE],
        policies: [POLICY, otherPolicy],
        initialPolicyPermissions: [rowA1, rowA2, rowB],
      });
      const realRemove = port.removePolicyPermission.bind(port);
      let release!: () => void;
      port.removePolicyPermission = vi.fn((input: { policyId: string; policyPermissionId: string }) => {
        return new Promise<void>((resolve) => {
          release = () => resolve(realRemove(input));
        });
      });

      const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper });
      await waitFor(() => expect(result.current.roles).not.toBeNull());

      let p!: Promise<void>;
      act(() => {
        p = result.current.onRemovePermission({ policyId: POLICY.id, policyPermissionId: rowA1.id });
      });
      await waitFor(() => expect(port.removePolicyPermission).toHaveBeenCalledTimes(1));

      // Before the removal settles, the operator opens a DIFFERENT policy's panel.
      await act(async () => result.current.togglePermissionForm({ policyId: otherPolicy.id }));
      await waitFor(() => expect(result.current.permissionRows).toEqual([rowB]));

      release();
      await act(async () => {
        await p;
      });

      // **Fails today:** the removal's trailing `loadPermissions(POLICY.id)` overwrites
      // `otherPolicy`'s rows with POLICY's remaining row.
      expect(result.current.permissionPolicyId).toBe(otherPolicy.id);
      expect(result.current.permissionRows).toEqual([rowB]);
      expect(result.current.permissionRows.every((row) => row.policyId === otherPolicy.id)).toBe(true);
    });

    // Secondary smell fixed by the same change (plan §2.1): the old `togglePermissionForm` called
    // `setPermissionRows([])`/`void loadPermissions(...)` INSIDE the `setPermissionPolicyId`
    // updater. React 18 Strict Mode double-invokes a functional `setState` updater in dev, so every
    // open used to fire two list requests.
    it("togglePermissionForm fires exactly one list request per open, even under Strict Mode", async () => {
      const port = createFakeRolesPort({}, { roles: [ROLE], policies: [POLICY] });
      const listSpy = vi.spyOn(port, "listPolicyPermissions");
      function strictWrapper({ children }: { children: React.ReactNode }) {
        return (
          <StrictMode>
            <FetchQueryProvider>{children}</FetchQueryProvider>
          </StrictMode>
        );
      }
      const { result } = renderHook(() => useRoles({ port, errors: ROLES_API_ERRORS, useAdminLocale }), { wrapper: strictWrapper });
      await waitFor(() => expect(result.current.roles).not.toBeNull());

      await act(async () => result.current.togglePermissionForm({ policyId: POLICY.id }));
      await waitFor(() => expect(result.current.permissionPolicyId).toBe(POLICY.id));

      // **Fails today:** the updater-body side effect fires twice under Strict Mode.
      expect(listSpy).toHaveBeenCalledTimes(1);
    });
  });
});

import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useLogin } from "@jini-ai/admin/screens/auth/hooks/use-login.hooks";
import { useLogin as useJiniLogin } from "@jini-ai/user-management/react";
import { useWiredLogin } from "../hooks/use-wired-login.hooks";
import { LOGIN_API_ERRORS } from "../auth-host-binding";
import { createFakeLoginPort } from "@jini-ai/user-management/react/testing";
import { defaultLoginPort } from "../hooks/login-dependencies.hooks";
import type { LoginPort } from "@jini-ai/admin/screens/auth/hooks/login-port.hooks";
import { ApiError } from "@/lib/admin-http/request";

/**
 * @file `useLogin` — the Login screen's submit lifecycle, extracted verbatim from `Login.tsx`.
 *
 * Converted (this sweep) from a stubbed-`fetch` harness to the injected-`LoginPort` seam — see
 * `login-port.hooks.ts` for why. `request()`'s own extraction of a server error message from a
 * response body, and its "rejection wasn't an `Error`" fallback text, are `lib/api.ts` concerns
 * with their own coverage (`lib/__tests__/api-describe-error.unit.test.ts`,
 * `api-request-unreachable.unit.test.ts`); this file only needs to prove `useLogin` reacts
 * correctly to whatever the port resolves or rejects with, not re-derive how `request()` produces
 * that value.
 *
 * The Jini in-memory {@link LoginPort} fake — "every port gets a fake" (see
 * `media-dependencies.hooks.ts`) — ignores the submitted credentials by design: this hook has no
 * server to check them against, so a fake describing "this login attempt succeeds/fails" is more
 * useful than one that re-implements credential matching.
 * Its fallback user is distinct from any real workspace user id so an assertion cannot pass
 * against a coincidentally matching real fixture.
 */

function fakeSubmitEvent(): React.FormEvent {
  return { preventDefault: vi.fn() } as unknown as React.FormEvent;
}

describe("useLogin — initial state", () => {
  it("defaults username to 'admin' and password to empty, matching the login screen's own dev hint", () => {
    const { result } = renderHook(() => useLogin({ onLogin: vi.fn() }, { errors: LOGIN_API_ERRORS, useJiniLogin, port: createFakeLoginPort({}) }));
    expect(result.current.username).toBe("admin");
    expect(result.current.password).toBe("");
    expect(result.current.error).toBeNull();
    expect(result.current.busy).toBe(false);
  });

  it("setUsername/setPassword update their own field independently", () => {
    const { result } = renderHook(() => useLogin({ onLogin: vi.fn() }, { errors: LOGIN_API_ERRORS, useJiniLogin, port: createFakeLoginPort({}) }));
    act(() => result.current.setUsername("alice"));
    act(() => result.current.setPassword("hunter2"));
    expect(result.current.username).toBe("alice");
    expect(result.current.password).toBe("hunter2");
  });
});

describe("useLogin — submit", () => {
  it("prevents the form's default submission", async () => {
    const { result } = renderHook(() => useLogin({ onLogin: vi.fn() }, { errors: LOGIN_API_ERRORS, useJiniLogin, port: createFakeLoginPort({}) }));
    const event = fakeSubmitEvent();
    await act(async () => result.current.submit(event));
    expect(event.preventDefault).toHaveBeenCalledOnce();
  });

  it("on success, calls onLogin with the returned user and clears busy", async () => {
    const user = { id: "u1", username: "admin" };
    const onLogin = vi.fn();
    const login = vi.fn().mockResolvedValue({ user });
    const { result } = renderHook(() => useLogin({ onLogin }, { errors: LOGIN_API_ERRORS, useJiniLogin, port: { login } }));
    act(() => {
      result.current.setUsername("alice.operator");
      result.current.setPassword("distinct-password-123");
    });

    await act(async () => result.current.submit(fakeSubmitEvent()));

    expect(onLogin).toHaveBeenCalledWith(user);
    expect(login).toHaveBeenCalledExactlyOnceWith({ username: "alice.operator", password: "distinct-password-123" });
    expect(result.current.busy).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("is busy for the duration of an in-flight submit", async () => {
    let resolveLogin!: (value: { user: { id: string; username: string } }) => void;
    const port: LoginPort = { login: () => new Promise((resolve) => (resolveLogin = resolve)) };
    const { result } = renderHook(() => useLogin({ onLogin: vi.fn() }, { errors: LOGIN_API_ERRORS, useJiniLogin, port }));

    let submitPromise!: Promise<void>;
    act(() => {
      submitPromise = result.current.submit(fakeSubmitEvent());
    });
    expect(result.current.busy).toBe(true);

    await act(async () => {
      resolveLogin({ user: { id: "u1", username: "admin" } });
      await submitPromise;
    });
    expect(result.current.busy).toBe(false);
  });

  it("keeps wired credential rejection available for retry without calling onLogin", async () => {
    const port = createFakeLoginPort({}, { loginError: new Error("invalid credentials") });
    const login = vi.spyOn(defaultLoginPort, "login").mockImplementation(port.login);
    const onLogin = vi.fn();
    try {
      const { result } = renderHook(() => useWiredLogin({ onLogin }));

      await act(async () => result.current.submit(fakeSubmitEvent()));

      expect(result.current.error).toBe("invalid credentials");
      expect(result.current.busy).toBe(false);
      expect(onLogin).not.toHaveBeenCalled();
      await act(async () => result.current.submit(fakeSubmitEvent()));
      expect(login).toHaveBeenCalledTimes(2);
      expect(result.current.busy).toBe(false);
      expect(onLogin).not.toHaveBeenCalled();
    } finally {
      login.mockRestore();
    }
  });

  it("explains how to retry when the rejection is not an Error", async () => {
    const port: LoginPort = { login: () => Promise.reject("network exploded") };
    const { result } = renderHook(() => useLogin({ onLogin: vi.fn() }, { errors: LOGIN_API_ERRORS, useJiniLogin, port }));

    await act(async () => result.current.submit(fakeSubmitEvent()));

    expect(result.current.error).toBe("Sign-in could not finish. Try signing in again.");
  });

  it("clears a previous error at the start of a new submit attempt", async () => {
    let resolveLogin!: (value: { user: { id: string; username: string } }) => void;
    const login = vi
      .fn()
      .mockRejectedValueOnce(new Error("first failure"))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveLogin = resolve; }));
    const port: LoginPort = { login };
    const { result } = renderHook(() => useLogin({ onLogin: vi.fn() }, { errors: LOGIN_API_ERRORS, useJiniLogin, port }));

    await act(async () => result.current.submit(fakeSubmitEvent()));
    expect(result.current.error).toBe("first failure");

    let retryPromise!: Promise<void>;
    act(() => { retryPromise = result.current.submit(fakeSubmitEvent()); });
    expect(result.current.busy).toBe(true);
    expect(result.current.error).toBeNull();

    await act(async () => {
      resolveLogin({ user: { id: "u1", username: "admin" } });
      await retryPromise;
    });
    await waitFor(() => expect(result.current.error).toBeNull());
    expect(result.current.busy).toBe(false);
  });
});

it("copies the server incident ID without copying a password or private backend facts", async () => {
  const port: LoginPort = { login: async () => { throw new ApiError({ message: "private identity table; LOGIN_PASSWORD_CANARY", status: 500 }, { code: "INTERNAL_ERROR", body: { errorId: "auth-incident-123" } }); } };
  const { result } = renderHook(() => useLogin({ onLogin: vi.fn() }, { errors: LOGIN_API_ERRORS, useJiniLogin, port }));
  act(() => result.current.setPassword("LOGIN_PASSWORD_CANARY"));
  await act(async () => result.current.submit(fakeSubmitEvent()));
  expect(result.current.failure?.errorId).toBe("auth-incident-123");
  expect(result.current.failure?.copyText).toContain("auth-incident-123");
  expect(result.current.failure?.copyText).not.toMatch(/LOGIN_PASSWORD_CANARY|private identity/);
  expect(result.current.failure?.action).toMatch(/Try signing in again/);
});

it.each([401, 429])("keeps the existing %s refusal message without replacing it with a server incident", async status => {
  const port: LoginPort = { login: async () => { throw new ApiError({ message: "existing safe refusal", status }); } };
  const { result } = renderHook(() => useLogin({ onLogin: vi.fn() }, { errors: LOGIN_API_ERRORS, useJiniLogin, port }));
  await act(async () => result.current.submit(fakeSubmitEvent()));
  expect(result.current.error).toBe("existing safe refusal");
  expect(result.current.failure).toBeNull();
});

it('holds login at pending MFA, clears the password and completes only after the factor', async () => {
  const onLogin = vi.fn();
  const completeMfa = vi.fn().mockResolvedValue({ user: { id: 'owner', username: 'Owner' } });
  const port: LoginPort = { login: async () => ({ mfaRequired: true, pendingToken: 'proof' }), completeMfa };
  const { result } = renderHook(() => useLogin({ onLogin }, { errors: LOGIN_API_ERRORS, useJiniLogin, port }));
  act(() => result.current.setPassword('password-canary'));
  await act(async () => result.current.submit(fakeSubmitEvent()));
  expect(onLogin).not.toHaveBeenCalled();
  expect(result.current.password).toBe('');
  expect(result.current.mfa).toBeDefined();
  act(() => result.current.mfa!.setCode('123456'));
  await act(async () => result.current.submit(fakeSubmitEvent()));
  expect(completeMfa).toHaveBeenCalledExactlyOnceWith({ pendingToken: 'proof', code: '123456' });
  expect(onLogin).toHaveBeenCalledExactlyOnceWith({ id: 'owner', username: 'Owner' });
  expect(result.current.mfa).toBeUndefined();
});

it('cancels a pending MFA proof without completing it or retaining the code', async () => {
  const onLogin = vi.fn(), completeMfa = vi.fn();
  const port: LoginPort = { login: async () => ({ mfaRequired: true, pendingToken: 'proof' }), completeMfa };
  const { result } = renderHook(() => useLogin({ onLogin }, { errors: LOGIN_API_ERRORS, useJiniLogin, port }));
  await act(async () => result.current.submit(fakeSubmitEvent()));
  act(() => { result.current.mfa!.setCode('123456'); });
  act(() => { result.current.mfa!.cancel(); });
  expect(result.current.mfa).toBeUndefined();
  expect(onLogin).not.toHaveBeenCalled();
  expect(completeMfa).not.toHaveBeenCalled();
});

it("sends the MFA proof and code together to the sign-in completion endpoint", async () => {
  const session = { user: { id: "owner-2", username: "Owner" } };
  const fetchMfa = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url) !== "/api/admin/v1/auth/mfa/login" || init?.method !== "POST") {
      return new Response(null, { status: 404 });
    }
    return new Response(JSON.stringify(session), {
      headers: { "content-type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchMfa);
  try {
    await expect(defaultLoginPort.completeMfa!({ pendingToken: "proof-2", code: "092731" })).resolves.toEqual(session);
    expect(fetchMfa).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMfa.mock.calls[0]?.[1]?.body))).toEqual({ pendingToken: "proof-2", code: "092731" });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("posts the typed username and password once to the admin sign-in endpoint", async () => {
  const session = { user: { id: "owner-3", username: "Owner" } };
  const fetchLogin = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url) !== "/api/admin/v1/auth/login" || init?.method !== "POST") {
      return new Response(null, { status: 404 });
    }
    return new Response(JSON.stringify(session), { headers: { "content-type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetchLogin);
  try {
    await expect(defaultLoginPort.login({ username: "owner", password: "pw-a" })).resolves.toEqual(session);
    expect(fetchLogin).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchLogin.mock.calls[0]?.[1]?.body))).toEqual({ username: "owner", password: "pw-a" });
  } finally {
    vi.unstubAllGlobals();
  }
});

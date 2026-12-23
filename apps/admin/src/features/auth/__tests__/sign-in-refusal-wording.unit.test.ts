import { describe, expect, it, vi } from "vitest";

import { authApi } from "../api/auth-api";
import { defaultLoginPort } from "../hooks/login-dependencies.hooks";
import { ApiError } from "@/lib/admin-http/request";

/** @file What the sign-in screen says when the server refuses: a whole sentence, not the route's fragment. */

const CREDENTIALS = { username: "owner", password: "pw-a" };

describe("sign-in refusal wording", () => {
  it.each([
    [401, "invalid username or password", "Invalid username or password."],
    [429, "too many login attempts", "Too many login attempts."],
    [429, "Too many authenticator attempts. Wait a minute and try again.", "Too many authenticator attempts. Wait a minute and try again."],
  ])("shows a %i refusal as a sentence", async (status, fromServer, shown) => {
    const login = vi.spyOn(authApi, "login").mockRejectedValue(new ApiError({ message: fromServer, status }));
    try {
      await expect(defaultLoginPort.login(CREDENTIALS)).rejects.toMatchObject({ message: shown, status });
    } finally {
      login.mockRestore();
    }
  });

  it("words a second-step refusal the same way", async () => {
    const completeMfa = vi.spyOn(authApi, "completeMfa").mockRejectedValue(new ApiError({ message: "unauthenticated", status: 401 }));
    try {
      await expect(defaultLoginPort.completeMfa!({ pendingToken: "proof", code: "000000" })).rejects.toMatchObject({ message: "Unauthenticated.", status: 401 });
    } finally {
      completeMfa.mockRestore();
    }
  });
});

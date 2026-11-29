import { expect, it, vi } from "vitest";
import { bindAccessTokens } from "@jini-ai/admin/security/host/hooks/use-access-tokens.hooks";
import { ApiError } from "@/lib/admin-http/request";
import { useWiredAccessTokens } from "../use-access-tokens.hooks";

vi.mock("@jini-ai/admin/security/host/hooks/use-access-tokens.hooks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@jini-ai/admin/security/host/hooks/use-access-tokens.hooks")>();
  return { ...actual, bindAccessTokens: vi.fn(actual.bindAccessTokens) };
});

/** @file The host's `isApiError` guard handed to the access-token hooks: the admin client's own `ApiError` only. */
it("recognises only the admin client's ApiError as a request error", () => {
  expect(useWiredAccessTokens).toBeTypeOf("function");
  const { isApiError } = vi.mocked(bindAccessTokens).mock.calls[0]![0].deps;
  expect(isApiError(new ApiError({ message: "Conflict", status: 409 }, { code: "DUPLICATE_LABEL" }))).toBe(true);
  expect(isApiError(new Error("Conflict"))).toBe(false);
  expect(isApiError({ message: "Conflict", status: 409, code: "DUPLICATE_LABEL" })).toBe(false);
});

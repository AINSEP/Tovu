import { afterEach, expect, it, vi } from "vitest";
import { apiErrorIdOf, authenticatedAdminRequest, type ApiError } from "../admin-http/request";

afterEach(() => { vi.unstubAllGlobals(); });

const action = "Check whether your changes were saved before repeating the save.";
const failed = async ({ body }: { body: Record<string, unknown> }) => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: 500 })));
  return await authenticatedAdminRequest({ path: "/posts/p1", method: "PUT" }).catch((error: unknown) => error) as ApiError;
};

it("adds the server's next step to a route's own failure message, before the error ID", async () => {
  const body = { code: "INTERNAL_ERROR", errorId: "ERR-1", error: "The post could not be saved. (error ERR-1)", details: { failure: { action } } };
  expect((await failed({ body })).message).toBe(`The post could not be saved. ${action} (error ERR-1)`);
});

it("does not repeat a next step the message already carries", async () => {
  const error = `The post save could not be completed. ${action} (error ERR-1)`;
  const body = { code: "INTERNAL_ERROR", errorId: "ERR-1", error, details: { failure: { action } } };
  expect((await failed({ body })).message).toBe(error);
});

it("reads the next step and the error ID from the shared envelope's details", async () => {
  const body = { error: { code: "INTERNAL_ERROR", message: "The post could not be saved. (error ERR-1)", details: { errorId: "ERR-1", failure: { action } } } };
  const error = await failed({ body });
  expect(error.message).toBe(`The post could not be saved. ${action} (error ERR-1)`);
  expect(apiErrorIdOf({ error })).toBe("ERR-1");
});

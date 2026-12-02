// @vitest-environment node
import { expect, it } from "vitest";

it("imports the Storage binding without a browser document", async () => {
  // Module loading precedes mounting: the title port must look up document only when called.
  expect(typeof document).toBe("undefined");
  const { Storage } = await import("../Storage");
  expect(Storage).toBeTypeOf("function");
});

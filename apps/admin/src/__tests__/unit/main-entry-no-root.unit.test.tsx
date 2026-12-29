// @vitest-environment jsdom
import { expect, it, vi } from "vitest";

const { fetch } = vi.hoisted(() => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  return { fetch };
});

// Resolve the real shell during collection so its Vite transforms do not consume the test's
// boot deadline. The hoisted fetch spy still observes any requests during that import.
import "../../admin-root";

it("reports the missing admin mount point and does not make startup requests", async () => {
  try {
    expect(document.getElementById("root")).toBeNull();
    await expect(import("../../main")).rejects.toThrow("admin app root element is missing");
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
}, 30000);

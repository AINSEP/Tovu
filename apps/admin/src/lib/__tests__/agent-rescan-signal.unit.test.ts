import { expect, it, vi } from "vitest";
import { announceAgentsRescanned, onAgentsRescanned } from "../agent-rescan-signal";

it("notifies mounted inventory consumers after each rescan and releases disposed consumers", () => {
  const first = vi.fn();
  const second = vi.fn();
  const stopFirst = onAgentsRescanned({ listener: first });
  const stopSecond = onAgentsRescanned({ listener: second });

  try {
    announceAgentsRescanned();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);

    stopFirst();
    announceAgentsRescanned();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
  } finally {
    stopFirst();
    stopSecond();
  }
});

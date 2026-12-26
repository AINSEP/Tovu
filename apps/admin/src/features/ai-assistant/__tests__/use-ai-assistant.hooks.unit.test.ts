import { afterEach, describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";

import { navigateToAiAssistantTab, resolveAiAssistantTabSubtitle, useAiAssistantTab } from "../hooks/use-ai-assistant.hooks";

/** Tab selection and URL synchronization through the real host hook. */

afterEach(() => {
  // `navigateToAiAssistantTab` drives real `history.replaceState` — reset between tests so one
  // test's navigation can't leak a `?tab=` into the next, same convention `AiAssistant.unit.test.tsx`
  // already uses for the identical reason.
  window.history.replaceState(null, "", "/");
});

describe("useAiAssistantTab", () => {
  it.each(["admin", "visitor"])("opens the valid %s tab", tabId => {
    const { result } = renderHook(() => useAiAssistantTab({ tabId }));
    expect(result.current.activeTabId).toBe(tabId);
  });

  it("keeps obsolete selections on a rendered tab even without a router rerender", () => {
    const { result } = renderHook(() => useAiAssistantTab({ tabId: "admin" }));
    act(() => result.current.onTabChange("roadmap"));
    expect(result.current.activeTabId).toBe("visitor");
    expect(window.location.search).toBe("?tab=visitor");
  });

  it.each([null, undefined, "not-a-real-tab", "", "roadmap"])("opens the visitor tab for %s", tabId => {
    const { result } = renderHook(() => useAiAssistantTab({ tabId }));
    expect(result.current.activeTabId).toBe("visitor");
  });
});

describe("navigateToAiAssistantTab", () => {
  it("writes the tab id into ?tab= via a replace, not a push", () => {
    const initialLength = window.history.length;
    navigateToAiAssistantTab({ nextTabId: "admin" });
    expect(window.location.search).toBe("?tab=admin");
    // A `replace`, not a `push` — no new history entry was created.
    expect(window.history.length).toBe(initialLength);
  });
});

it("keeps selection and route changes in sync, including a later deep link", () => {
  const { result, rerender } = renderHook(({ tabId }) => useAiAssistantTab({ tabId }), { initialProps: { tabId: "invalid" } });
  expect(result.current.activeTabId).toBe("visitor");
  act(() => result.current.onTabChange("admin"));
  expect(result.current.activeTabId).toBe("admin");
  expect(window.location.search).toBe("?tab=admin");
  rerender({ tabId: "roadmap" });
  expect(result.current.activeTabId).toBe("visitor");
  rerender({ tabId: "admin" });
  expect(result.current.activeTabId).toBe("admin");
  rerender({ tabId: "visitor" });
  expect(result.current.activeTabId).toBe("visitor");
});

it("reads subtitle copy from the selected tab and uses the default for an unknown id", () => {
  const tabs = [{ id: "visitor", subtitle: "Visitor copy" }, { id: "admin", subtitle: "Admin copy" }];
  expect(resolveAiAssistantTabSubtitle({ tabs, activeTabId: "admin" })).toBe("Admin copy");
  expect(resolveAiAssistantTabSubtitle({ tabs, activeTabId: "unknown" })).toBe("Visitor copy");
  expect(resolveAiAssistantTabSubtitle({ tabs: [], activeTabId: "visitor" })).toBeUndefined();
});

import { useAdminExecutionMode } from "@/features/ai-assistant/hooks/use-admin-execution-mode.hooks";
import { useWiredAdminExecutionCredential } from "@/hooks/use-admin-execution-credential.hooks";
import { useAdminLocale, useWiredAdminLocale } from "@/hooks/use-admin-locale.hooks";
import { useTovuSettingsExecution } from "@/hooks/use-tovu-execution-adapters.hooks";
import { useTovuExecutionPolicy } from "@/hooks/use-tovu-execution-policy.hooks";
import { useWiredAiAssistant, useAiAssistantTab } from "@/features/ai-assistant/hooks/use-ai-assistant.hooks";
import { useAdminThemeBoundary } from "@/admin-themes/use-admin-theme.hooks";
import { useWiredSettingsLocaleSync } from "@/integrations/jini-admin/settings-locale-sync.hooks";
import { act, render, screen, waitFor, within } from "@/__tests__/fetch-query-render";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AiAssistant } from "../AiAssistant";
import { resetLocalAgentDetectionCache } from "@/lib/execution-settings";
import { getNav } from "@/nav";
import { publishAssistantDockState, resetAssistantDockBus, subscribeToAssistantDockRequests } from "@jini-ai/admin/shell/lib/assistant-dock-bus";

const requiredAiAssistantHooks = {
  useAdminExecutionModeHook: useAdminExecutionMode,
  useAdminExecutionCredentialHook: useWiredAdminExecutionCredential,
  useAdminLocaleHook: useAdminLocale,
  useTovuSettingsExecutionHook: useTovuSettingsExecution,
  useExecutionPolicy: useTovuExecutionPolicy,
  useAiAssistantHook: useWiredAiAssistant,
  useAdminThemeBoundaryHook: useAdminThemeBoundary,
  useAiAssistantTabHook: useAiAssistantTab,
  useWiredAdminLocaleHook: useWiredAdminLocale,
  useAiAssistantLocaleSyncHook: useWiredSettingsLocaleSync,
};

/**
 * @file The "AI Assistant" admin screen — the public assistant's master switch plus the
 * not-yet-built roadmap accordion.
 *
 * Mirrors `Plugins.unit.test.tsx`'s RTL + stubbed-`fetch` shape. The behaviors worth locking down
 * are the ones that would silently degrade the switch into decoration: that the rendered state
 * comes from the SERVER's response rather than the click, that a failed save does not leave the UI
 * claiming the assistant is off, and that the roadmap items are inert rather than fake toggles.
 */

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

let fetchMock: ReturnType<typeof vi.fn<(...args: any[]) => any>>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  // The execution port keeps the last CLI detection for the page's lifetime (so reopening the tab does not
  // re-scan). Without this, the first case that answers "none found" decides what every later case sees.
  resetLocalAgentDetectionCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetAssistantDockBus();
  // `handleTabChange` drives real `history.replaceState` via `lib/router`'s `navigate()` — reset
  // between tests so one test's tab click can't leak a `?tab=` into the next (same convention
  // `SettingsUi.unit.test.tsx`'s own `?tab=` describe block uses).
  window.history.replaceState(null, "", "/");
});

/** Serves GET from `state`, and applies a successful PUT to it — a stand-in for the real route's
 * "return what is now persisted" contract, so a test asserting the rendered value is asserting
 * server truth rather than local optimism. */
function serveSettings(initial: { publicEnabled: boolean; widget?: "react" | "vanilla" }, options: { failWrites?: boolean; returnedEnabled?: boolean; hasStoredKey?: boolean } = {}) {
  const state = { ...initial };
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (String(url).includes("/assistant/site-credential")) {
      return jsonResponse({ data: { isSet: options.hasStoredKey ?? true, masked: null,
        provider: "google", baseUrl: "https://generativelanguage.googleapis.com", model: null, updatedAt: null } });
    }
    // The Admin tab's `AdminExecutionMode` fires this on mount to populate its CLI list
    // (`useExecutionTab`'s auto-detect effect). It needs an actual array — `sortDetectedAgents`
    // (`@jini-ai/ui`) spreads its `agents` argument, so falling through to this function's generic
    // `{ data: state }` response below (an object, not an array) throws "agents is not iterable"
    // as an unhandled rejection. `[]` is a legitimate "detection ran, found nothing" answer and
    // this suite has no assertions about which CLIs are listed, only about which tab shows.
    if (String(url).includes("/assistant/execution/detect-agents")) {
      return jsonResponse({ data: [] });
    }
    if (init?.method === "PUT") {
      if (options.failWrites) {
        return jsonResponse({ error: "internal error", code: "INTERNAL_ERROR" }, 500);
      }
      Object.assign(state, JSON.parse(String(init.body)) as { publicEnabled?: boolean });
      if (options.returnedEnabled !== undefined) state.publicEnabled = options.returnedEnabled;
      return jsonResponse({ data: state });
    }
    return jsonResponse({ data: state });
  });
  return state;
}

function theSwitch(): HTMLInputElement {
  return screen.getByRole("switch", { name: "Enable the AI assistant on the public site" }) as HTMLInputElement;
}

it("labels Provider with the same face as the key and model fields under it", async () => {
  serveSettings({ publicEnabled: false, widget: "react" });
  render(<AiAssistant {...requiredAiAssistantHooks} />);
  const provider = await screen.findByText("Provider", { selector: "label" });
  const model = screen.getByText("Model", { selector: ".jini-field-label" });
  expect(provider).toHaveClass("jini-field-label");
  expect(provider.className).toBe(model.className);
  expect(screen.getByText("API key", { selector: "label > span" }).closest("label")).toHaveClass(model.className);
});

it("wcmp: the visitor Widget selector defaults to React and saves Lightweight without enabling visitors", async () => {
  const state = serveSettings({ publicEnabled: false, widget: "react" });
  const user = userEvent.setup();
  render(<AiAssistant {...requiredAiAssistantHooks} />);
  const select = await screen.findByRole("combobox", { name: "Widget" });
  expect(select).toHaveValue("react");
  expect(screen.getByRole("option", { name: "Full widget" })).toBeInTheDocument();
  expect(screen.getByRole("option", { name: "Lightweight widget (loads faster)" })).toBeInTheDocument();
  await user.selectOptions(select, "vanilla");
  await waitFor(() => expect(select).toHaveValue("vanilla"));
  expect(state).toEqual({ publicEnabled: false, widget: "vanilla" });
  expect(theSwitch()).not.toBeChecked();
  const writes = fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT");
  expect(writes).toHaveLength(1);
  expect(JSON.parse(String(writes[0][1].body))).toEqual({ widget: "vanilla" });
});

describe("the public on/off switch", () => {
  it("renders unchecked for a site that has never turned the assistant on", async () => {
    serveSettings({ publicEnabled: false });
    render(<AiAssistant {...requiredAiAssistantHooks} />);

    await waitFor(() => expect(theSwitch()).toBeInTheDocument());
    expect(theSwitch().checked).toBe(false);
  });

  it("renders checked when the server says the assistant is live", async () => {
    serveSettings({ publicEnabled: true });
    render(<AiAssistant {...requiredAiAssistantHooks} />);

    await waitFor(() => expect(theSwitch().checked).toBe(true));
  });

  it("persists a toggle through a PUT and re-renders from the response", async () => {
    const state = serveSettings({ publicEnabled: false });
    render(<AiAssistant {...requiredAiAssistantHooks} />);
    await waitFor(() => expect(theSwitch()).toBeEnabled());

    await userEvent.click(theSwitch());

    await waitFor(() => expect(theSwitch().checked).toBe(true));
    expect(state.publicEnabled).toBe(true);

    const putCall = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === "PUT");
    expect(putCall).toBeDefined();
    expect(String(putCall?.[0])).toContain("/assistant/settings");
    expect(JSON.parse(String((putCall![1] as RequestInit).body))).toEqual({ publicEnabled: true });
  });

  it("follows a successful server response even when it disagrees with the requested toggle", async () => {
    serveSettings({ publicEnabled: false }, { returnedEnabled: false });
    render(<AiAssistant {...requiredAiAssistantHooks} />);
    await waitFor(() => expect(theSwitch()).toBeEnabled());
    await userEvent.click(theSwitch());
    // Enabled again means the save has settled; checking false before that could pass on initial state.
    await waitFor(() => expect(theSwitch()).toBeEnabled());
    expect(theSwitch()).not.toBeChecked();
    const putCall = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === "PUT");
    expect(putCall).toBeDefined();
    expect(JSON.parse(String((putCall![1] as RequestInit).body))).toEqual({ publicEnabled: true });
  });

  it("turns back off, which is the control's whole reason for existing", async () => {
    const state = serveSettings({ publicEnabled: true });
    render(<AiAssistant {...requiredAiAssistantHooks} />);
    await waitFor(() => expect(theSwitch().checked).toBe(true));

    await userEvent.click(theSwitch());

    await waitFor(() => expect(theSwitch().checked).toBe(false));
    expect(state.publicEnabled).toBe(false);
  });

  it("keeps visitor enable disabled until a key is stored and never writes through that gate", async () => {
    const state = serveSettings({ publicEnabled: false }, { hasStoredKey: false });
    render(<AiAssistant {...requiredAiAssistantHooks} />);
    // The redesign repeats the reason beside the status pill and under the gated switch.
    await waitFor(() => expect(within(screen.getByRole("status")).getByText("Save a key in step 1 first.")).toBeInTheDocument());
    expect(theSwitch()).toBeDisabled();
    expect(theSwitch()).toHaveAccessibleDescription(/Save a key in step 1 first\./);
    expect(screen.getByText("This key is for your visitors, not for you.")).toBeInTheDocument();
    await userEvent.click(theSwitch());
    expect(theSwitch()).not.toBeChecked();
    expect(state.publicEnabled).toBe(false);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT")).toEqual([]);
  });

  it("does NOT claim the assistant changed state when the save fails", async () => {
    serveSettings({ publicEnabled: true }, { failWrites: true });
    const { container } = render(<AiAssistant {...requiredAiAssistantHooks} />);
    await waitFor(() => expect(theSwitch().checked).toBe(true));

    await userEvent.click(theSwitch());

    // The dangerous failure is the inverse of this: a UI showing "off" after a failed disable,
    // while the public assistant is still live and still spending. Asserted on the error slot
    // rather than on exact copy, because the message comes from the server's own body.
    await waitFor(() => expect(container.querySelector(".save-error")?.textContent).toBeTruthy());
    expect(theSwitch().checked).toBe(true);
  });

  it("explains that off means no bundle and no endpoint, not a hidden widget", async () => {
    serveSettings({ publicEnabled: false });
    render(<AiAssistant {...requiredAiAssistantHooks} />);

    await waitFor(() => expect(theSwitch()).toBeInTheDocument());
    expect(screen.getByText(/loads no assistant code and has no chat endpoint/i)).toBeInTheDocument();
  });

  it("says the owner's own BYOK key is stored on the server, not in this browser", async () => {
    // The owner moved the admin-key explanation onto the Admin tab beside the BYOK form.
    serveSettings({ publicEnabled: false });
    const serveVisitorSettings = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes("/settings/effective")) {
        return jsonResponse({ data: String(url).includes("namespace=core.execution") ? [{ key: "mode", value: "byok" }] : [] });
      }
      if (String(url).includes("/assistant/execution-credential")) {
        return jsonResponse({ data: { isSet: true, masked: "••••test", protocol: "anthropic", providerId: "anthropic",
          baseUrl: "https://api.anthropic.com", model: null, maxTokens: null, updatedAt: null } });
      }
      if (String(url).includes("/assistant/execution/models")) return jsonResponse({ ok: true, models: [] });
      return serveVisitorSettings(url, init);
    });
    const { container } = render(<AiAssistant {...requiredAiAssistantHooks} />);

    await userEvent.click(await screen.findByRole("button", { name: "Admin AI Assistant" }));
    expect(await screen.findByText("Stored on the server, encrypted. Paste a new key to replace it.")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("••••test")).toHaveValue("");
    expect(container.textContent).not.toMatch(/only in this browser/i);
  });

  it("surfaces a permission failure in the operator's language", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: "nope", code: "FORBIDDEN" }, 403));
    render(<AiAssistant {...requiredAiAssistantHooks} />);

    await waitFor(() => expect(screen.getByText(/you do not have permission/i)).toBeInTheDocument());
  });
});

describe("the not-yet-built roadmap accordion", () => {
  // Per-visitor rate limiting was removed from this list when it shipped (SPEC-046 REQ-7); the row
  // would otherwise advertise an unbuilt feature that now exists.
  const EXPECTED = [/token \/ cost budget caps/i, /live status and recent activity/i];

  // Earlier helper rationale, from when the controls had their own tab.
  // The roadmap moved from an accordion on the Visitor tab to its own "Not built yet" tab in
  // 6c54aaf ("light theme, single scroller, roadmap tab, explicit Test Key") — a deliberate,
  // browser-verified UX change, not a regression: interleaving the gap list with the visitor
  // credential form pushed it below the fold. `SettingsDialogShell` renders every tab's nav button
  // up front (`data-testid="settings-dialog-nav-<id>"`) regardless of which panel is active, so this
  // helper switches to it before any of these tests query `.assistant-roadmap`.
  // Open the disclosure within the visitor panel before checking its rows.
  async function openRoadmapDisclosure() {
    await waitFor(() => expect(theSwitch()).toBeInTheDocument());
    const disclosure = screen.getByText("Operator controls that are planned but not implemented.", { selector: "summary" });
    const warning = screen.getByText(/without a cost ceiling/i);
    const rows = EXPECTED.map(label => screen.getByText(label, { selector: "summary span" }));
    expect(disclosure).toBeVisible();
    expect(disclosure.closest("details")).not.toHaveAttribute("open");
    for (const item of [warning, ...rows]) expect(item).not.toBeVisible();
    await userEvent.click(disclosure);
    expect(disclosure.closest("details")).toHaveAttribute("open");
    for (const item of [warning, ...rows]) expect(item).toBeVisible();
  }

  it("lists both unbuilt controls, each marked as not implemented", async () => {
    serveSettings({ publicEnabled: false });
    const { container } = render(<AiAssistant {...requiredAiAssistantHooks} />);
    await openRoadmapDisclosure();

    // Scoped to the <summary> rows rather than a document-wide text query: the same phrases
    // deliberately appear again in the intro warning and in the sibling items' detail copy.
    const summaries = [...container.querySelectorAll(".assistant-roadmap summary")] as HTMLElement[];
    expect(summaries).toHaveLength(EXPECTED.length);

    for (const label of EXPECTED) {
      const summary = summaries.find((row) => label.test(row.textContent ?? ""));
      expect(summary, `no roadmap row matched ${label}`).toBeDefined();
      expect(within(summary as HTMLElement).getByText(/not implemented/i)).toBeInTheDocument();
    }
  });

  it("renders every roadmap item as an inert unchecked box — no fake toggles", async () => {
    serveSettings({ publicEnabled: false });
    const { container } = render(<AiAssistant {...requiredAiAssistantHooks} />);
    await openRoadmapDisclosure();

    // Scoped to `.assistant-roadmap`, the same way the summary-row test above is, rather than
    // sweeping the document and subtracting the switches by identity. This assertion is about the
    // ROADMAP's boxes being inert; a document-wide query made it accidentally also assert "no other
    // real checkbox exists on this screen", which is a different claim and not one this test is
    // named for. It broke the moment a genuine second control (the admin-dock switch) was added.
    const boxes = [...container.querySelectorAll(".assistant-roadmap input[type='checkbox']")];
    expect(boxes).toHaveLength(EXPECTED.length);
    for (const box of boxes) {
      expect(box).not.toBeChecked();
      expect(box).toBeDisabled();
    }
  });

  it("expands to a one-line explanation of what each missing control would do", async () => {
    serveSettings({ publicEnabled: false });
    render(<AiAssistant {...requiredAiAssistantHooks} />);
    await openRoadmapDisclosure();

    for (const copy of [/per-day and per-conversation spend ceilings/i, /recent conversation counts, and spend to date/i]) {
      const explanation = screen.getByText(copy);
      expect(explanation).toBeInTheDocument();
      const details = explanation.closest("details")!;
      expect(details).not.toHaveAttribute("open");
      await userEvent.click(details.querySelector("summary")!);
      expect(details).toHaveAttribute("open");
      expect(explanation).toBeVisible();
    }
    // The rate-limit row is gone on purpose (SPEC-046 REQ-7 shipped it). Asserted as an absence so
    // this test fails if someone re-adds a row advertising a control that already exists.
    expect(screen.queryByText(/per-ip or per-session request window/i)).not.toBeInTheDocument();
  });

  it("warns, before anyone flips the switch, that there is no cost ceiling yet", async () => {
    serveSettings({ publicEnabled: false });
    render(<AiAssistant {...requiredAiAssistantHooks} />);
    await openRoadmapDisclosure();

    const warning = screen.getByText(/without a cost ceiling/i);
    expect(warning).toBeInTheDocument();
    expect(warning.compareDocumentPosition(theSwitch()) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.queryByText(/without per-visitor rate limiting/i)).not.toBeInTheDocument();
  });
});

describe("?tab= deep linking", () => {
  // Same `tabId` seam and same `requestedTabId`/`handleTabChange` shape as
  // `SettingsUi.unit.test.tsx`'s own "?tab= deep linking" block — mirrored here rather than
  // reinvented, per the owner's "follow the existing convention" instruction.

  it("opens directly on the tab named by the tabId prop", async () => {
    serveSettings({ publicEnabled: false });
    render(<AiAssistant {...requiredAiAssistantHooks} tabId="admin" />);

    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: "Open the assistant panel" })).toBeInTheDocument(),
    );
    expect(screen.queryByRole("switch", { name: "Enable the AI assistant on the public site" })).not.toBeInTheDocument();
    const toggle = screen.getByRole("checkbox", { name: "Open the assistant panel" });
    const requests: boolean[] = [];
    const unsubscribe = subscribeToAssistantDockRequests({ listener: (open) => requests.push(open) });
    try {
      expect(toggle).not.toBeChecked();
      await userEvent.click(toggle);
      expect(requests).toEqual([true]);
      expect(toggle).not.toBeChecked();
      act(() => publishAssistantDockState({ open: true }));
      expect(toggle).toBeChecked();
      await userEvent.click(toggle);
      expect(requests).toEqual([true, false]);
      act(() => publishAssistantDockState({ open: false }));
      expect(toggle).not.toBeChecked();
    } finally {
      unsubscribe();
    }
  });

  it("falls back to the default tab for an id that names no real tab, instead of blanking the panel", async () => {
    // The regression this guards: `URLSearchParams.get` also returns `null` for a missing `?tab=`,
    // and `SettingsDialogShell`'s controlled/uncontrolled switch is `activeTabId !== undefined` —
    // passing an unrecognized id straight through would render a controlled-but-matchless tab and
    // show no panel at all, not the default (visitor) tab.
    serveSettings({ publicEnabled: false });
    render(<AiAssistant {...requiredAiAssistantHooks} tabId="not-a-real-tab" />);

    await waitFor(() => expect(theSwitch()).toBeInTheDocument());
  });

  it("shows only built settings tabs, including when an old roadmap link is opened", async () => {
    serveSettings({ publicEnabled: false });
    render(<AiAssistant {...requiredAiAssistantHooks} tabId="roadmap" />);

    expect(await screen.findByRole("switch", { name: "Enable the AI assistant on the public site" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Visitor's AI Assistant" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Admin AI Assistant" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Not built yet" })).not.toBeInTheDocument();
  });

  it("defaults to the visitor tab when no tabId is supplied at all", async () => {
    serveSettings({ publicEnabled: false });
    render(<AiAssistant {...requiredAiAssistantHooks} />);

    await waitFor(() => expect(theSwitch()).toBeInTheDocument());
  });

  it("switching tabs writes the new id into the URL's ?tab= so the shown tab is always the linkable one", async () => {
    serveSettings({ publicEnabled: false });
    const user = userEvent.setup();
    render(<AiAssistant {...requiredAiAssistantHooks} />);
    await waitFor(() => expect(theSwitch()).toBeInTheDocument());

    await user.click(screen.getByTestId("settings-dialog-nav-admin"));

    expect(window.location.search).toBe("?tab=admin");
    expect(screen.getByText("The assistant in this admin, for signed-in administrators.", { selector: ".page-description" })).toBeInTheDocument();
    await user.click(screen.getByTestId("settings-dialog-nav-visitor"));
    expect(window.location.search).toBe("?tab=visitor");
    expect(screen.getByText("The assistant your published site offers to readers.", { selector: ".page-description" })).toBeInTheDocument();
  });
});

describe("nav wiring", () => {
  it("the AI Assistant entry sits in the ungrouped Overview row and links to its route", () => {
    const overviewGroup = getNav()[0];
    expect(overviewGroup.label).toBeUndefined();

    const item = overviewGroup.items.find((i) => i.id === "ai-assistant");
    expect(item).toBeDefined();
    expect(item?.label).toBe("AI Assistant");
    expect(item?.href).toBe("/ai-assistant");
    expect(item?.soon).toBeFalsy();
  });

  it("the nav id matches the route section id App.activeSectionId derives the highlight from", () => {
    const item = getNav().flatMap((group) => group.items).find((i) => i.id === "ai-assistant");
    // `href` is a route path now, not a hash, and the `section/` segment is gone — so the id is
    // simply the path. That is what lets `activeSectionId` light this row up from the URL alone.
    expect(item?.href).toBe(`/${item?.id}`);
  });
});

it("draws each Local CLI card with the tool's mark, not the first letter of its name", async () => {
  // Local CLI cards only show where the server says it runs on this computer (the deployed-site
  // rule). The deployment overview is NOT wrapped in `{ data }` (the route returns the snapshot
  // itself and the admin's request does not unwrap it), so a wrapped stub reads as "mode unknown"
  // and keeps the cards hidden; the settings ledger rows ARE wrapped, as an array.
  fetchMock.mockImplementation(async (url: string) => {
    if (String(url).includes("/assistant/execution/detect-agents")) return jsonResponse({ data: [{ id: "claude", label: "Claude Code", installed: true }] });
    if (String(url).includes("/system/deployment-overview")) return jsonResponse({ mode: "local" });
    if (String(url).includes("/settings/effective")) return jsonResponse({ data: [] });
    return jsonResponse({ data: { publicEnabled: false } });
  });
  const { container } = render(<AiAssistant {...requiredAiAssistantHooks} tabId="admin" />);

  await waitFor(() => expect(container.querySelector(".jini-agent-card-icon .agent-icon")).not.toBeNull());
});

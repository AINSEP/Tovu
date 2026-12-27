import { render, screen, within } from "@/__tests__/fetch-query-render";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Observability } from "..";
import type { ObservabilityStatusController } from "@jini-ai/admin/screens/observability/hooks/use-observability-status.hooks";
import type { AdminObservabilityStatus } from "@jini-ai/admin/screens/observability/api/observability-api.types";

/**
 * @file `Observability` driven entirely through the `useObservabilityStatusHook` DI seam — no
 * `fetch` stub, no real port. Mirrors `features/plugins/__tests__/AgentPlugins.unit.test.tsx`'s
 * split: the hook's own load behavior is covered by `use-observability-status.hooks.unit.test.ts`
 * against an injected `ObservabilityStatusPort`; this file covers what the component renders for a
 * given controller state.
 */

function fakeController(overrides: Partial<ObservabilityStatusController> = {}): ObservabilityStatusController {
  return {
    status: null,
    error: null,
    t: (key: string) => key,
    locale: "en",
    ...overrides,
  };
}

function renderObservability(overrides: Partial<ObservabilityStatusController> = {}) {
  function useFakeObservabilityStatus(): ObservabilityStatusController {
    return fakeController(overrides);
  }
  return render(<Observability useObservabilityStatusHook={useFakeObservabilityStatus} useQueriesTabHook={() => ({ visible: false, readOnly: true })} />);
}

it("shows delivery evidence and an authorized local self-test button", async () => {
  let sent = 0;
  renderObservability({ status: { enabled: true, serviceName: "tovu", canRunSelfTest: true, providers: [{
    providerId: "observability-sentry/sentry", lastExport: { phase: "export", outcome: "failed", host: "collector.test", at: "2026-10-26T01:00:00.000Z", errorClass: "Error", statusCode: 401 }, lastShutdown: null,
  }, {
    providerId: "analytics-posthog/posthog", lastExport: { phase: "export", outcome: "ok", host: "analytics.test", at: "2026-10-26T01:00:01.000Z" }, lastShutdown: null,
  }] }, runSelfTest: async () => { sent++; }, selfTestResult: { errorId: "ERR-1111-2222-3333-4444", saved: "pass", readBack: "pass", secretMasked: "pass", emailMasked: "pass" } });
  expect(screen.getByText("Last export failed")).toBeInTheDocument();
  expect(screen.getByText(new Date("2026-10-26T01:00:00.000Z").toLocaleString())).toHaveAttribute("dateTime", "2026-10-26T01:00:00.000Z");
  expect(screen.queryByText("2026-10-26T01:00:00.000Z")).not.toBeInTheDocument();
  expect(screen.getByText("Last export succeeded")).toBeInTheDocument();
  expect(screen.getByText(new Date("2026-10-26T01:00:01.000Z").toLocaleString())).toHaveAttribute("dateTime", "2026-10-26T01:00:01.000Z");
  expect(screen.getByText(/observability-sentry\/sentry/)).toHaveTextContent("Error, HTTP 401");
  expect(screen.queryByText("No export result yet")).not.toBeInTheDocument();
  expect(screen.getByText("ERR-1111-2222-3333-4444")).toBeInTheDocument();
  expect(screen.getByText("Nothing was sent outside this server.")).toBeInTheDocument();
  await userEvent.setup().click(screen.getByRole("button", { name: "Run self-test" }));
  expect(sent).toBe(1);
});

it("hides the diagnostic button from read-only admins", () => {
  renderObservability({ status: { enabled: true, serviceName: "tovu", canRunSelfTest: false }, runSelfTest: async () => {} });
  expect(screen.queryByRole("button", { name: "Run self-test" })).not.toBeInTheDocument();
});

describe("Observability — Overview tab", () => {
  it("renders Overview as the first tab, explaining OpenTelemetry and a provider in plain language", () => {
    renderObservability();

    // Without trace reads or the Queries tab the screen has three tabs; Providers is no tab any more.
    expect(screen.getAllByRole("button")
      .filter((button) => ["Overview", "AI", "Errors and crashes", "Providers"].includes(button.textContent ?? ""))
      .map((button) => button.textContent)).toEqual(["Overview", "AI", "Errors and crashes"]);
    expect(screen.queryByRole("button", { name: "Providers" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Observability Overview" })).toBeInTheDocument();
    // The not-yet-built providers note sits under the Overview, in its own section.
    expect(screen.getByRole("region", { name: "Observability Providers" })).toBeInTheDocument();
    expect(screen.getByText(/OpenTelemetry is the open standard Tovu uses/)).toBeInTheDocument();
    expect(screen.getByText(/A "provider" is that monitoring tool/)).toBeInTheDocument();
  });

  it("renders its own page-header — same markup as Secrets/AiAssistant — instead of relying only on the shell's own head strip", () => {
    const { container } = renderObservability();

    const header = container.querySelector(".page-header");
    expect(header).not.toBeNull();
    expect(header?.querySelector(".page-kicker")?.textContent).toBe("Operations");
    const title = header?.querySelector(".page-title");
    expect(title?.tagName).toBe("H1");
    expect(title?.textContent).toBe("Observability");
    expect(title?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(header?.querySelector(".page-description")).not.toBeNull();
    // The shell root still opts into `settings-ui-section--page-flow` (styles.css), whose
    // `.jini-tabbed-dialog-head { display: none }` is what actually retires the shell's own
    // duplicate kicker/title/subtitle strip at render time — `vitest.config.ts` runs with
    // `css: false`, so that CSS-only hiding can't be asserted from jsdom here (its DOM node still
    // renders, just invisibly); the Playwright pass over this same fix is what proves it visually.
    expect(container.querySelector(".settings-ui-section--page-flow")).not.toBeNull();
  });

  it("shows a loading state before the status read settles", () => {
    renderObservability({ status: null, error: null });
    expect(screen.getByText("Checking current status…")).toBeInTheDocument();
  });

  it("reports OFF/noop when the injected status says disabled", () => {
    const disabled: AdminObservabilityStatus = { enabled: false, serviceName: null };
    renderObservability({ status: disabled });

    expect(screen.getByText("OpenTelemetry is OFF (the default) — nothing is being recorded.")).toBeInTheDocument();
    expect(screen.getByText(/Tovu is running its safe, no-op default/)).toBeInTheDocument();
  });

  it("reports ON, with the service name, when the injected status says enabled", () => {
    const enabled: AdminObservabilityStatus = { enabled: true, serviceName: "tovu" };
    renderObservability({ status: enabled });

    expect(screen.getByText("OpenTelemetry is ON — traces are being recorded.")).toBeInTheDocument();
    expect(screen.getByText('Reporting under the service name "tovu".')).toBeInTheDocument();
  });

  it("surfaces a load failure as an alert, distinct from the loading/empty states", () => {
    renderObservability({ status: null, error: "could not reach the server" });

    expect(screen.getByRole("alert")).toHaveTextContent("could not reach the server");
    expect(screen.queryByText("Checking current status…")).not.toBeInTheDocument();
  });

  it("marks the status card with an --on modifier when enabled and --off when disabled", () => {
    const { container, unmount } = renderObservability({ status: { enabled: true, serviceName: "tovu" } });
    expect(container.querySelector(".jini-observability-status-card--on")).not.toBeNull();
    expect(container.querySelector(".jini-observability-status-card--off")).toBeNull();
    expect(screen.getByRole("status")).toHaveClass("jini-observability-status-card--on");
    expect(screen.getByRole("status")).toHaveTextContent("OpenTelemetry is ON — traces are being recorded.");
    unmount();

    const off = renderObservability({ status: { enabled: false, serviceName: null } });
    expect(off.container.querySelector(".jini-observability-status-card--off")).not.toBeNull();
    expect(off.container.querySelector(".jini-observability-status-card--on")).toBeNull();
    expect(screen.getByRole("status")).toHaveClass("jini-observability-status-card--off");
    expect(screen.getByRole("status")).toHaveTextContent("OpenTelemetry is OFF (the default) — nothing is being recorded.");
  });

  it("opens the OpenTelemetry documentation in a new tab without sending a referrer", () => {
    renderObservability();
    const link = screen.getByRole("link", { name: "Read the OpenTelemetry documentation" });
    expect(link).toHaveAttribute("href", "https://opentelemetry.io/docs/");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noreferrer");
  });

  it("renders no status card and no loading copy while only an error is present", () => {
    const { container } = renderObservability({ status: null, error: "boom" });
    expect(container.querySelector(".jini-observability-status-card")).toBeNull();
    expect(screen.queryByText("Checking current status…")).not.toBeInTheDocument();
  });

  it("shows both the alert and the status card, and no loading copy, when an error and a status coexist", () => {
    const { container } = renderObservability({ status: { enabled: false, serviceName: null }, error: "stale" });
    expect(screen.getByRole("alert")).toHaveTextContent("stale");
    expect(container.querySelector(".jini-observability-status-card--off")).not.toBeNull();
    expect(screen.queryByText("Checking current status…")).not.toBeInTheDocument();
  });
});

describe("Observability — Providers note (under Overview)", () => {
  it("renders a static not-built-yet state with no functional inputs", () => {
    renderObservability({ status: { enabled: false, serviceName: null } });

    expect(screen.getByText("No provider connected yet")).toBeInTheDocument();
    expect(screen.getByText(/Monitoring integrations are planned/)).toBeInTheDocument();
    // No connection form of any kind: no text inputs, and no button offering to save/connect
    // anything — only the tab-switch buttons this screen always renders.
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    const buttonNames = screen.getAllByRole("button").map((button) => button.textContent);
    expect(buttonNames).toEqual(expect.arrayContaining(["Overview", "AI", "Errors and crashes"]));
    for (const name of buttonNames) {
      expect(name).not.toMatch(/connect|save|configure/i);
    }
  });
});

it("A7: selecting AI (home of Tool gaps) fetches the owner projection and renders the redacted Bash entry", async () => {
  const requests: string[] = [];
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    expect(url).toBe("/api/admin/v1/workspaces/workspace-local/system/tool-gaps");
    requests.push(url);
    return new Response(JSON.stringify({ entries: [{
      id: "bash-gap", at: "2026-10-17T00:00:00Z", site: "site-a", chatId: "chat-a", runId: "run-a",
      provider: "claude", toolUsed: "Bash", summary: "curl password=[REDACTED:labeled_secret]",
      type: "tool_gap", gapLine: "Tool gap: download — no Tovu tool for it.",
    }] }), { status: 200, headers: { "content-type": "application/json" } });
  });
  const view = renderObservability();
  try {
    expect(requests).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "AI" }));
    expect(await screen.findByText("curl password=[REDACTED:labeled_secret]")).toBeInTheDocument();
    // Jini 0.7.48: provider and tool are separate labels, and the site and chat sit under Details.
    const gaps = screen.getByRole("region", { name: "Tool gaps" });
    expect(within(gaps).getByText("claude")).toBeInTheDocument();
    expect(within(gaps).getByText("Bash")).toBeInTheDocument();
    expect(screen.getByText("Tool gap: download — no Tovu tool for it.")).toBeInTheDocument();
    expect(screen.getByText("site-a")).toBeInTheDocument();
    expect(screen.getByText("Chat: chat-a")).toBeInTheDocument();
    expect(requests).toEqual(["/api/admin/v1/workspaces/workspace-local/system/tool-gaps"]);
  } finally {
    view.unmount();
    fetch.mockRestore();
  }
});


it("shows a configured provider's disabled export policy instead of an unexplained delivery wait", () => {
  renderObservability({ status: { enabled: true, serviceName: "tovu", providers: [
    { providerId: "observability-sentry/sentry", exportEnabled: false, lastExport: null, lastShutdown: null },
  ] } });
  expect(screen.getByText("observability-sentry/sentry: Export disabled in this runtime")).toBeInTheDocument();
  expect(screen.queryByText("No export result yet")).not.toBeInTheDocument();
});

it("renders the tab state returned by the injected useObservabilityTabHook", () => {
  render(
    <Observability
      useObservabilityStatusHook={() => fakeController({})}
      useQueriesTabHook={() => ({ visible: false, readOnly: true })}
      useObservabilityTabHook={({ tabs }) => ({ activeTabId: tabs[0]!.id, onTabChange: vi.fn(), subtitle: "Injected subtitle" })}
    />,
  );
  expect(screen.getByText("Injected subtitle")).toBeInTheDocument();
});

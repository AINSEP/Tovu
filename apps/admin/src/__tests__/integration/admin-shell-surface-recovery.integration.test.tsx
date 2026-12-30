import { act, fireEvent, screen } from "@testing-library/react";
import { useState } from "react";
import { createPortal } from "react-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "@/__tests__/fetch-query-render";
import { App } from "../../App";
import type { UseAdminSession } from "../../App.hooks";
import { closePublishRequest, requestPublish } from "../../features/publish-content/hooks/publish-request.store";
import { appShellApiBody } from "../app-shell-api.fixture";
import { incidentRecords } from "../incident-log.test-helper";

const fault = vi.hoisted(() => ({ dock: false }));

vi.mock("../../components/AssistantDock/hooks/use-dock-renderer-registry.hooks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../components/AssistantDock/hooks/use-dock-renderer-registry.hooks")>();
  return {
    ...actual,
    useDockRendererRegistry: (...args: Parameters<typeof actual.useDockRendererRegistry>) => {
      if (fault.dock) throw new Error("private dock failure");
      return actual.useDockRendererRegistry(...args);
    },
  };
});

vi.mock("@jini-ai/cms/react/publish-content/PublishContentDialog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@jini-ai/cms/react/publish-content/PublishContentDialog")>();
  function PortalProbe() {
    const [failed, setFailed] = useState(false);
    if (failed) throw new Error("private portal failure");
    return <button onClick={() => setFailed(true)}>Fail publish portal</button>;
  }
  return {
    ...actual,
    PublishContentDialog: (props: Parameters<typeof actual.PublishContentDialog>[0]) => (
      <>
        <actual.PublishContentDialog {...props} />
        {createPortal(<PortalProbe />, document.body)}
      </>
    ),
  };
});

vi.mock("../../features/dashboard", () => ({
  Dashboard: () => {
    const [count, setCount] = useState(0);
    return <button onClick={() => setCount(count + 1)}>Main count {count}</button>;
  },
}));

function renderShell(): ReturnType<typeof render> {
  const session: UseAdminSession = {
    user: { id: "u1", username: "admin" }, checking: false, handleLogin: vi.fn(), logout: vi.fn(),
  };
  return render(<App useAdminLocaleHook={() => "en"} useSession={() => session} />, { onCaughtError: () => {} });
}

beforeEach(() => {
  window.history.replaceState(null, "", "/admin");
  vi.stubGlobal("fetch", async (url: string) => Response.json(String(url).endsWith("/publish-content/peers")
    ? { peers: [] } : appShellApiBody({ url })));
  vi.stubGlobal("EventSource", class { close() {} addEventListener() {} removeEventListener() {} });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});

afterEach(() => {
  act(() => closePublishRequest());
  fault.dock = false;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

function expectLocalRecovery(
  { copy, operation, logCalls }: { copy: RegExp; operation: string; logCalls: readonly (readonly unknown[])[] },
  _optional = {},
): void {
  const recovery = screen.getByText(copy);
  const reference = recovery.textContent!.match(/ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}/)?.[0];
  expect(reference).toBeDefined();
  expect(incidentRecords({ calls: logCalls })).toEqual([expect.objectContaining({
    level: "error", message: expect.stringContaining(reference!),
    meta: expect.objectContaining({ errorId: reference, step: operation }),
  })]);
}

it("contains a dock render failure and keeps the dock controls and main content interactive", async () => {
  fault.dock = true;
  const local = vi.spyOn(console, "error").mockImplementation(() => {});
  const { container } = renderShell();
  fireEvent.click(container.querySelector<HTMLButtonElement>(".chat-fab")!);
  expectLocalRecovery({ copy: /The admin assistant could not open/, operation: "admin.shell.dock.render", logCalls: local.mock.calls });
  expect(screen.getByRole("complementary", { name: "Assistant" })).toBeVisible();
  fireEvent.click(await screen.findByRole("button", { name: "Main count 0" }));
  expect(screen.getByRole("button", { name: "Main count 1" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Close AI chat" }));
  expect(container.querySelector("aside.admin-chat-dock")).toHaveAttribute("hidden");
});

it("contains a render failure in the mounted publish portal and lets the operator close it", async () => {
  const local = vi.spyOn(console, "error").mockImplementation(() => {});
  renderShell();
  let request!: ReturnType<typeof requestPublish>;
  act(() => { request = requestPublish({}); });
  fireEvent.click(await screen.findByRole("button", { name: "Fail publish portal" }));
  expectLocalRecovery({ copy: /The Publish dialog could not open/, operation: "admin.shell.publish.render", logCalls: local.mock.calls });
  fireEvent.click(await screen.findByRole("button", { name: "Main count 0" }));
  expect(screen.getByRole("button", { name: "Main count 1" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Close Publish dialog" }));
  await expect(request).resolves.toMatchObject({ planned: false });
  expect(screen.queryByText(/The Publish dialog could not open/)).toBeNull();
});

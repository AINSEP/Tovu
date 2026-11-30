// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { render as renderWithoutProvider } from "@/__tests__/chat-surfaces-render";
import type { ReactElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { encodePublishCriteriaToQuery } from "@jini-ai/cms/publish/content/ui";

import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { agentPageId, App, parseRoute } from "../../App";
import type { UseAdminSession } from "../../App.hooks";
import { closePublishRequest, requestPublish } from "../../features/publish-content/hooks/publish-request.store";
import { publishScreenshotCaptured, resetScreenshotCapturedBus } from "@jini-ai/admin/shell/lib/agent-screenshot-bus";
import { appShellApiBody } from "../app-shell-api.fixture";
import { useHostAdminLocale } from "@/hooks/admin-locale-dependencies.hooks";

const useAdminLocaleHook = useHostAdminLocale;

/**
 * @file The admin shell's own chrome around the routed screen: the mobile navigation drawer (topbar
 * toggle, backdrop, the drawer's own close button), the assistant dock's open/close controls, the
 * screenshot-capture announcement toast, and the App-level Publish dialog a `requestPublish` (or the
 * `?publish=` deep link) opens. Same fake-session harness as `app-logout-confirm.unit.test.tsx`.
 */

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => new Response(JSON.stringify(shellBody(String(url))), { status: 200, headers: { "content-type": "application/json" } })),
  );
  // jsdom has no ResizeObserver; the dock's height tracking only needs the constructor surface.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "EventSource",
    class {
      close() {}
      addEventListener() {}
      removeEventListener() {}
    },
  );
});

/** The shared shell fixture, plus the Publish dialog's peer list (empty: nowhere connected yet). */
function shellBody(url: string): Record<string, unknown> {
  if (new URL(url, "http://localhost").pathname.endsWith("/publish-content/peers")) return { peers: [] };
  return appShellApiBody({ url });
}

afterEach(() => {
  act(() => closePublishRequest());
  resetScreenshotCapturedBus();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const session: UseAdminSession = {
  user: { id: "u1", username: "admin" },
  checking: false,
  handleLogin: vi.fn(),
  logout: vi.fn(async () => {}),
};

function render(ui: ReactElement) {
  return renderWithoutProvider(<FetchQueryProvider>{ui}</FetchQueryProvider>);
}

it("mounts the published Jini layout around the host sidebar, page root and assistant", () => {
  const { container } = render(<App useAdminLocaleHook={useAdminLocaleHook} useSession={() => session} />);
  const main = screen.getByRole("main");
  expect(container.querySelectorAll(".jini-admin-layout")).toHaveLength(1);
  expect(container.querySelectorAll("main")).toHaveLength(1);
  expect(container.querySelector(".jini-admin-main-col")).toContainElement(main);
  expect(main).toHaveAttribute("id", "main-content");
  expect(main).toHaveAttribute("data-agent-page", "dashboard");
  expect(screen.getByRole("link", { name: "Skip to content" })).toHaveAttribute("href", "#main-content");
  expect(container.querySelector(".cms-nav")).toHaveAttribute("id", "admin-sidebar");
  expect(container.querySelector("aside.admin-chat-dock")).toHaveAttribute("hidden");
  expect(main).not.toContainElement(container.querySelector("aside.admin-chat-dock"));
});

it.each([
  ["/assistant?tab=admin", "/ai-assistant?tab=admin"],
  ["/section/settings?tab=appearance", "/settings?tab=appearance"],
  ["/sites?tab=export", "/import-export?tab=export"],
  ["/addons/plugins?tab=install", "/plugins?tab=install"],
  ["/section/retired", "/retired"],
])("gives Jini the canonical matcher input for %s", (routePath, shellPath) => {
  expect(parseRoute({ routePath }).shellPath).toBe(shellPath);
});

it("the topbar toggle opens the mobile drawer behind a backdrop, and the backdrop closes it", () => {
  const { container } = render(<App useAdminLocaleHook={useAdminLocaleHook} useSession={() => session} />);
  const toggle = screen.getByRole("button", { name: "Open navigation" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(container.querySelector(".jini-admin-sidebar-backdrop")).toBeNull();

  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(toggle).toHaveAccessibleName("Close navigation");
  fireEvent.click(container.querySelector(".jini-admin-sidebar-backdrop")!);
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(container.querySelector(".jini-admin-sidebar-backdrop")).toBeNull();
});

it("the topbar toggle and the drawer's own close button both close an open drawer", () => {
  const { container } = render(<App useAdminLocaleHook={useAdminLocaleHook} useSession={() => session} />);
  const toggle = screen.getByRole("button", { name: "Open navigation" });
  fireEvent.click(toggle);
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "false");

  fireEvent.click(toggle);
  fireEvent.click(container.querySelector<HTMLButtonElement>(".cms-nav-close")!);
  expect(toggle).toHaveAttribute("aria-expanded", "false");
});

it("the chat button opens the assistant dock and its Close AI chat button closes it again", () => {
  const { container } = render(<App useAdminLocaleHook={useAdminLocaleHook} useSession={() => session} />);
  const dock = container.querySelector("aside.admin-chat-dock")!;
  expect(dock).toHaveAttribute("hidden");

  fireEvent.click(container.querySelector<HTMLButtonElement>(".chat-fab")!);
  expect(dock).not.toHaveAttribute("hidden");
  expect(dock).toHaveClass("is-open");

  fireEvent.click(within(dock as HTMLElement).getByRole("button", { name: "Close AI chat" }));
  expect(dock).toHaveAttribute("hidden");
});

it("announces an assistant screenshot capture with a toast that can be dismissed", async () => {
  render(<App useAdminLocaleHook={useAdminLocaleHook} useSession={() => session} />);
  const message = "The assistant just captured a screenshot of this screen.";
  expect(screen.queryByText(message)).toBeNull();

  act(() => publishScreenshotCaptured());
  const toast = await screen.findByText(message);
  fireEvent.click(within(toast.closest(".jini-toast") as HTMLElement).getByRole("button", { name: "Dismiss" }));
  await waitFor(() => expect(screen.queryByText(message)).toBeNull());
});

it("mounts the Publish dialog for an open publish request, and Cancel settles it as unplanned", async () => {
  render(<App useAdminLocaleHook={useAdminLocaleHook} useSession={() => session} />);
  let settled: unknown;
  act(() => {
    void requestPublish({ types: ["page"] }).then((result) => (settled = result));
  });
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(settled).toMatchObject({ planned: false }));
});

it("opens the Publish dialog from a ?publish= deep link and strips the param from the URL", async () => {
  window.history.replaceState(null, "", `/admin/?publish=${encodePublishCriteriaToQuery({ types: ["page"] })}&keep=1`);
  render(<App useAdminLocaleHook={useAdminLocaleHook} useSession={() => session} />);
  expect(await screen.findByRole("dialog")).toBeInTheDocument();
  expect(window.location.search).toBe("?keep=1");
});

it("a legacy /section/<known id> path resolves exactly like the bare panel path", () => {
  const legacy = parseRoute({ routePath: "/section/settings" });
  const modern = parseRoute({ routePath: "/settings" });
  expect(legacy).toEqual(modern);
  expect(legacy.panelId).toBe("settings");
});

it("a route naming a panel that is no longer registered reports the dashboard to agents", () => {
  expect(agentPageId({ ...parseRoute({ routePath: "/" }), panelId: "retired-panel" })).toBe("dashboard");
});

it("announces a missing conversation from the assistant URL while preserving its other query parameters", async () => {
  window.history.replaceState(null, "", "/admin/ai-assistant?conversation=not-owned&tab=chat");
  const { container } = render(<App useAdminLocaleHook={useAdminLocaleHook} useSession={() => session} />);
  const dock = container.querySelector("aside.admin-chat-dock");
  await waitFor(() => expect(window.location.search).toBe("?tab=chat"));
  const notice = within(dock as HTMLElement).getByText("This conversation is no longer available.");
  expect(notice).toHaveAttribute("role", "status");
});

it("opens the assistant dock for an owned conversation link from the assistant URL", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const body = new URL(String(url), "http://localhost").pathname === "/api/assistant/chats"
      ? { conversations: [{ id: "c-owned", title: "Owned", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" }] }
      : shellBody(String(url));
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }));
  window.history.replaceState(null, "", "/admin/ai-assistant?conversation=c-owned");
  const { container } = render(<App useAdminLocaleHook={useAdminLocaleHook} useSession={() => session} />);
  const dock = container.querySelector("aside.admin-chat-dock");
  expect(dock).toHaveAttribute("hidden");
  await waitFor(() => expect(dock).toHaveClass("is-open"));
  expect(dock).not.toHaveAttribute("hidden");
  expect(within(dock as HTMLElement).queryByText("This conversation is no longer available.")).toBeNull();
});

it("does not apply the assistant conversation query on an unrelated panel", async () => {
  window.history.replaceState(null, "", "/admin/import-export?conversation=not-owned");
  const { container } = render(<App useAdminLocaleHook={useAdminLocaleHook} useSession={() => session} />);
  await waitFor(() => expect(screen.getByRole("link", { name: "Import & Export" })).toHaveAttribute("aria-current", "page"));
  const dock = container.querySelector("aside.admin-chat-dock");
  expect(dock).not.toBeNull();
  await act(async () => {});
  expect(window.location.search).toBe("?conversation=not-owned");
  expect(within(dock as HTMLElement).queryByRole("status")).toBeNull();
  expect(screen.queryByText("This conversation is no longer available.")).toBeNull();
});

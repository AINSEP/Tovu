import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "@/__tests__/fetch-query-render";
import { App } from "../../App";
import type { UseAdminSession } from "../../App.hooks";
import { appShellApiBody } from "../app-shell-api.fixture";
import { incidentRecords } from "../incident-log.test-helper";

vi.mock("../../features/posts/Posts", () => { throw new Error("private lazy import failure"); });
vi.mock("../../features/pages", () => ({ Pages: () => <h1>Pages panel ready</h1> }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

it("contains a rejected panel import and keeps real admin navigation usable", async () => {
  const local = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (url: string) => Response.json(appShellApiBody({ url })));
  vi.stubGlobal("EventSource", class { close() {} addEventListener() {} removeEventListener() {} });
  const session: UseAdminSession = {
    user: { id: "u1", username: "editor" }, checking: false, handleLogin: vi.fn(), logout: vi.fn(),
  };
  window.history.replaceState(null, "", "/admin/posts");
  const { container } = render(<App useAdminLocaleHook={() => "en"} useSession={() => session} />, { onCaughtError: () => {} });

  const main = within(container.querySelector("#main-content") as HTMLElement);
  const recovery = await main.findByRole("alert");
  expect(recovery).toHaveTextContent(/This admin panel could not open\. Reference ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}/);
  const [reference] = recovery.textContent!.match(/ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}/)!;
  expect(incidentRecords({ calls: local.mock.calls })).toEqual([expect.objectContaining({
    level: "error", message: expect.stringContaining(reference),
    meta: expect.objectContaining({ errorId: reference, step: "admin.panel.render" }),
  })]);
  expect(within(recovery).getByText("Reload this page", { selector: "a[href]" })).toHaveAttribute("href", "");
  expect(within(recovery).queryByRole("button", { name: "Try again" })).toBeNull();

  fireEvent.click(screen.getByRole("link", { name: "Pages" }));
  expect(await main.findByRole("heading", { name: "Pages panel ready" })).toBeVisible();
  expect(main.queryByText(/This admin panel could not open/)).toBeNull();
});

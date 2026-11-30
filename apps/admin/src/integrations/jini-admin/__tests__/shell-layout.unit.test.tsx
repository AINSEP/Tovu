// @vitest-environment jsdom
import { createContext, useContext, useEffect, useState } from "react";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { AdminShell, type AdminShellPanel } from "@jini-ai/admin/react/shell";
import { Menu } from "@jini-ai/ui-kit/react";
import { createDomPageDriver } from "@jini-ai/agentic/dom";
import { render } from "@/__tests__/render-with-jini-kits";
import { createTovuShellLayout, type TovuShellLayoutInput } from "../shell-layout";

afterEach(cleanup);

const Scope = createContext("outside");
function ReadScope({ label }: { label: string }) {
  return <p>{label}: {useContext(Scope)}</p>;
}

const panels: readonly AdminShellPanel[] = [
  { id: "dashboard", description: "Overview", render: () => { throw new Error("Host content must own screen dispatch"); } },
  { id: "widgets", description: "Widgets", routes: [{ pattern: "/regions/:key", view: "region", agentPageId: "widget-regions" }], render: () => null },
  { id: "roles", description: "Roles", permissions: ["role.manage"], render: () => null },
];

function input(overrides: Partial<TovuShellLayoutInput> = {}): TovuShellLayoutInput {
  return {
    panels, route: { shellPath: "/" },
    user: { id: "owner", username: "owner" }, permissions: ["*"], logout: async () => {},
    drawer: { open: false, setOpen: () => {} }, locale: "en", className: "jini-admin-layout host-layout",
    contentEl: null, mainRef: () => {}, content: <ReadScope label="page" />,
    sidebar: <nav id="admin-sidebar">Host split sidebar</nav>, beforeMain: <ReadScope label="before" />,
    afterMain: <ReadScope label="after" />, assistant: <ReadScope label="assistant" />,
    overlays: <ReadScope label="overlay" />,
    frame: ({ children }) => <Scope.Provider value="host">{children}</Scope.Provider>,
    ...overrides,
  };
}

it("uses Jini layout, stable ids and the page ref while sharing the host frame with every slot", () => {
  const ref = vi.fn();
  const { container } = render(<AdminShell {...createTovuShellLayout(input({ mainRef: ref }))} />);
  const main = screen.getByRole("main");
  expect(main).toHaveAttribute("id", "main-content");
  expect(main).toHaveAttribute("tabindex", "-1");
  expect(main).toHaveAttribute("data-agent-page", "dashboard");
  expect(ref).toHaveBeenCalledWith(main);
  expect(screen.getByRole("link", { name: "Skip to content" })).toHaveAttribute("href", "#main-content");
  expect(screen.getByRole("button", { name: "Open navigation" })).toHaveAttribute("aria-controls", "admin-sidebar");
  expect(container.querySelectorAll(".jini-admin-layout")).toHaveLength(1);
  expect(container.querySelector(".jini-admin-main-col")).toContainElement(main);
  expect(container.firstElementChild).toHaveClass("host-layout");
  for (const label of ["page", "before", "after", "assistant", "overlay"]) expect(screen.getByText(`${label}: host`)).toBeVisible();
});

it("keeps host-dispatched refusal content and the denied panel identity for a direct URL", () => {
  render(<AdminShell {...createTovuShellLayout(input({ route: { shellPath: "/roles" }, permissions: [], content: <p>Host no access</p> }))} />);
  expect(screen.getByRole("main")).toHaveAttribute("data-agent-page", "roles");
  expect(screen.getByText("Host no access")).toBeVisible();
});

it.each([
  [{ shellPath: "/widgets/regions/footer" }, "widget-regions"],
  [{ shellPath: "/retired", unknownSectionId: "retired" }, "retired"],
  [{ shellPath: "/typo" }, "dashboard"],
] as const)("retains host route identity for %j", (route, page) => {
  render(<AdminShell {...createTovuShellLayout(input({ route }))} />);
  expect(screen.getByRole("main")).toHaveAttribute("data-agent-page", page);
  expect(screen.getByText("page: host")).toBeVisible();
});

function DrawerHarness() {
  const [open, setOpen] = useState(false);
  return <AdminShell {...createTovuShellLayout(input({ drawer: { open, setOpen }, locale: "de" }))} />;
}

it("shares the host drawer with the translated topbar and keyboard-operable backdrop", async () => {
  const user = userEvent.setup();
  const { container } = render(<DrawerHarness />);
  fireEvent.click(screen.getByRole("button", { name: "Navigation öffnen" }));
  const backdrop = container.querySelector(".jini-admin-sidebar-backdrop");
  expect(backdrop).toHaveAttribute("type", "button");
  expect(backdrop).toHaveAccessibleName("Navigation schließen");
  expect(screen.getAllByRole("button", { name: "Navigation schließen" })[0]).toHaveAttribute("aria-expanded", "true");
  (backdrop as HTMLButtonElement).focus();
  await user.keyboard("{Enter}");
  expect(screen.getByRole("button", { name: "Navigation öffnen" })).toHaveAttribute("aria-expanded", "false");
  expect(container.querySelector(".jini-admin-sidebar-backdrop")).toBeNull();
});

function PersistentAssistant({ lifecycle }: { lifecycle: { mounted: number; unmounted: number } }) {
  useEffect(() => { lifecycle.mounted++; return () => { lifecycle.unmounted++; }; }, [lifecycle]);
  return <ReadScope label="persistent assistant" />;
}

it("does not repaint host theme or remount the assistant when route, permissions or drawer change", () => {
  const lifecycle = { mounted: 0, unmounted: 0 };
  const root = document.documentElement;
  const before = ["data-admin-theme", "data-color-scheme", "data-theme"].map((name) => [name, root.getAttribute(name)] as const);
  root.setAttribute("data-admin-theme", "glass"); root.setAttribute("data-color-scheme", "dark"); root.setAttribute("data-theme", "dark");
  try {
    const assistant = <PersistentAssistant lifecycle={lifecycle} />;
    const view = render(<AdminShell {...createTovuShellLayout(input({ assistant }))} />);
    view.rerender(<AdminShell {...createTovuShellLayout(input({ assistant, route: { shellPath: "/roles" }, permissions: [], drawer: { open: true, setOpen: () => {} } }))} />);
    expect(lifecycle).toEqual({ mounted: 1, unmounted: 0 });
    expect(root).toHaveAttribute("data-admin-theme", "glass");
    expect(root).toHaveAttribute("data-color-scheme", "dark");
    expect(root).toHaveAttribute("data-theme", "dark");
    view.unmount(); expect(lifecycle.unmounted).toBe(1);
  } finally {
    for (const [name, value] of before) { if (value === null) root.removeAttribute(name); else root.setAttribute(name, value); }
  }
});

function PageRootHarness() {
  const [contentEl, mainRef] = useState<HTMLElement | null>(null);
  const content = <Menu agentHandle="host-actions" label="Host actions" items={[{ id: "choose", label: "Choose page action", onPress() {} }]} />;
  return <AdminShell {...createTovuShellLayout(input({ contentEl, mainRef, content,
    route: { shellPath: "/widgets/regions/footer" }, assistant: <button data-agent-element="chat-send">Send chat</button>,
  }))} />;
}

it("keeps kit menu portals in the real page-control root and assistant controls outside it", async () => {
  render(<PageRootHarness />);
  const root = screen.getByRole("main");
  const driver = createDomPageDriver({ root, pages: {} });
  await act(async () => { await driver.click({ handle: "host-actions" }); });
  const option = screen.getByRole("menuitem", { name: "Choose page action" });
  expect(root).toContainElement(option);
  const handle = option.getAttribute("data-agent-element")!;
  expect((await driver.findElements({}, { query: handle }))[0]).toMatchObject({ handle, page: "widget-regions" });
  await expect(driver.click({ handle: "chat-send" })).rejects.toThrow(/no element/);
});

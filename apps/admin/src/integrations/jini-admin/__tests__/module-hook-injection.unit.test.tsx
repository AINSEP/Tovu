import { render, screen } from "@testing-library/react";
import { expect, expectTypeOf, it, vi } from "vitest";
import type { UseAdminLocaleHook } from "@jini-ai/admin/react/kit";
import { AdminModulesProvider } from "../AdminModulesProvider";
import { ModulePanel } from "../ModulePanel";
import { SecurityModulePanel } from "../security-module.hooks";
import type { useAdminModules, useModulePanel, useModuleProviderContent } from "../modules.hooks";

/** @file Module wrappers require their callers to bind every custom hook. */

const useAdminLocaleHook: UseAdminLocaleHook = () => "en";

it("module wrappers require their custom hooks as props", () => {
  expectTypeOf<Pick<Parameters<typeof ModulePanel>[0], "useModulePanelHook">>().toEqualTypeOf<{
    useModulePanelHook: typeof useModulePanel;
  }>();
  expectTypeOf<Pick<Parameters<typeof AdminModulesProvider>[0], "useAdminModulesHook" | "useModuleProviderContentHook">>().toEqualTypeOf<{
    useAdminModulesHook: typeof useAdminModules;
    useModuleProviderContentHook: typeof useModuleProviderContent;
  }>();
  expectTypeOf<Pick<Parameters<typeof SecurityModulePanel>[0], "useModulePanelHook">>().toEqualTypeOf<{
    useModulePanelHook: typeof useModulePanel;
  }>();
});

it("SecurityModulePanel renders the injected module hook content with the requested tab", () => {
  const useModulePanelHook = vi.fn<typeof useModulePanel>(() => ({ content: <p>Injected security content</p> }));
  render(<SecurityModulePanel tabId="site-key" useAdminLocaleHook={useAdminLocaleHook} useModulePanelHook={useModulePanelHook} />);
  expect(screen.getByText("Injected security content")).toBeInTheDocument();
  expect(useModulePanelHook).toHaveBeenCalledExactlyOnceWith({
    moduleId: "security", pageId: "secrets",
    route: { view: null, params: {}, query: new URLSearchParams({ tab: "site-key" }) },
  }, { loadingContent: expect.objectContaining({ props: { useAdminLocaleHook } }) });
});

it("SecurityModulePanel passes an empty query and a translated fallback to its injected hook", () => {
  const useModulePanelHook = vi.fn<typeof useModulePanel>((_required, optional = {}) => ({ content: optional.loadingContent }));
  const useLocale = vi.fn<UseAdminLocaleHook>(() => "es");
  render(<SecurityModulePanel useAdminLocaleHook={useLocale} useModulePanelHook={useModulePanelHook} />);
  expect(screen.getByRole("status").textContent).toBe("Loading credentials…");
  expect(useLocale).toHaveBeenCalledWith({}, {});
  expect(useModulePanelHook.mock.calls[0]?.[0].route.query.toString()).toBe("");
});

it("ModulePanel renders the content returned by the injected useModulePanelHook", () => {
  const useModulePanelHook = vi.fn(() => ({ content: <p>Injected module content</p> }));
  const route = { query: new URLSearchParams() } as Parameters<typeof ModulePanel>[0]["route"];
  render(<ModulePanel moduleId="media" pageId="library" route={route} useModulePanelHook={useModulePanelHook} />);
  expect(screen.getByText("Injected module content")).toBeInTheDocument();
  expect(useModulePanelHook).toHaveBeenCalledWith(expect.objectContaining({ moduleId: "media", pageId: "library" }));
});

it("AdminModulesProvider renders the content returned by the injected hooks", () => {
  const runtime = { marker: "runtime" };
  const useAdminModulesHook = vi.fn(() => runtime as unknown as ReturnType<typeof import("../modules.hooks").useAdminModules>);
  const useModuleProviderContentHook = vi.fn(({ children }: { children: React.ReactNode }) => <section aria-label="injected provider">{children}</section>);
  render(
    <AdminModulesProvider permissions={["read"]} useAdminLocaleHook={useAdminLocaleHook} useAdminModulesHook={useAdminModulesHook} useModuleProviderContentHook={useModuleProviderContentHook}>
      <p>child content</p>
    </AdminModulesProvider>,
  );
  expect(screen.getByRole("region", { name: "injected provider" })).toContainElement(screen.getByText("child content"));
  expect(useAdminModulesHook).toHaveBeenCalledWith(expect.objectContaining({ permissions: ["read"], useAdminLocaleHook }));
});

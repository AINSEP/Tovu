import { Suspense, type ComponentType } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

// These secondary screens have route-manifest assertions, but those only construct React
// elements. Render the real lazy exports to verify the deferred import and named selection.
const screens = [
  { page: "MenuEditor", path: "../../features/menus", exports: ["Menus", "MenuEditor"], selected: "MenuEditor" },
  { page: "CollectionEntries", path: "../../features/collections", exports: ["Collections", "CollectionEntries"], selected: "CollectionEntries" },
  { page: "AgentPlugins", path: "../../features/plugins/AgentPlugins", exports: ["AgentPlugins"], selected: "AgentPlugins" },
  { page: "EmailTemplateEditor", path: "../../features/email/email-panel", exports: ["EmailPanel", "EmailTemplateEditorPanel"], selected: "EmailTemplateEditorPanel" },
  { page: "Storage", path: "../../features/storage/Storage", exports: ["Storage"], selected: "Storage" },
  { page: "Routines", path: "../../features/routines", exports: ["Routines"], selected: "Routines" },
] as const;

it.each(screens)("defers $page until render and selects its owning screen export", async ({ page, path, exports, selected }) => {
  vi.resetModules();
  const evaluated = vi.fn();
  // Only the feature boundary is replaced. panel-pages.ts and React's lazy loader stay real;
  // sibling exports have distinct output so selecting a list instead of its editor fails.
  vi.doMock(path, () => {
    evaluated();
    return Object.fromEntries(exports.map(name => [name,
      ({ requestId }: { requestId: string }) => <p>{`Loaded ${name}: ${requestId}`}</p>,
    ]));
  });
  try {
    const pages = await import("../../panel-pages");
    expect(evaluated).not.toHaveBeenCalled();
    const Page = pages[page] as unknown as ComponentType<{ requestId: string }>;
    const view = render(<Suspense fallback={<p role="status">Opening screen…</p>}><Page requestId="request-7" /></Suspense>);

    expect(await screen.findByText(`Loaded ${selected}: request-7`)).toBeVisible();
    expect(evaluated).toHaveBeenCalledTimes(1);
    view.rerender(<Suspense fallback={<p role="status">Opening screen…</p>}><Page requestId="request-8" /></Suspense>);
    expect(screen.getByText(`Loaded ${selected}: request-8`)).toBeVisible();
    expect(evaluated).toHaveBeenCalledTimes(1);
  } finally {
    cleanup();
    vi.doUnmock(path);
    vi.resetModules();
  }
}, 30_000);

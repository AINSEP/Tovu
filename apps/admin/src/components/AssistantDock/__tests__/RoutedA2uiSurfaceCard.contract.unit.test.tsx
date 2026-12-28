import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { render } from "@/__tests__/chat-surfaces-render";
import type { Clock } from "@jini-ai/core/primitives";
import { afterEach, expect, it, vi } from "vitest";
import { createLabCatalog } from "@jini-ai/protocol/a2ui";

import type { ComponentProps } from "react";
import { RoutedA2uiSurfaceCard as JiniRoutedA2uiSurfaceCard } from "@jini-ai/chat/react/components/RoutedA2uiSurfaceCard";
import { routedA2uiCardBindings } from "../hooks/use-dock-renderer-registry.hooks";

/** The Jini card with the dock's real host binding, as `use-dock-renderer-registry.hooks.ts` mounts it. */
function RoutedA2uiSurfaceCard(props: Omit<ComponentProps<typeof JiniRoutedA2uiSurfaceCard>, keyof typeof routedA2uiCardBindings>) {
  return <JiniRoutedA2uiSurfaceCard {...props} {...routedA2uiCardBindings} />;
}
import { resetPlaygroundRenderTargetBus, setPlaygroundRenderTarget } from "@jini-ai/admin/shell/lib/playground-render-target-bus";

// A test supplies its own clock port; the system clock lives in the platform package.
const testClock: Clock = { nowMs: () => Date.now() };

/**
 * Absence on one side of the portal only means something while the selector still matches the
 * table on the other side; a retired class left behind here would otherwise pass vacuously.
 */
function expectLiveSelectorAbsentFrom(root: ParentNode, selector: string) {
  expect(document.querySelector(selector)).not.toBeNull();
  expect(root.querySelector(selector)).toBeNull();
}

afterEach(() => {
  cleanup();
  resetPlaygroundRenderTargetBus();
});

function renderImageCard(url: string) {
  return render(<RoutedA2uiSurfaceCard
    name="a2ui" clock={testClock} runId="run-image" runStreaming={false} runSucceeded={true}
    events={[{
      version: "v1.0",
      createSurface: {
        surfaceId: "surface-image", catalogId: createLabCatalog({}).catalogId,
        components: [{ id: "root", component: "Image", url, description: "Generated image" }],
      },
    }]}
  />);
}

it("shows a site media image from a valid assistant surface in the transcript", async () => {
  const url = "/m/generated-image/public.v1/image.webp";
  renderImageCard(url);
  expect(await screen.findByRole("img", { name: "Generated image" })).toHaveAttribute("src", url);
});

it.each(["https://other.example/m/image/public.v1/image.webp", "/api/admin/v1/settings"])(
  "keeps %s outside the site media binding",
  async (url) => {
    const { container } = renderImageCard(url);
    await waitFor(() => expect(container.querySelector('[data-a2ui-status="image-refused"]')).toBeInTheDocument());
    expect(screen.queryByRole("img", { name: "Generated image" })).not.toBeInTheDocument();
  },
);

it.each(["shadcn", "native"])("renders the real %s table with its styling frame on canvas and inline", async (provider) => {
  const target = document.createElement("div");
  document.body.appendChild(target);
  setPlaygroundRenderTarget({ node: target });
  try {
    const { container } = render(<RoutedA2uiSurfaceCard
      name="a2ui" clock={testClock} runId="run-table" runStreaming={false} runSucceeded={true}
      events={[{
        version: "v1.0",
        createSurface: {
          surfaceId: "surface-table", catalogId: createLabCatalog({}).catalogId,
          components: [{ id: "root", component: `${provider}.data-table`,
            columns: [{ key: "name", label: "Name" }], rows: [{ name: "Ada" }] }],
        },
      }]}
    />);
    await waitFor(() => expect(target.querySelector(".jini-ui-data-table")).toHaveTextContent("Ada"));
    expect(target.querySelector(".jini-ui-data-table-frame")).toHaveAttribute("data-table-provider", provider);
    expectLiveSelectorAbsentFrom(container, ".jini-ui-data-table");
    act(() => setPlaygroundRenderTarget({ node: null }));
    await waitFor(() => expect(container.querySelector(".jini-ui-data-table")).toHaveTextContent("Ada"));
    expectLiveSelectorAbsentFrom(target, ".jini-ui-data-table");
  } finally {
    target.remove();
  }
});

it.each(["shadcn", "native"])("the table keeps its provider marker when moved into and out of the target (%s)", async (provider) => {
  const target = document.createElement("div");
  document.body.appendChild(target);
  try {
    const { container } = render(<RoutedA2uiSurfaceCard
      name="a2ui" clock={testClock} runId="run-table-transition" runStreaming={false} runSucceeded={true}
      events={[{
        version: "v1.0",
        createSurface: {
          surfaceId: "surface-table-transition", catalogId: createLabCatalog({}).catalogId,
          components: [{ id: "root", component: `${provider}.data-table`,
            columns: [{ key: "name", label: "Name" }], rows: [{ name: "Ada" }] }],
        },
      }]}
    />);
    await waitFor(() => expect(container.querySelector(".jini-ui-data-table-frame")).toHaveAttribute("data-table-provider", provider));
    act(() => setPlaygroundRenderTarget({ node: target }));
    await waitFor(() => expect(target.querySelector(".jini-ui-data-table-frame")).toHaveAttribute("data-table-provider", provider));
    expect(target.querySelector(".jini-ui-data-table")).toHaveTextContent("Ada");
    expectLiveSelectorAbsentFrom(container, ".jini-ui-data-table-frame");
    act(() => setPlaygroundRenderTarget({ node: null }));
    await waitFor(() => expect(container.querySelector(".jini-ui-data-table-frame")).toHaveAttribute("data-table-provider", provider));
    expect(container.querySelector(".jini-ui-data-table")).toHaveTextContent("Ada");
    expectLiveSelectorAbsentFrom(target, ".jini-ui-data-table-frame");
  } finally {
    target.remove();
  }
});

it("routes a real A2uiSurfaceCard catalog refusal inline and relays its error.surfaceId exactly once", async () => {
  const target = document.createElement("div");
  document.body.appendChild(target);
  setPlaygroundRenderTarget({ node: target });
  const onAgentAction = vi.fn();
  try {
    const { container } = render(<RoutedA2uiSurfaceCard
      name="a2ui"
      clock={testClock}
      runId="run-contract"
      runStreaming={false}
      runSucceeded={true}
      onAgentAction={onAgentAction}
      events={[{
        version: "v1.0",
        createSurface: {
          surfaceId: "surface-contract",
          catalogId: createLabCatalog({}).catalogId,
          // Text's required text prop is absent: the real interpreter must refuse it.
          components: [{ id: "root", component: "Text" }],
        },
      }]}
    />);

    await waitFor(() => expect(container.querySelector(".a2ui-surface-refused")).toBeInTheDocument());
    expect(target.querySelector(".a2ui-surface-card")).not.toBeInTheDocument();
    expect(target.querySelector(".playground-drawn-surface-dismiss")).not.toBeInTheDocument();
    expect(onAgentAction).toHaveBeenCalledTimes(1);
    expect(onAgentAction).toHaveBeenCalledWith("run-contract", expect.objectContaining({
      error: expect.objectContaining({ code: "VALIDATION_FAILED", surfaceId: "surface-contract", message: expect.any(String) }),
    }));
  } finally {
    target.remove();
  }
});

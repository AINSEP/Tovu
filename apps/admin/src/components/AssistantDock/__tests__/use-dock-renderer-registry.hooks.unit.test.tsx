import { render, renderHook, screen } from "@testing-library/react";
import { isValidElement, StrictMode } from "react";
import { describe, expect, it, vi } from "vitest";
import { formatUserFacingError } from "@jini-ai/core";
import {
  getExtEventRenderer,
  registerExtEventRenderer,
  extEventSlot,
  MCP_UI_EXT_EVENT_NAME,
  MID_RUN_USER_MESSAGE_EXT_EVENT_NAME,
  MidRunUserMessage,
} from "@jini-ai/chat/react";
import { AgentFailureCard } from "@jini-ai/admin/shell/components/AssistantDock/AgentFailureCard";
import { useAgentFailureCard } from "@jini-ai/admin/shell/components/AssistantDock/AgentFailureCard.hooks";
import { TOVU_ADMIN_ERROR_OPTIONS } from "@/lib/admin-error-options";
import { useT } from "@jini-ai/chat/react";
import { AGENT_FAILURE_EVENT } from "@jini-ai/admin/shell/components/AssistantDock/agent-failure";
import { useDockRendererRegistry } from "../hooks/use-dock-renderer-registry.hooks";
import { render as renderWithJiniKits } from "@/__tests__/render-with-jini-kits";
import { JINI_CORE_VERSION, TOVU_ADMIN_VERSION } from "@/lib/app-version";

/** No live AG-UI interrupt: every card keeps its own route. */
const NO_AG_UI_APPROVALS = { answersExchange: () => false, answer: async () => false };
const eventNames = [MCP_UI_EXT_EVENT_NAME, "a2ui", "slow_running", AGENT_FAILURE_EVENT, MID_RUN_USER_MESSAGE_EXT_EVENT_NAME];
const resource = (uri: string) => ({ type: "resource", resource: { uri, mimeType: "text/html", text: "<p>choice</p>" } });

describe("admin dock owned renderer lifecycle", () => {
  it("puts the app and Jini versions in a failed answer's copy block", () => {
    const { result } = renderHook(() => useDockRendererRegistry({ agUiApprovals: NO_AG_UI_APPROVALS }));
    const renderer = result.current.registry.get({ name: AGENT_FAILURE_EVENT })!;
    renderWithJiniKits(<>{renderer({ name: AGENT_FAILURE_EVENT, runStreaming: false, runSucceeded: false, runId: "failed",
      events: [{ reason: "request failed", details: "request failed" }] })}</>);

    const copied = screen.getByText("Show details").closest("details")?.querySelector("pre")?.textContent;
    expect(copied).toContain(`App version: Tovu Admin ${TOVU_ADMIN_VERSION}`);
    expect(copied).toContain(`Jini version: ${JINI_CORE_VERSION}`);
  });

  it("preserves ordinary transcript spacing and queued state in the real mid-run renderer", () => {
    const { result } = renderHook(() => useDockRendererRegistry({ agUiApprovals: NO_AG_UI_APPROVALS }));
    const renderer = result.current.registry.get({ name: MID_RUN_USER_MESSAGE_EXT_EVENT_NAME })!;
    const props = { name: MID_RUN_USER_MESSAGE_EXT_EVENT_NAME, runStreaming: true, runSucceeded: false,
      transcriptRow: true, runId: "active", events: [{ id: "steering", text: "Also update the footer.", deliveryState: "queued" }] };
    const { container, rerender } = render(<>{renderer(props)}</>);
    const bubble = container.querySelector('.jini-message-user');
    expect(bubble).not.toBeNull();
    expect(bubble).not.toHaveClass('jini-message-user--mid-run');
    expect(screen.getByText('Queued — read after the current step')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy message' })).toBeInTheDocument();
    rerender(<>{renderer({ ...props, runStreaming: false, runSucceeded: true })}</>);
    expect(screen.queryByText('Queued — read after the current step')).not.toBeInTheDocument();
    expect(screen.getByText('Also update the footer.')).toBeInTheDocument();
  });

  it("keeps renderers and slot keys isolated from compatibility globals, including on import", () => {
    // Importing the hook must not register any dock behavior before it is mounted.
    for (const name of eventNames) expect(getExtEventRenderer({ name })).toBeUndefined();
    const globalRenderer = () => null;
    const unregisterGlobals = eventNames.map(name => registerExtEventRenderer({ name, renderer: globalRenderer }));
    try {
      const dock = renderHook(() => useDockRendererRegistry({ agUiApprovals: NO_AG_UI_APPROVALS }));
      for (const name of eventNames) {
        expect(dock.result.current.registry.get({ name })).toBeTypeOf("function");
        expect(getExtEventRenderer({ name })).toBe(globalRenderer);
      }
      expect(dock.result.current.registry.slot({ name: MCP_UI_EXT_EVENT_NAME, data: resource("ui://first") })).toBe("mcp-ui:ui://first");
      expect(dock.result.current.registry.slot({ name: MCP_UI_EXT_EVENT_NAME, data: resource("ui://second") })).toBe("mcp-ui:ui://second");
      expect(extEventSlot({ name: MCP_UI_EXT_EVENT_NAME, data: resource("ui://first") })).toBe("mcp-ui");
      expect(dock.result.current.registry.slot({ name: MID_RUN_USER_MESSAGE_EXT_EVENT_NAME, data: { id: "sent-1", text: "hello" } })).toBe(`${MID_RUN_USER_MESSAGE_EXT_EVENT_NAME}:sent-1`);
      expect(dock.result.current.registry.slot({ name: MID_RUN_USER_MESSAGE_EXT_EVENT_NAME, data: { id: "sent-2", text: "again" } })).toBe(`${MID_RUN_USER_MESSAGE_EXT_EVENT_NAME}:sent-2`);
      dock.unmount();
      for (const name of eventNames) expect(getExtEventRenderer({ name })).toBe(globalRenderer);
    } finally {
      unregisterGlobals.forEach(dispose => dispose());
    }
  });

  it("keeps one registry across rerenders and independent registries for simultaneous docks", () => {
    const first = renderHook(() => useDockRendererRegistry({ agUiApprovals: NO_AG_UI_APPROVALS }));
    const second = renderHook(() => useDockRendererRegistry({ agUiApprovals: NO_AG_UI_APPROVALS }));
    const firstRegistry = first.result.current.registry;
    const secondRegistry = second.result.current.registry;
    const firstRenderer = firstRegistry.get({ name: MCP_UI_EXT_EVENT_NAME });
    expect(secondRegistry).not.toBe(firstRegistry);
    first.rerender();
    expect(first.result.current.registry).toBe(firstRegistry);
    expect(firstRegistry.get({ name: MCP_UI_EXT_EVENT_NAME })).toBe(firstRenderer);
    first.unmount();
    for (const name of eventNames) {
      expect(firstRegistry.get({ name })).toBeUndefined();
      expect(secondRegistry.get({ name })).toBeTypeOf("function");
    }
    second.unmount();
    for (const name of eventNames) expect(secondRegistry.get({ name })).toBeUndefined();
  });

  it("restores every renderer after StrictMode cleanup replay and unregisters all on unmount", () => {
    const dock = renderHook(() => useDockRendererRegistry({ agUiApprovals: NO_AG_UI_APPROVALS }), { wrapper: StrictMode });
    const registry = dock.result.current.registry;
    for (const name of eventNames) expect(registry.get({ name })).toBeTypeOf("function");
    dock.unmount();
    for (const name of eventNames) expect(registry.get({ name })).toBeUndefined();
    // Cleanup removes the slot-key registrations as well as their renderer callbacks.
    expect(registry.slot({ name: MCP_UI_EXT_EVENT_NAME, data: resource("ui://first") })).toBe("mcp-ui");
    expect(registry.slot({ name: MID_RUN_USER_MESSAGE_EXT_EVENT_NAME, data: { id: "sent-1" } })).toBe(MID_RUN_USER_MESSAGE_EXT_EVENT_NAME);
  });

  it("does not let a stale dock cleanup erase a replacement registration", () => {
    const dock = renderHook(() => useDockRendererRegistry({ agUiApprovals: NO_AG_UI_APPROVALS }));
    const registry = dock.result.current.registry;
    // A later registration may even reuse the callback, as during hot reload. Entry identity,
    // rather than callback identity, must decide which cleanup owns it.
    const renderer = registry.get({ name: "a2ui" })!;
    const unregisterReplacement = registry.register({ name: "a2ui", renderer });
    dock.unmount();
    expect(registry.get({ name: "a2ui" })).toBe(renderer);
    for (const name of eventNames.filter(name => name !== "a2ui")) expect(registry.get({ name })).toBeUndefined();
    unregisterReplacement();
    expect(registry.get({ name: "a2ui" })).toBeUndefined();
  });

  it("reuses Jini's mid-run bubble and the dock's failure card with their original props", () => {
    const { result } = renderHook(() => useDockRendererRegistry({ agUiApprovals: NO_AG_UI_APPROVALS }));
    const props = { name: "ext", events: [{ id: "sent-1", text: "hello" }], runStreaming: false, runSucceeded: true, runId: "run-1" };
    const bubble = result.current.registry.get({ name: MID_RUN_USER_MESSAGE_EXT_EVENT_NAME })!(props);
    expect(isValidElement(bubble)).toBe(true);
    if (!isValidElement<{ events: unknown[] }>(bubble)) throw new Error("mid-run renderer did not return an element");
    expect(bubble.type).toBe(MidRunUserMessage);
    expect(bubble.props.events).toBe(props.events);
    const failure = result.current.registry.get({ name: AGENT_FAILURE_EVENT })!(props);
    expect(isValidElement(failure)).toBe(true);
    if (!isValidElement<typeof props>(failure)) throw new Error("failure renderer did not return an element");
    expect(failure.type).toBe(AgentFailureCard);
    // The host binds the Jini card's required translator hook, failure hook, error formatter and redaction copy.
    expect(failure.props).toEqual({ ...props, useTHook: useT, useAgentFailureCardHook: useAgentFailureCard, formatUserFacingError, redactionOptions: TOVU_ADMIN_ERROR_OPTIONS });
  });
});

it("routes a card's in-app link to an isolated tab and refuses non-HTTPS external links", () => {
  const { result } = renderHook(() => useDockRendererRegistry({ agUiApprovals: NO_AG_UI_APPROVALS }));
  const renderer = result.current.registry.get({ name: MCP_UI_EXT_EVENT_NAME })!;
  const card = renderer({ name: MCP_UI_EXT_EVENT_NAME, runStreaming: false, runSucceeded: true, runId: "r-2", events: [resource("ui://summary")] });
  if (!isValidElement<{ onOpenLink: (url: string) => void }>(card)) throw new Error("No card renderer");
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  try {
    card.props.onOpenLink("/admin/posts?tab=recent");
    expect(open).toHaveBeenCalledExactlyOnceWith(`${window.location.origin}/admin/posts?tab=recent`, "_blank", "noopener,noreferrer");
    expect(() => card.props.onOpenLink("http://example.test/help"))
      .toThrow(/^This link is not a valid https:\/\/ address, so it was not opened\.$/);
    expect(open).toHaveBeenCalledTimes(1);
  } finally {
    open.mockRestore();
  }
});

import { EventType } from "@ag-ui/core";
import { describe, expect, it, vi } from "vitest";
import { adminAgUiDurableBinding, type AdminAgUiDurablePorts } from "../assistant-transport-ag-ui";

function durableBinding(_required: Record<string, never>, _optional = {}) {
  const ports: AdminAgUiDurablePorts = {
    followRun: vi.fn(), cancelRun: vi.fn(async () => {}), cancelPendingRun: vi.fn(async () => {}),
  };
  return adminAgUiDurableBinding({ ports });
}

function runInput({ forwardedProps = {} }: { forwardedProps?: unknown }, _optional = {}) {
  return { threadId: "segment-thread", runId: "agui:segment", state: null, messages: [], tools: [], context: [], forwardedProps };
}

function startInput(_required: Record<string, never>, _optional = {}) {
  return { history: [{ id: "user-7", role: "user" as const, content: "Continue this thread" }], signal: new AbortController().signal };
}

describe("admin durable AG-UI identity", () => {
  it.each([
    { messageId: undefined, conversationId: "conversation-7" },
    { messageId: "message-9", conversationId: undefined },
  ])("keeps a delivery-only start unchanged when prepared identity is incomplete: %j", (identity) => {
    const binding = durableBinding({});
    const wire = runInput({ forwardedProps: { frontendBindToken: "live-page" } });
    const result = binding.prepareRunInput!({ input: startInput({}), wire, launch: { contextRef: {}, ...identity } });

    expect(result).toBe(wire);
    expect(result.forwardedProps).toEqual({ frontendBindToken: "live-page" });
  });

  it.each([undefined, null, "legacy-forwarded-props"])("prepares an owned run without an agent override when forwarded props are %j", (forwardedProps) => {
    const binding = durableBinding({});
    const wire = { ...runInput({}), forwardedProps };
    const result = binding.prepareRunInput!({ input: startInput({}), wire, launch: {
      contextRef: {}, messageId: "message-9", conversationId: "conversation-7",
    } });

    expect(result).toEqual({ ...wire, forwardedProps: {
      durableRun: { conversationId: "conversation-7", assistantMessageId: "message-9", launch: {} },
    } });
    expect(wire.forwardedProps).toBe(forwardedProps);
  });

  it("preserves page binding fields while the prepared selection replaces a stale wire agent", () => {
    const binding = durableBinding({});
    const wire = runInput({ forwardedProps: { frontendBindToken: "page-7", agentId: "stale-agent" } });
    const result = binding.prepareRunInput!({ input: startInput({}), wire, launch: {
      contextRef: {}, agentId: "selected-agent", messageId: "message-9", conversationId: "conversation-7",
    } });

    expect(result.forwardedProps).toEqual({ frontendBindToken: "page-7", agentId: "selected-agent",
      durableRun: { conversationId: "conversation-7", assistantMessageId: "message-9", launch: {} },
    });
    expect(wire.forwardedProps).toEqual({ frontendBindToken: "page-7", agentId: "stale-agent" });
  });

  it.each([
    undefined, null, {}, { durableRun: {} },
    { durableRun: { conversationId: 7, assistantMessageId: "message-9" } },
    { durableRun: { conversationId: "conversation-7", assistantMessageId: 9 } },
  ])("does not adopt a canonical run without both string identity fields: %j", (forwardedProps) => {
    const binding = durableBinding({});
    expect(binding.readAcceptedRun!({
      event: { type: EventType.RUN_STARTED, threadId: "server-thread", runId: "canonical-run" },
      input: { ...runInput({}), forwardedProps },
    })).toBeUndefined();
  });

  it("keeps a segment-only RUN_STARTED delivery-only even when prepared identity exists", () => {
    const binding = durableBinding({});
    expect(binding.readAcceptedRun!({
      event: { type: EventType.RUN_STARTED, threadId: "server-thread", runId: "agui:segment" },
      input: runInput({ forwardedProps: { durableRun: { conversationId: "conversation-7", assistantMessageId: "message-9" } } }),
    })).toBeUndefined();
  });

  it("takes the canonical run and thread from the server while retaining the prepared message id", () => {
    const binding = durableBinding({});
    expect(binding.readAcceptedRun!({
      event: { type: EventType.RUN_STARTED, threadId: "server-thread", runId: "canonical-run" },
      input: runInput({ forwardedProps: { durableRun: { conversationId: "conversation-7", assistantMessageId: "message-9" } } }),
    })).toEqual({ runId: "canonical-run", conversationId: "server-thread", messageId: "message-9" });
  });
});

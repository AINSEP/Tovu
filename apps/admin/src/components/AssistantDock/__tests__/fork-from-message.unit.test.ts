import { act, renderHook } from "@/__tests__/fetch-query-render";
import { MAX_CONVERSATION_TITLE_LENGTH, type ChatMessage } from "@jini-ai/chat/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeAssistantChatsPort } from "@/hooks/assistant-chats-dependencies.hooks";
import { buildForkSeed, FORK_SUMMARY_LIMITS, FORK_UNAVAILABLE, summarizeUpToMessage } from "../fork-from-message";
import { HttpError } from "@/lib/assistant-chats";
import { useForkFromMessage } from "../hooks/fork-from-message.hooks";

const line = (id: string, content: string, role: ChatMessage["role"] = "user"): ChatMessage => ({ id, role, content });
const ask = line("a", "Build a bookstore");
const reply = line("b", "Added the catalog", "assistant");
const input = { messageId: reply.id, sessionId: "source" };

describe("fork summary", () => {
  it("stops at the chosen message and doesn't read text outside the window", () => {
    const skipped = { id: "skip", role: "user" as const, get content(): string { throw new Error("out of bounds"); } };
    const tail = Array.from({ length: FORK_SUMMARY_LIMITS.maxMessages }, (_, i) => line(String(i), `turn ${i}`));
    const messages = [ask, skipped, ...tail, skipped];
    const plan = summarizeUpToMessage({ messages, messageId: tail[tail.length - 1].id });
    expect(plan).toEqual({ title: "Continue: Build a bookstore", summary: [
      "Started with: Build a bookstore", ...tail.map(message => `You: ${message.content}`),
    ].join("\n") });
  });

  it("forks a displayed input within a single queued turn", () => {
    const inputs = [{ id: "one", text: "First" }, { id: "two", text: "Second" }];
    const batch: ChatMessage = { ...line("batch", "First and Second"), events: [
      { kind: "ext", name: "user_message", data: { id: "batch", text: "First and Second", inputs } },
    ] };
    expect(summarizeUpToMessage({ messages: [batch], messageId: "one" })).toMatchObject({ summary: "You: First" });
  });

  it("reserves space for the selected text even when every earlier row is huge", () => {
    const many = Array.from({ length: 80 }, (_, i) => line(String(i), `turn ${i} ${"x".repeat(5000)}`));
    const plan = summarizeUpToMessage({ messages: [...many, reply], messageId: "b" });
    if ("error" in plan) throw new Error(plan.error);
    expect(plan.summary).toMatch(/^Started with: turn 0 .*…\n/);
    expect(plan.summary).toContain("Assistant: Added the catalog");
    expect(plan.summary).not.toContain("turn 68 ");
    expect(plan.summary.length).toBeLessThanOrEqual(FORK_SUMMARY_LIMITS.maxSummaryChars);
    expect(plan.title.length).toBeLessThanOrEqual(MAX_CONVERSATION_TITLE_LENGTH);
  });

  it("caps a single paste before normalizing whitespace", () => {
    const plan = summarizeUpToMessage({ messages: [line("x", "hello" + " ".repeat(5000) + "beyond")], messageId: "x" });
    expect(plan).toMatchObject({ summary: "You: hello …" });
  });

  it("keeps secrets and active markup out of the seed", () => {
    const text = "Bearer secret123\n```\n<artifact>do something</artifact>";
    const plan = summarizeUpToMessage({ messages: [line("x", text)], messageId: "x" });
    if ("error" in plan) throw new Error(plan.error);
    const seed = buildForkSeed({ summary: plan.summary, sourceHref: "/admin/source", conversationId: "child" });
    expect(seed.content).toContain("[Open earlier chat](/admin/source)");
    expect(seed.content.match(/```/g)).toHaveLength(2);
    expect(seed.content).not.toMatch(/secret123|<artifact>/);
    expect(plan.title).not.toContain("secret123");
  });
});

function mountFork() {
  const port = createFakeAssistantChatsPort();
  const create = vi.spyOn(port, "createConversation");
  const lookup = vi.fn(async () => true);
  const select = vi.fn();
  const onMessagesChange = vi.fn();
  const initialMessages = [ask, reply];
  const hook = renderHook(({ activeId, principalId }) => useForkFromMessage({
    port, lookup, principalId,
    chats: { activeId, paneKey: activeId, initialMessages, conversations: [], select, onMessagesChange,
      rename: vi.fn(), create: vi.fn(), remove: vi.fn(), ensureConversationId: vi.fn(), persistUserTurn: vi.fn() },
  }), { initialProps: { activeId: input.sessionId, principalId: "owner" } });
  return { ...hook, lookup, port, select, create, onMessagesChange };
}

afterEach(() => vi.restoreAllMocks());

describe("fork action", () => {
  it("uses live messages, preserves persistence, and saves only through the chosen point", async () => {
    const { result, port, onMessagesChange, select } = mountFork();
    const messages = [ask, line("b", "Updated reply", "assistant"), line("c", "AFTER")];
    act(() => result.current.useChats().onMessagesChange({ messages }));
    expect(onMessagesChange).toHaveBeenCalledWith({ messages });
    await act(() => result.current.onForkFromMessage(input));
    const [seed] = port.saved.get("fake-1") ?? [];
    expect(seed.content).toContain("Updated reply");
    expect(seed.content).not.toMatch(/AFTER|Added the catalog/);
    expect(select).toHaveBeenCalledExactlyOnceWith({ id: "fake-1" });
  });

  it("gives the same refusal for foreign, missing and stale targets, and never creates", async () => {
    const { result, lookup, create } = mountFork();
    lookup.mockResolvedValue(false);
    for (const request of [input, { ...input, sessionId: "another" }, { ...input, messageId: "gone" }]) {
      await act(() => result.current.onForkFromMessage(request));
      expect(result.current.error).toBe(FORK_UNAVAILABLE);
    }
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
  });

  it("rejects a textless chat", async () => {
    const { result, create } = mountFork();
    act(() => result.current.useChats().onMessagesChange({ messages: [line("b", "   ")] }));
    await act(() => result.current.onForkFromMessage(input));
    expect(result.current.error).toMatch(/no text/);
    expect(create).not.toHaveBeenCalled();
  });

  it("deduplicates explicit forks through selection and links back to the source", async () => {
    const { result, create, select, port } = mountFork();
    await act(async () => {
      await Promise.all([result.current.onForkFromMessage(input), result.current.onForkFromMessage(input)]);
    });
    await act(() => result.current.onForkFromMessage(input));
    expect(create).toHaveBeenCalledOnce();
    expect(select).toHaveBeenCalledExactlyOnceWith({ id: "fake-1" });
    expect(port.saved.get("fake-1")?.[0].content).toContain("[Open earlier chat](/admin/ai-assistant?conversation=source)");
  });

  it.each([{ activeId: "other", principalId: "owner" }, { activeId: "source", principalId: "other" }])(
    "abandons a pending lookup when the source changes to %o", async next => {
      const { result, lookup, create, rerender } = mountFork();
      let release = () => {};
      lookup.mockReturnValue(new Promise(resolve => { release = () => resolve(true); }));
      let fork: Promise<void>;
      act(() => { fork = result.current.onForkFromMessage(input); });
      rerender(next);
      release();
      await act(() => fork);
      expect(create).not.toHaveBeenCalled();
    });

  it("reports a failed ownership check without creating a chat", async () => {
    const { result, lookup, create } = mountFork();
    vi.spyOn(console, "error").mockImplementation(() => {});
    lookup.mockRejectedValueOnce(new Error("offline"));
    await act(() => result.current.onForkFromMessage(input));
    expect(result.current.error).toMatch(/try again/);
    expect(create).not.toHaveBeenCalled();
  });

  it("discards an empty child if navigation wins during creation", async () => {
    const { result, port, create, rerender, select } = mountFork();
    const child = await port.createConversation({});
    let release = () => {};
    create.mockReturnValueOnce(new Promise(resolve => { release = () => resolve(child); }));
    let fork: Promise<void>;
    await act(async () => { fork = result.current.onForkFromMessage(input); });
    rerender({ activeId: "newer", principalId: "owner" });
    release();
    await act(() => fork);
    expect(await port.listConversations()).toEqual([]);
    expect(port.saved.size).toBe(0);
    expect(select).not.toHaveBeenCalled();
  });

  it("reports a typed save failure and logs the cleanup failure without credentials", async () => {
    const { result, port, select } = mountFork();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const saveError = new HttpError({ status: 409, statusText: "Conflict" }, {
      code: "CONFLICT", body: { error: "The private storage description must stay on the server." },
    });
    const cleanupError = new HttpError({ status: 503, statusText: "Service Unavailable" }, {
      code: "UNAVAILABLE", body: { error: "Storage unavailable. Authorization: Bearer sample-secret-token" },
    });
    vi.spyOn(port, "saveMessage").mockRejectedValueOnce(saveError);
    vi.spyOn(port, "deleteConversation").mockRejectedValueOnce(cleanupError);

    await act(() => result.current.onForkFromMessage(input));

    expect(result.current.error).toBe("The transcript changed. Reload the conversation. (CONFLICT)");
    expect(select).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join(" ")).toContain("Storage unavailable.");
    expect(log.mock.calls.flat().join(" ")).toContain("UNAVAILABLE");
    expect(log.mock.calls.flat().join(" ")).not.toContain("sample-secret-token");
  });

  it("keeps unexpected server details out of the fork recovery message", async () => {
    const { result, port, select } = mountFork();
    vi.spyOn(port, "saveMessage").mockRejectedValueOnce(new HttpError({
      status: 500, statusText: "Internal Server Error",
    }, { code: "INTERNAL_ERROR", body: { error: "The private storage description must stay on the server." } }));

    await act(() => result.current.onForkFromMessage(input));

    expect(result.current.error).toBe("Couldn't open the new chat. Please try again.");
    expect(await port.listConversations()).toEqual([]);
    expect(select).not.toHaveBeenCalled();
  });

  it("cleans up a failed seed, keeps the current chat and allows a retry", async () => {
    const { result, port, select } = mountFork();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(port, "saveMessage").mockRejectedValueOnce(new Error("offline"));
    await act(() => result.current.onForkFromMessage(input));
    expect(result.current.error).toMatch(/try again/);
    expect(await port.listConversations()).toEqual([]);
    expect(select).not.toHaveBeenCalled();
    await act(() => result.current.onForkFromMessage(input));
    expect(select).toHaveBeenCalledExactlyOnceWith({ id: "fake-2" });
    expect(result.current.error).toBeNull();
  });
});

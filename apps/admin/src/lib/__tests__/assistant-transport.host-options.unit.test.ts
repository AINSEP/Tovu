import { afterEach, describe, expect, test, vi } from "vitest";

import type { ChatMessage, ChatTransport, RunHandlers, StartRunInput } from "@jini-ai/chat/core";
import type { ExecutionConfig } from "@jini-ai/core/contracts/execution";

import { createTovuAssistantTransport } from "../assistant-transport";
import { adminLogger } from "../shell-collaborators";
import { createStreamActivity } from "@jini-ai/admin/shell/lib/stream-activity";
import { createLocalCliTransport, flushMicrotasks } from "./assistant-transport.test-helpers";

/**
 * @file Pins how `createTovuAssistantTransport` hands the dock's host callbacks to Jini's transport
 * factory, and the module-level ports Jini calls back into (`acceptRun`'s pending-turn cancel and
 * `projectInput`'s selected-skill guidance).
 *
 * Jini invokes each host port as `port({}, {})`. Tovu's callbacks are zero-argument (or, for
 * `persistUserTurn`, positional), so the adapter must call them with exactly the arguments their own
 * signatures declare, and must re-read the option on every call rather than capture it once.
 */

type CreateTransport = NonNullable<NonNullable<Parameters<typeof createTovuAssistantTransport>[1]>["createTransport"]>;
type JiniHostOptions = NonNullable<Parameters<CreateTransport>[0]["options"]>;

const STUB_TRANSPORT: ChatTransport = {
  startRun: async () => ({ runId: "stub" }),
  reattachRun: async () => {},
  fetchRunStatus: async () => null,
  stopRun: async () => {},
};

/** Builds the transport with a capturing factory and returns the host options Jini received. */
function jiniOptionsFor(options: Parameters<typeof createTovuAssistantTransport>[0]): JiniHostOptions {
  let captured: JiniHostOptions | undefined;
  const createTransport: CreateTransport = ({ options: received }) => {
    captured = received;
    return STUB_TRANSPORT;
  };
  createTovuAssistantTransport(options, { createTransport, activity: createStreamActivity({}) });
  return captured!;
}

const NO_OP_HANDLERS: RunHandlers = { onEvent: () => {}, onError: () => {}, onDone: () => {} };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("host callback forwarding", () => {
  test("forwards no callback at all when the dock wires none", () => {
    expect(jiniOptionsFor({})).toStrictEqual({
      getExecutionConfig: undefined,
      getAgUiEnabled: undefined,
      getResumeCapableAgentIds: undefined,
      ensureConversationId: undefined,
      persistUserTurn: undefined,
    });
  });

  test("getExecutionConfig is called with no arguments and its value returned", () => {
    const config = { mode: "local-cli" } as ExecutionConfig;
    const getExecutionConfig = vi.fn((..._args: unknown[]) => config);
    expect(jiniOptionsFor({ getExecutionConfig }).getExecutionConfig!({}, {})).toBe(config);
    expect(getExecutionConfig).toHaveBeenCalledWith();
  });

  test("getAgUiEnabled is called with no arguments and its value returned", () => {
    const getAgUiEnabled = vi.fn((..._args: unknown[]) => true);
    expect(jiniOptionsFor({ getAgUiEnabled }).getAgUiEnabled!({}, {})).toBe(true);
    expect(getAgUiEnabled).toHaveBeenCalledWith();
  });

  test("getResumeCapableAgentIds is called with no arguments and its value returned", () => {
    const ids = new Set(["claude"]);
    const getResumeCapableAgentIds = vi.fn((..._args: unknown[]) => ids);
    expect(jiniOptionsFor({ getResumeCapableAgentIds }).getResumeCapableAgentIds!({}, {})).toBe(ids);
    expect(getResumeCapableAgentIds).toHaveBeenCalledWith();
  });

  test("ensureConversationId is called with no arguments and its promise returned", async () => {
    const ensureConversationId = vi.fn(async (..._args: unknown[]) => "conv-1");
    await expect(jiniOptionsFor({ ensureConversationId }).ensureConversationId!({}, {})).resolves.toBe("conv-1");
    expect(ensureConversationId).toHaveBeenCalledWith();
  });

  test("persistUserTurn receives Jini's object argument as positional (conversationId, message)", async () => {
    const message: ChatMessage = { id: "u1", role: "user", content: "hello" };
    const persistUserTurn = vi.fn(async (..._args: unknown[]) => {});
    await jiniOptionsFor({ persistUserTurn }).persistUserTurn!({ conversationId: "conv-1", message }, {});
    expect(persistUserTurn).toHaveBeenCalledWith("conv-1", message);
  });

  test("each forwarded callback re-reads the option on every call instead of capturing it once", () => {
    const options = { getAgUiEnabled: () => false };
    const forwarded = jiniOptionsFor(options);
    options.getAgUiEnabled = () => true;
    expect(forwarded.getAgUiEnabled!({}, {})).toBe(true);
  });
});

function stubPendingRunAcceptance() {
  const detach = new AbortController();
  let acceptRun!: () => void;
  const acceptance = new Promise<Response>((resolve) => {
    acceptRun = () => {
      // Keep the accepted run from opening an unrelated stream in these tests.
      detach.abort();
      resolve(Response.json({ run: { id: "run-1" } }));
    };
  });
  const fetchMock = vi.fn((url: RequestInfo | URL, _init?: RequestInit) =>
    url === "/api/runs" ? acceptance : Promise.resolve(new Response(null, { status: 204 })),
  );
  vi.stubGlobal("fetch", fetchMock);
  return { acceptRun, fetchMock, signal: detach.signal };
}

async function expectPendingStop({ startOptions, cancelBody }: {
  startOptions: Pick<StartRunInput, "context"> & { assistantMessageId: string };
  cancelBody: { messageId: string; conversationId?: string };
}, _optional = {}): Promise<void> {
  const { acceptRun, fetchMock, signal } = stubPendingRunAcceptance();
  const cancel = new AbortController();
  const started = createLocalCliTransport().startRun({
    history: [{ id: "u1", role: "user", content: "hi" }],
    agentId: "claude",
    signal,
    cancelSignal: cancel.signal,
    ...startOptions,
  }, NO_OP_HANDLERS);
  try {
    await flushMicrotasks();
    expect(fetchMock.mock.calls.map(([url]) => url)).toStrictEqual(["/api/runs"]);
    const runBody = JSON.parse(fetchMock.mock.calls[0]![1]!.body as string) as { idempotencyKey: string };
    expect(runBody.idempotencyKey).toBe(startOptions.assistantMessageId);
    cancel.abort();

    // Assert while acceptance is pending so its cancellation retry cannot satisfy this check.
    expect(fetchMock.mock.calls[1]).toStrictEqual(["/api/runs/pending/cancel", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(cancelBody),
    }]);
  } finally {
    acceptRun();
    await started;
  }
}

describe("pending-turn cancel port", () => {
  test("a Stop without a conversation ID still posts only the message ID to /api/runs/pending/cancel", () =>
    expectPendingStop({
      startOptions: { assistantMessageId: "a1" },
      cancelBody: { messageId: "a1" },
    }),
  );

  test("a Stop before acceptance posts the turn's identity to /api/runs/pending/cancel", () =>
    expectPendingStop({
      startOptions: { assistantMessageId: "a1", context: { conversationId: "conv-1" } },
      cancelBody: { messageId: "a1", conversationId: "conv-1" },
    }),
  );

  test("a Stop without an assistant message ID skips pending cancellation without throwing", async () => {
    const { acceptRun, fetchMock, signal } = stubPendingRunAcceptance();
    const cancel = new AbortController();
    // The acceptance wrapper catches and logs cancellation errors, so check the logger too.
    const logError = vi.spyOn(adminLogger, "error");
    try {
      const started = createLocalCliTransport().startRun({
        history: [{ id: "u1", role: "user", content: "hi" }],
        agentId: "claude",
        context: { conversationId: "conv-1" },
        signal,
        cancelSignal: cancel.signal,
      }, NO_OP_HANDLERS);
      await flushMicrotasks();
      expect(fetchMock.mock.calls.map(([url]) => url)).toStrictEqual(["/api/runs"]);

      cancel.abort();
      acceptRun();
      await expect(started).resolves.toStrictEqual({ runId: "run-1" });
      expect(fetchMock.mock.calls.map(([url]) => url)).toStrictEqual(["/api/runs"]);
      expect(logError).not.toHaveBeenCalled();
    } finally {
      logError.mockRestore();
    }
  });
});

describe("selected-skill guidance projection (BYOK dispatch)", () => {
  const BYOK: ExecutionConfig = {
    mode: "byok",
    byok: { protocol: "anthropic", providerId: "anthropic", apiKey: "sk-test-key", baseUrl: "", model: "m" },
    localCli: {} as ExecutionConfig["localCli"],
  } as ExecutionConfig;
  const SKILLS = { selectedSkills: [{ toolId: "skill_x", name: "x", guidance: "GUIDE " }] };

  /** Runs one BYOK turn and returns the `messages` the browser posted to the BYOK endpoint. */
  async function postedMessages(history: ChatMessage[]): Promise<Array<{ role: string; content: string }>> {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    await createTovuAssistantTransport({ getExecutionConfig: () => BYOK })
      .startRun({ history, context: SKILLS, signal: new AbortController().signal }, NO_OP_HANDLERS)
      .catch(() => undefined);
    return (JSON.parse(fetchMock.mock.calls[0]![1]!.body as string) as { messages: Array<{ role: string; content: string }> }).messages;
  }

  test("prefixes the guidance to the newest user message only", async () => {
    const messages = await postedMessages([
      { id: "u1", role: "user", content: "first" },
      { id: "a1", role: "assistant", content: "answer" },
      { id: "u2", role: "user", content: "second" },
      { id: "a2", role: "assistant", content: "later" },
    ]);
    expect(messages.map((message) => message.content)).toStrictEqual(["first", "answer", "GUIDE second", "later"]);
  });

  test("projects only the last position when the same user message object occurs twice", async () => {
    const repeated: ChatMessage = { id: "u1", role: "user", content: "same" };
    const history: ChatMessage[] = [repeated, { id: "a1", role: "assistant", content: "answer" }, repeated];
    const messages = await postedMessages(history);
    expect(messages.map(message => message.content)).toStrictEqual(["same", "answer", "GUIDE same"]);
    expect(history[0]).toBe(repeated);
    expect(history[2]).toBe(repeated);
    expect(repeated.content).toBe("same");
  });
});

describe("a host that withdraws a callback after transport creation", () => {
  test.each([
    ["getExecutionConfig", "assistant transport has no execution config callback"],
    ["getAgUiEnabled", "assistant transport has no AG-UI enabled callback"],
    ["getResumeCapableAgentIds", "assistant transport has no resumable agents callback"],
    ["ensureConversationId", "assistant transport has no conversation id callback"],
    ["persistUserTurn", "assistant transport has no user turn persistence callback"],
  ] as const)("fails explicitly when Jini invokes the old %s port", (key, message) => {
    const options: NonNullable<Parameters<typeof createTovuAssistantTransport>[0]> = {
      getExecutionConfig: () => ({ mode: "local-cli" }) as ExecutionConfig,
      getAgUiEnabled: () => false,
      getResumeCapableAgentIds: () => new Set(["claude"]),
      ensureConversationId: async () => "conv-1",
      persistUserTurn: async () => {},
    };
    const forwarded = jiniOptionsFor(options);
    delete options[key];
    const invoke = key === "persistUserTurn"
      ? () => forwarded.persistUserTurn!({ conversationId: "conv-1", message: { id: "u1", role: "user", content: "hello" } }, {})
      : () => forwarded[key]!({}, {});

    expect(invoke).toThrow(message);
  });
});

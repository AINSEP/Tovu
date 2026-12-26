import { adminFailureChannel } from "../admin-failure-channel";
import { afterEach, describe, expect, it, test, vi } from "vitest";

import { persistableMessages, messageWriteKey, activeRunStub } from "@jini-ai/chat/transports/http";
import type { ChatMessage } from "@jini-ai/chat/core";
import { ApiError, onUnauthenticated } from "../admin-http/request";

import {
  applyChatCleanup,
  createConversation,
  deleteSelectedConversations,
  deleteConversation,
  HttpError,
  listConversations,
  loadMessages,
  previewChatCleanup,
  renameConversation,
  saveMessage,
  setConversationPinned,
} from "../assistant-chats";

/**
 * @file `assistant-chats.ts` — the browser client for `/api/assistant/chats` (durable transcripts).
 * 70% before this pass.
 */

function jsonResponse(body: unknown, status = 200, statusText = "OK"): Response {
  return new Response(JSON.stringify(body), { status, statusText, headers: { "content-type": "application/json" } });
}

let fetchMock: ReturnType<typeof vi.fn<(...args: any[]) => any>>;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("HttpError", () => {
  it("carries the status code separately from the rendered message", () => {
    const error = new HttpError({ status: 503, statusText: "Service Unavailable" });
    expect(error.status).toBe(503);
    expect(error.message).toBe("503 Service Unavailable");
    expect(error.name).toBe("HttpError");
    expect(error).toBeInstanceOf(Error);
  });
});

describe("authenticated transcript requests", () => {
  it.each([
    ["list", () => listConversations()],
    ["save", () => saveMessage({ conversationId: "c1", message: { id: "m1", role: "user", content: "hello" } })],
    ["delete", () => deleteConversation({ id: "c1" })],
  ] as const)("%s notifies session expiry while preserving HttpError", async (_label, send) => {
    const listener = vi.fn();
    const unsubscribe = onUnauthenticated(listener);
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ code: "UNAUTHENTICATED" }, 401, "Unauthorized")));
    try {
      const error = await send().catch((error: unknown) => error);
      expect(error).toBeInstanceOf(HttpError);
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({ status: 401, code: "UNAUTHENTICATED", message: "401 Unauthorized" });
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });

  it.each([
    [401, { code: "PROVIDER_AUTH_FAILED" }],
    [401, {}],
    [403, { code: "UNAUTHENTICATED" }],
  ] as const)("HTTP %s without the session-expiry pair does not log out the admin", async (status, body) => {
    const listener = vi.fn();
    const unsubscribe = onUnauthenticated(listener);
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(body, status)));
    try {
      await expect(listConversations()).rejects.toBeInstanceOf(HttpError);
      expect(listener).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });

  it("rejects malformed successful transcript JSON", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("not-json", { status: 200 })));
    await expect(listConversations()).rejects.toMatchObject({ name: "SyntaxError" });
  });
});

describe("listConversations", () => {
  it("returns the parsed conversations list on success", async () => {
    const conversations = [{ id: "c1", title: "Chat one", titleSource: "generated" as const, messageCount: 3, createdAt: 1, updatedAt: 2 }];
    fetchMock = vi.fn().mockResolvedValue(jsonResponse({ conversations }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(listConversations()).resolves.toEqual(conversations);
    expect(fetchMock).toHaveBeenCalledWith("/api/assistant/chats", expect.objectContaining({ method: "GET", credentials: "same-origin", headers: { "Content-Type": "application/json" }, signal: expect.any(AbortSignal) }));
  });

  it("coerces a missing/non-array conversations field to [] rather than propagating undefined", async () => {
    fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);

    await expect(listConversations()).resolves.toEqual([]);
  });

  it("throws HttpError with the response's status/statusText on a non-ok response", async () => {
    fetchMock = vi.fn().mockResolvedValue(jsonResponse({}, 500, "Internal Server Error"));
    vi.stubGlobal("fetch", fetchMock);

    await expect(listConversations()).rejects.toMatchObject({ status: 500, message: "500 Internal Server Error" });
  });
});

describe("createConversation", () => {
  it("posts an empty body when no firstMessage is given", async () => {
    const conversation = { id: "c1", title: null, titleSource: "fallback" as const, messageCount: 0, createdAt: 1, updatedAt: 1 };
    fetchMock = vi.fn().mockResolvedValue(jsonResponse({ conversation }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(createConversation({})).resolves.toEqual(conversation);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({});
  });

  it("posts { firstMessage } when given, to seed the local title heuristic", async () => {
    const conversation = { id: "c1", title: null, titleSource: "fallback" as const, messageCount: 0, createdAt: 1, updatedAt: 1 };
    fetchMock = vi.fn().mockResolvedValue(jsonResponse({ conversation }));
    vi.stubGlobal("fetch", fetchMock);

    await createConversation({}, { firstMessage: "hello there" });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/assistant/chats");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ firstMessage: "hello there" });
  });
});

describe("renameConversation", () => {
  it("PATCHes the title to the conversation's own URL, id encoded", async () => {
    fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);

    await renameConversation({ id: "c/1", title: "New title" });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/assistant/chats/c%2F1");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({ title: "New title" });
  });

  it("throws HttpError on a non-ok response", async () => {
    fetchMock = vi.fn().mockResolvedValue(jsonResponse({}, 404, "Not Found"));
    vi.stubGlobal("fetch", fetchMock);

    await expect(renameConversation({ id: "c1", title: "x" })).rejects.toMatchObject({ status: 404 });
  });
});

describe("deleteConversation", () => {
  it("DELETEs the conversation's own URL, id encoded", async () => {
    fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204, statusText: "No Content" }));
    vi.stubGlobal("fetch", fetchMock);

    await deleteConversation({ id: "c/1" });

    expect(fetchMock).toHaveBeenCalledWith("/api/assistant/chats/c%2F1", expect.objectContaining({ method: "DELETE", credentials: "same-origin", signal: expect.any(AbortSignal) }));
  });

  it("throws HttpError on a non-ok response", async () => {
    fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 403, statusText: "Forbidden" }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(deleteConversation({ id: "c1" })).rejects.toMatchObject({ status: 403, message: "403 Forbidden" });
  });
});

describe("loadMessages", () => {
  it("returns the parsed messages on success", async () => {
    const messages: ChatMessage[] = [{ id: "m1", role: "user", content: "hi" }];
    fetchMock = vi.fn().mockResolvedValue(jsonResponse({ messages }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(loadMessages({ conversationId: "c1" })).resolves.toEqual(messages);
    expect(fetchMock).toHaveBeenCalledWith("/api/assistant/chats/c1/messages", expect.objectContaining({ method: "GET", credentials: "same-origin", signal: expect.any(AbortSignal) }));
  });

  it("coerces a missing/non-array messages field to [] rather than propagating undefined", async () => {
    fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);

    await expect(loadMessages({ conversationId: "c1" })).resolves.toEqual([]);
  });
});

describe("saveMessage", () => {
  it("PUTs the message to its own URL, both conversation id and message id encoded", async () => {
    fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    const message: ChatMessage = { id: "m/1", role: "assistant", content: "hello", runStatus: "succeeded" };

    await saveMessage({ conversationId: "c/1", message });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/assistant/chats/c%2F1/messages/m%2F1");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body as string)).toEqual(message);
  });

  it("throws HttpError on a non-ok response", async () => {
    fetchMock = vi.fn().mockResolvedValue(jsonResponse({}, 409, "Conflict"));
    vi.stubGlobal("fetch", fetchMock);

    await expect(saveMessage({ conversationId: "c1", message: { id: "m1", role: "user", content: "x" } })).rejects.toMatchObject({ status: 409 });
  });
});

describe("persistableMessages", () => {
  it("keeps every user message regardless of runStatus", () => {
    const messages: ChatMessage[] = [
      { id: "1", role: "user", content: "hi" },
      { id: "2", role: "user", content: "still typing", runStatus: "running" },
    ];
    expect(persistableMessages({ messages: messages }, {})).toEqual(messages);
  });

  it("keeps assistant messages only once their run has reached a terminal status", () => {
    const running: ChatMessage = { id: "1", role: "assistant", content: "...", runStatus: "running" };
    const queued: ChatMessage = { id: "2", role: "assistant", content: "", runStatus: "queued" };
    const noStatus: ChatMessage = { id: "3", role: "assistant", content: "old message, no runId" };
    const succeeded: ChatMessage = { id: "4", role: "assistant", content: "done", runStatus: "succeeded" };
    const failed: ChatMessage = { id: "5", role: "assistant", content: "sorry", runStatus: "failed" };
    const canceled: ChatMessage = { id: "6", role: "assistant", content: "", runStatus: "canceled" };

    expect(persistableMessages({ messages: [running, queued, noStatus, succeeded, failed, canceled] }, {})).toEqual([succeeded, failed, canceled]);
  });
});

describe("messageWriteKey", () => {
  it("keys a message with a run by id and run, so a retry under the same id is written again", () => {
    expect(messageWriteKey({ message: { id: "answer", runId: "run-1" } }, {})).toBe("answer:run-1");
    expect(messageWriteKey({ message: { id: "answer", runId: "run-2" } }, {})).not.toBe(messageWriteKey({ message: { id: "answer", runId: "run-1" } }, {}));
  });

  it("keys a message with no run (a user turn, an old row) by id alone", () => {
    expect(messageWriteKey({ message: { id: "question" } }, {})).toBe("question");
  });
});

describe("activeRunStub", () => {
  it("returns null for an empty transcript", () => {
    expect(activeRunStub({ messages: [] }, {})).toBeNull();
  });

  it("returns null when the last message is a user turn", () => {
    const messages: ChatMessage[] = [{ id: "1", role: "user", content: "hi" }];
    expect(activeRunStub({ messages: messages }, {})).toBeNull();
  });

  it("returns null when the last message has no runId yet — nothing to reattach to", () => {
    // The window between `sendMessage` appending the placeholder and `run.start()` resolving with
    // an id: `runStatus` is already 'queued' but there is no runId to durably record yet.
    const messages: ChatMessage[] = [{ id: "a1", role: "assistant", content: "", runStatus: "queued" }];
    expect(activeRunStub({ messages: messages }, {})).toBeNull();
  });

  it.each(["succeeded", "failed", "canceled"] as const)(
    "returns null once the run has reached a terminal status (%s) — persistableMessages already covers it",
    (runStatus) => {
      const messages: ChatMessage[] = [{ id: "a1", role: "assistant", content: "done", runId: "run-1", runStatus }];
      expect(activeRunStub({ messages: messages }, {})).toBeNull();
    },
  );

  it.each(["queued", "running"] as const)(
    "returns the last message when it is a non-terminal assistant turn carrying a runId (%s)",
    (runStatus) => {
      const stub: ChatMessage = { id: "a1", role: "assistant", content: "", runId: "run-1", runStatus };
      expect(activeRunStub({ messages: [{ id: "u1", role: "user", content: "hi" }, stub] }, {})).toBe(stub);
    },
  );

  it("ignores a non-terminal assistant message that is NOT the last one — a stale row from an earlier turn", () => {
    // Only `useConversation.sendMessage`/`retry` append a fresh placeholder, and always last. A
    // non-terminal row earlier in the array is not this pane's current turn, and writing it would
    // be recording the wrong run's id.
    const stale: ChatMessage = { id: "a0", role: "assistant", content: "...", runId: "run-0", runStatus: "running" };
    const messages: ChatMessage[] = [stale, { id: "u1", role: "user", content: "another one" }];
    expect(activeRunStub({ messages: messages }, {})).toBeNull();
  });
});


test('unchanged focus refresh reads a tiny reply and retains the existing parsed messages', async () => {
  const messages: ChatMessage[] = [{ id: 'saved', role: 'assistant', content: 'x'.repeat(100_000) }];
  const first = jsonResponse({ messages }); first.headers.set('ETag', '"v-history"');
  const unchanged = jsonResponse({ unchanged: true }); unchanged.headers.set('ETag', '"v-history"');
  fetchMock = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(unchanged);
  vi.stubGlobal('fetch', fetchMock);
  const initial = await loadMessages({ conversationId: 'conditional-history' });
  expect(await loadMessages({ conversationId: 'conditional-history' })).toBe(initial);
  expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/assistant/chats/conditional-history/messages?ifVersion=%22v-history%22');
});

test("a chat recovery reference surfaces through the failure channel while saved messages still load", async () => {
  const published = vi.spyOn(adminFailureChannel, "publish");
  const errorId = "ERR-7E57-0000-0000-0001";
  const messages: ChatMessage[] = [{ id: "saved-final", role: "assistant", content: "Kept.", runStatus: "succeeded" }];
  const message = `The site could not recover interrupted assistant replies. Check the saved replies before sending anything again. Reference ${errorId}.`;
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({
    messages, recovery: { status: "unavailable", code: "CHAT_RECOVERY_UNAVAILABLE", errorId, message },
  })));
  try {
    expect(await loadMessages({ conversationId: "recovery-unavailable" })).toEqual(messages);
    expect(published).toHaveBeenCalledWith(expect.objectContaining({ failure: expect.objectContaining({ errorId }) }));
  } finally { published.mockRestore(); }
});

const chatBase = "/api/assistant/chats";
const keptByCleanup = [{ id: "pinned-chat", title: "Reference", reason: "pinned" }];
const oldChat = { id: "old-chat", title: "Old notes", titleSource: "manual", messageCount: 7, createdAt: 1, updatedAt: 2 };

it.each([
  ["returns the saved pin", false, true, true],
  ["returns an unpinned result for an older response without the flag", true, undefined, false],
] as const)("%s instead of echoing the requested pin", async (_title, requested, saved, expected) => {
  const path = chatBase + "/chat%2F27";
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    if (input === path && init?.method === "PATCH" && init.body === JSON.stringify({ pinned: requested })) {
      return jsonResponse({ conversation: { id: "canonical-chat-27", pinned: saved } });
    }
    return jsonResponse({ error: "wrong pin request" }, 400);
  });
  vi.stubGlobal("fetch", fetch);
  await expect(setConversationPinned({ id: "chat/27", pinned: requested }))
    .resolves.toEqual({ id: "canonical-chat-27", pinned: expected });
  expect(fetch).toHaveBeenCalledExactlyOnceWith(path, expect.objectContaining({
    method: "PATCH", body: JSON.stringify({ pinned: requested }), credentials: "same-origin",
  }));
});

it("previews a cutoff without deleting and applies only the confirmed preview", async () => {
  const before = 1_700_000_000_000;
  const token = "signed-preview-2";
  const pinnedChat = { ...oldChat, id: "pinned-chat", title: "Reference", pinned: true };
  const preview = { count: 1, bytes: 924, kept: keptByCleanup, previewToken: token };
  const chats = new Map([[oldChat.id, oldChat], [pinnedChat.id, pinnedChat]]);
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    if (input === chatBase && init?.method === "GET") return jsonResponse({ conversations: Array.from(chats.values()) });
    if (input === chatBase + "/cleanup/preview" && init?.method === "POST" && init.body === '{"before":1700000000000}') {
      return jsonResponse(preview);
    }
    if (input === chatBase + "/cleanup/apply" && init?.method === "POST" && init.body === '{"previewToken":"signed-preview-2","confirm":true}') {
      chats.delete("old-chat");
      return jsonResponse({ deleted: ["old-chat"], kept: keptByCleanup, previewToken: "continuation-3" });
    }
    return jsonResponse({ error: "wrong cleanup route or body" }, 400);
  });
  vi.stubGlobal("fetch", fetch);
  await expect(previewChatCleanup({ before })).resolves.toEqual(preview);
  expect((await listConversations()).map(({ id }) => id)).toEqual(["old-chat", "pinned-chat"]);
  await expect(applyChatCleanup({ previewToken: token }))
    .resolves.toEqual({ deleted: ["old-chat"], kept: keptByCleanup, previewToken: "continuation-3" });
  expect((await listConversations()).map(({ id }) => id)).toEqual(["pinned-chat"]);
});

it("propagates the expired preview conflict so the caller can ask for a fresh preview", async () => {
  const body = { code: "PREVIEW_EXPIRED", error: "Preview expired" };
  vi.stubGlobal("fetch", vi.fn<typeof globalThis.fetch>(async (input, init) =>
    input === chatBase + "/cleanup/apply" && init?.method === "POST" && init.body === '{"previewToken":"expired","confirm":true}'
      ? jsonResponse(body, 409, "Conflict")
      : jsonResponse({ error: "wrong apply request" }, 400),
  ));
  await expect(applyChatCleanup({ previewToken: "expired" })).rejects.toMatchObject({
    name: "HttpError", message: "Preview expired", status: 409, code: "PREVIEW_EXPIRED", body,
  });
});

it("deletes only selected chats and returns the server's list of protected chats", async () => {
  const otherChat = { ...oldChat, id: "not-selected", title: "Leave this chat alone" };
  const pinnedChat = { ...oldChat, id: "pinned-chat", title: "Reference", pinned: true };
  const chats = new Map([[oldChat.id, oldChat], [otherChat.id, otherChat], [pinnedChat.id, pinnedChat]]);
  vi.stubGlobal("fetch", vi.fn<typeof globalThis.fetch>(async (input, init) => {
    if (input === chatBase && init?.method === "GET") return jsonResponse({ conversations: Array.from(chats.values()) });
    if (input !== chatBase + "/delete-selected" || init?.method !== "POST" || init.body !== '{"ids":["old-chat","pinned-chat"],"confirm":true}') {
      return jsonResponse({ error: "wrong batch request" }, 400);
    }
    chats.delete("old-chat");
    return jsonResponse({ deleted: ["old-chat"], kept: keptByCleanup });
  }));
  expect((await listConversations()).map(({ id }) => id)).toEqual(["old-chat", "not-selected", "pinned-chat"]);
  await expect(deleteSelectedConversations({ ids: ["old-chat", "pinned-chat"], confirm: true }))
    .resolves.toEqual({ deleted: ["old-chat"], kept: keptByCleanup });
  expect((await listConversations()).map(({ id }) => id)).toEqual(["not-selected", "pinned-chat"]);
});

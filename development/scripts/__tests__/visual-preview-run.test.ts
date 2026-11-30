import test from "node:test";
import assert from "node:assert/strict";
import { createVisualPreviewRun, type PreviewMessageWrite } from "../../e2e/support/visual-preview-run.js";

const userMessage = { id: "user-1", role: "user" as const, content: "Review these fixtures",
  inputPending: true, attachments: [
    { name: "colors.png", kind: "image" as const, path: "attachment:image-1", size: 2048 },
    { name: "notes.txt", kind: "file" as const, path: "attachment:text-1", size: 53 },
  ] };
const context = { conversationId: "chat-1", assistantMessageId: "answer-1",
  attachmentIds: userMessage.attachments.map(file => file.path), userMessage };
const start = { url: "/api/runs", method: "POST", data: { contextRef: JSON.stringify(context) } };

function memoryTranscript(_required = {}, { refuse = false } = {}) {
  const rows = new Map<string, PreviewMessageWrite>();
  const write = async (input: PreviewMessageWrite) => {
    if (refuse) throw new Error("Fixture transcript write refused: HTTP 403");
    rows.set(input.message.id, structuredClone(input));
  };
  return { rows, write };
}

test("visual run saves the submitted attachment identities before returning a completed checkpoint", async () => {
  const transcript = memoryTranscript();
  const run = createVisualPreviewRun({ write: transcript.write });
  const accepted = await run.respond(start);
  assert.equal(accepted?.status, 201);
  assert.deepEqual(JSON.parse(accepted!.body), {
    run: { id: "t30-preview-run", state: "succeeded" }, messageId: "answer-1", conversationId: "chat-1",
  });
  assert.equal(run.starts.length, 1);
  assert.deepEqual(run.starts[0], context);
  assert.deepEqual(transcript.rows.get("user-1"), {
    conversationId: "chat-1", message: { ...userMessage, inputPending: undefined },
  });
  const checkpoint = await run.respond({ url: "/api/runs/t30-preview-run/checkpoint?messageId=answer-1", method: "GET" });
  const recovered = await run.respond({ url: "/api/runs/t30-preview-run/recover", method: "POST", data: { messageId: "answer-1" } });
  assert.deepEqual(recovered, checkpoint);
  const saved = transcript.rows.get("answer-1")!;
  assert.equal(saved.message.runStatus, "succeeded");
  assert.equal(saved.message.id, "answer-1");
  assert.deepEqual(JSON.parse(checkpoint!.body), { conversationId: "chat-1", message: saved.message });
  assert.equal(transcript.rows.size, 2);
});

test("visual run leaves upload and history routes real and refuses unknown run operations", async () => {
  const run = createVisualPreviewRun({ write: memoryTranscript().write });
  for (const url of ["/api/attachments", "/api/assistant/chats/chat-1/messages", "/api/runs/another-run/recover"]) {
    assert.equal(await run.respond({ url, method: "POST" }), null);
  }
  assert.equal((await run.respond({ url: "/api/runs/t30-preview-run/recover", method: "POST", data: { messageId: "answer-1" } }))?.status, 404);
  await run.respond(start);
  assert.equal((await run.respond({ url: "/api/runs/t30-preview-run/checkpoint?messageId=wrong", method: "GET" }))?.status, 404);
  assert.equal((await run.respond({ url: "/api/runs/t30-preview-run/cancel", method: "POST" }))?.status, 405);
  assert.equal((await run.respond(start))?.status, 409);
  assert.equal(run.starts.length, 1);
});

test("visual run emits an explicit terminal SSE frame for the same synthetic run", async () => {
  const run = createVisualPreviewRun({ write: memoryTranscript().write });
  await run.respond(start);
  const stream = await run.respond({ url: "/api/runs/t30-preview-run/events", method: "GET" });
  assert.equal(stream?.contentType, "text/event-stream");
  assert.match(stream!.body, /event: end\n/);
  const data = JSON.parse(stream!.body.split("data: ")[1].trim());
  assert.equal(data.runId, "t30-preview-run");
  assert.deepEqual(data.payload, { status: "succeeded", code: 0 });
});

test("visual run refuses malformed identity and mismatched attachment references before writing", async () => {
  const transcript = memoryTranscript();
  const run = createVisualPreviewRun({ write: transcript.write });
  for (const invalid of [{}, { ...context, userMessage: undefined }, { ...context, assistantMessageId: "" },
    { ...context, attachmentIds: ["attachment:other"] }, { ...context, userMessage: { ...userMessage, role: "assistant" } }]) {
    await assert.rejects(run.respond({ ...start, data: { contextRef: JSON.stringify(invalid) } }), /Visual preview run/);
  }
  assert.equal(transcript.rows.size, 0);
  assert.equal(run.starts.length, 0);
});

test("visual run never reports acceptance when the real transcript writer refuses the fixture", async () => {
  const run = createVisualPreviewRun({ write: memoryTranscript({}, { refuse: true }).write });
  await assert.rejects(run.respond(start), /write refused: HTTP 403/);
  assert.equal(run.starts.length, 0);
  assert.equal((await run.respond({ url: "/api/runs/t30-preview-run/recover", method: "POST", data: { messageId: "answer-1" } }))?.status, 404);
});

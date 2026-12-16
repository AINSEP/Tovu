import assert from "node:assert/strict";
import test from "node:test";
import { chatFrames, chatMemory, pollChat, v8Flags } from "./measure-site-memory.mjs";

test("one lazy Codex turn replays long screenshot lines and inline Playwright inputs deterministically", () => {
  let frames = 0, images = 0, started = 0, completed = 0, largestInput = 0, largestLine = 0;
  const first = chatFrames({ turnNumber: 1 });
  const replay = chatFrames({ turnNumber: 1 });
  for (const event of first) {
    frames++;
    if (frames <= 6) assert.deepEqual(event, replay.next().value);
    if (event.type === "tool_use") largestInput = Math.max(largestInput, event.input.code?.length ?? 0);
    if (event.type !== "raw") continue;
    const { type, item } = JSON.parse(event.line);
    if (item.type !== "mcp_tool_call") continue;
    if (type === "item.started") started++;
    if (type !== "item.completed") continue;
    completed++;
    if (item.tool !== "browser_take_screenshot") continue;
    const [image] = item.result.content;
    assert.equal(image.type, "image");
    assert.equal(image.mimeType, "image/jpeg");
    assert.ok(image.data.length >= 40_000 && image.data.length <= 512_000);
    largestLine = Math.max(largestLine, event.line.length);
    images++;
  }
  assert.equal(frames, 1920);
  assert.equal(started, 320);
  assert.equal(completed, started);
  assert.equal(images, 80);
  assert.ok(largestLine > 65_536);
  assert.ok(largestInput >= 3 * 1024 * 1024);
});

test("the soak reads both authenticated chat views and surfaces a failed poll", async () => {
  const calls: string[] = [];
  const session = { origin: "http://127.0.0.1:4400", cookie: "session=fake", conversationId: "chat one" };
  await pollChat(session, { request: async (url: string, init: RequestInit) => {
    assert.equal(new Headers(init.headers).get("cookie"), session.cookie);
    calls.push(url);
    return new Response("{}");
  } });
  assert.deepEqual(calls, [session.origin + "/api/assistant/chats", session.origin + "/api/assistant/chats/chat%20one/messages"]);
  await assert.rejects(pollChat(session, { request: async () => new Response(null, { status: 403 }) }), /403/);
});

test("the soak sends each view's last ETag back as ifVersion and skips history mid-turn, as the admin does", async () => {
  const calls: string[] = [];
  const versions = new Map<string, string>();
  const session = { origin: "http://127.0.0.1:4400", cookie: "session=fake", conversationId: "c1" };
  const request = async (url: string) => {
    calls.push(url.slice(session.origin.length));
    return new Response("{}", { headers: { etag: '"v 1"' } });
  };
  await pollChat(session, { request, versions });
  await pollChat(session, { request, versions, history: false });
  await pollChat(session, { request, versions });
  assert.deepEqual(calls, [
    "/api/assistant/chats", "/api/assistant/chats/c1/messages",
    "/api/assistant/chats?ifVersion=%22v%201%22",
    "/api/assistant/chats?ifVersion=%22v%201%22", "/api/assistant/chats/c1/messages?ifVersion=%22v%201%22",
  ]);
});

test("native memory uses readings from one sample and excludes external memory exactly once", () => {
  assert.deepEqual(chatMemory({ rss: 500, heapUsed: 100, external: 70, arrayBuffers: 10 }),
    { rss: 500, heapUsed: 100, external: 70, arrayBuffers: 10, native: 330 });
});

test("extra V8 flags pass through as tokens and anything else is refused", () => {
  assert.deepEqual(v8Flags(" --max-semi-space-size=4  --max-old-space-size=512 "), ["--max-semi-space-size=4", "--max-old-space-size=512"]);
  assert.deepEqual(v8Flags(""), []);
  assert.throws(() => v8Flags("--expose-gc; rm -rf /"), /unsupported token/);
});

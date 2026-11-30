import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { JSDOM } from "jsdom";
import { makeTovuProfileTranscript } from "../../e2e/desktop/fixtures/long-transcript.ts";
import { seedTovuProfileTranscript, measureTovuTranscriptJourney, TOVU_TRANSCRIPT_DOM_SOURCE } from "../../e2e/desktop/_transcript-profile.ts";
import { sampleTovuTranscriptGuest } from "../../e2e/desktop/_transcript-profile-electron.ts";

test("long transcript is deterministic, settled and identifies every tool pair and UTF-8 byte", () => {
  const fixture = makeTovuProfileTranscript({ profile: "long-chat" });
  assert.deepEqual(fixture, makeTovuProfileTranscript({ profile: "long-chat" }));
  assert.equal(fixture.messages.length, 38);
  assert.equal(fixture.metadata.toolCalls, 722);
  assert.equal(new Set(fixture.messages.map(row => row.id)).size, 38);
  assert.equal(fixture.metadata.transcriptBytes, Buffer.byteLength(JSON.stringify(fixture.messages)));
  assert.equal(fixture.metadata.contentBytes, fixture.messages.reduce((sum, row) => sum + Buffer.byteLength(row.content), 0));
  assert.equal(fixture.metadata.eventsBytes, fixture.messages.reduce((sum, row) => sum + Buffer.byteLength(JSON.stringify(row.events ?? [])), 0));
  assert.match(fixture.metadata.sha256, /^[a-f0-9]{64}$/);
  assert.ok(fixture.metadata.eventsBytes > 3_400_000);
  assert.ok(fixture.messages.some(row => Buffer.byteLength(row.content) > row.content.length));
  const toolIds: string[] = [];
  for (const row of fixture.messages.filter(row => row.role === "assistant")) {
    assert.equal(row.runStatus, "succeeded");
    assert.equal(row.runId, undefined, "restoring synthetic history must never reattach a live run");
    const uses = row.events?.filter(event => event.kind === "tool_use") ?? [];
    const results = row.events?.filter(event => event.kind === "tool_result") ?? [];
    assert.equal(uses.length, 38);
    assert.deepEqual(results.map(event => event.toolUseId), uses.map(event => event.id));
    for (const result of results) { assert.equal(result.isError, false); assert.ok(result.content.length >= 4800); }
    toolIds.push(...uses.map(event => event.id));
  }
  assert.equal(new Set(toolIds).size, 722);
});

test("smoke transcript is bounded and independently generated without mutating the long fixture", () => {
  const first = makeTovuProfileTranscript({ profile: "smoke" });
  assert.equal(first.messages.length, 6);
  assert.equal(first.metadata.toolCalls, 6);
  assert.ok(first.metadata.transcriptBytes < 20_000);
  first.messages[0]!.content = "changed by caller";
  assert.notEqual(makeTovuProfileTranscript({ profile: "smoke" }).messages[0]!.content, "changed by caller");
  assert.throws(() => makeTovuProfileTranscript({ profile: "unknown" as "smoke" }), /Unknown Tovu transcript profile/);
});

/** In-memory HTTP boundary with real ordered storage; no module replacement. */
function transcriptApi({ failAt = -1, corrupt = false }: { failAt?: number; corrupt?: boolean } = {}, _optional = {}) {
  const calls: Array<{ method: string; path: string }> = [];
  const messages: unknown[] = [];
  let active = 0;
  return { calls, messages, request: async ({ method, path, body }: { method: string; path: string; body?: unknown }) => {
    assert.equal(active++, 0, "message writes must preserve insertion order");
    await Promise.resolve();
    active--;
    calls.push({ method, path });
    if (calls.length === failAt) return { status: 503, body: { error: "private diagnostic MUST NOT LEAK" } };
    if (method === "POST") return { status: 201, body: { conversation: { id: "profile/chat" } } };
    if (method === "PUT") { messages.push(body); return { status: 200, body: { message: body } }; }
    return { status: 200, body: { messages: corrupt ? messages.slice(1) : messages } };
  } };
}

test("fixture seeding uses the real chat contract in position order and verifies restored events", async () => {
  const api = transcriptApi();
  const fixture = makeTovuProfileTranscript({ profile: "smoke" });
  assert.equal(await seedTovuProfileTranscript({ fixture, request: api.request }), "profile/chat");
  assert.deepEqual(api.messages, fixture.messages);
  assert.deepEqual(api.calls, [
    { method: "POST", path: "/api/assistant/chats" },
    ...fixture.messages.map(row => ({ method: "PUT", path: `/api/assistant/chats/profile%2Fchat/messages/${row.id}` })),
    { method: "GET", path: "/api/assistant/chats/profile%2Fchat/messages" },
  ]);
});

test("seeding stops at the first refused write and reports only its status and ordinal", async () => {
  const api = transcriptApi({ failAt: 3 });
  await assert.rejects(seedTovuProfileTranscript({ fixture: makeTovuProfileTranscript({ profile: "smoke" }), request: api.request }), {
    message: "Tovu transcript seed message 2 returned HTTP 503.",
  });
  assert.equal(api.calls.length, 3);
  assert.equal(api.messages.length, 1);
});

test("seeding rejects incomplete round trips and malformed creation without claiming readiness", async () => {
  const api = transcriptApi({ corrupt: true });
  const fixture = makeTovuProfileTranscript({ profile: "smoke" });
  await assert.rejects(seedTovuProfileTranscript({ fixture, request: api.request }), /does not match the seeded transcript/);
  await assert.rejects(seedTovuProfileTranscript({ fixture, request: async () => ({ status: 201, body: {} }) }), /did not return a conversation id/);
});

test("seed verification tolerates JSON key order but rejects changed tool output", async () => {
  const api = transcriptApi();
  const fixture = makeTovuProfileTranscript({ profile: "smoke" });
  const request = async (input: Parameters<typeof api.request>[0]) => {
    const response = await api.request(input);
    if (input.method !== "GET") return response;
    return { status: 200, body: { messages: fixture.messages.map(row => Object.fromEntries(Object.entries(row).reverse())) } };
  };
  await seedTovuProfileTranscript({ fixture, request });
  const altered = structuredClone(fixture.messages);
  const result = altered[1]!.events!.find(event => event.kind === "tool_result")!;
  assert.equal(result.kind, "tool_result");
  result.content = "different tool output";
  const badApi = transcriptApi();
  await assert.rejects(seedTovuProfileTranscript({ fixture, request: async input => input.method === "GET"
    ? { status: 200, body: { messages: altered } } : badApi.request(input) }), /does not match/);
});

function journeyPorts({ failAction, failSample, changedPid = false }: { failAction?: string; failSample?: string; changedPid?: boolean } = {}, _optional = {}) {
  const calls: string[] = [];
  let time = 0;
  const action = (phase: string) => async () => {
    calls.push(phase);
    if (failAction === phase) throw new Error("private action MUST NOT LEAK");
  };
  return { calls, now: () => time++, restore: action("restore"), older: action("older-message"), expand: action("tool-expanded"), collapse: action("tool-collapsed"),
    sample: async ({ phase }: { phase: string }) => {
      calls.push(`sample:${phase}`);
      if (failSample === phase) throw new Error("private CDP MUST NOT LEAK");
      return { pid: changedPid && phase !== "baseline" ? 24 : 23, heap: { usedSize: 1024, totalSize: 2048 },
        dom: { documents: 1, nodes: 200, jsEventListeners: 10 }, transcript: { messages: phase === "baseline" ? 0 : 6 } };
    } };
}

test("renderer journey samples natural memory around restore, older access and tool toggles in order", async () => {
  const ports = journeyPorts();
  const evidence = await measureTovuTranscriptJourney(ports);
  assert.equal(evidence.complete, true);
  assert.deepEqual(ports.calls, ["sample:baseline", "restore", "sample:restore", "older-message", "sample:older-message", "tool-expanded", "sample:tool-expanded", "tool-collapsed", "sample:tool-collapsed"]);
  assert.deepEqual(evidence.observations.map(row => row.phase), ["baseline", "restore", "older-message", "tool-expanded", "tool-collapsed"]);
  assert.ok(evidence.observations.every(row => row.finishedAtMs >= row.startedAtMs && row.actionMs >= 0));
  assert.ok(evidence.observations.every(row => row.reading.heap.usedSize === 1024));
});

test("renderer action and sampler failures preserve earlier readings with redacted failure phases", async () => {
  for (const kind of ["action", "sample"] as const) {
    const ports = journeyPorts(kind === "action" ? { failAction: "older-message" } : { failSample: "older-message" });
    const evidence = await measureTovuTranscriptJourney(ports);
    assert.equal(evidence.complete, false);
    assert.deepEqual(evidence.failure, { phase: "older-message", kind });
    assert.equal(evidence.observations.length, 2);
    assert.equal(JSON.stringify(evidence).includes("MUST NOT LEAK"), false);
    assert.equal(ports.calls.includes("tool-expanded"), false);
  }
});

test("changed renderer PIDs and nonfinite heap readings cannot produce comparable evidence", async () => {
  const changed = await measureTovuTranscriptJourney(journeyPorts({ changedPid: true }));
  assert.equal(changed.complete, false);
  assert.deepEqual(changed.failure, { phase: "restore", kind: "renderer-changed" });
  assert.equal(changed.observations.length, 2, "retain the changed renderer's own reading");
  const ports = journeyPorts();
  const invalid = await measureTovuTranscriptJourney({ ...ports, sample: async input => ({ ...await ports.sample(input), heap: { usedSize: NaN, totalSize: 2 } }) });
  assert.equal(invalid.complete, false);
  assert.deepEqual(invalid.failure, { phase: "baseline", kind: "invalid-reading" });
});

test("an already loaded transcript cannot serve as an empty renderer baseline", async () => {
  const ports = journeyPorts();
  const evidence = await measureTovuTranscriptJourney({ ...ports, sample: async input => ({ ...await ports.sample(input), transcript: { messages: 6 } }) });
  assert.equal(evidence.complete, false);
  assert.deepEqual(evidence.failure, { phase: "baseline", kind: "baseline-not-empty" });
  assert.equal(evidence.observations.length, 1);
  assert.equal(ports.calls.includes("restore"), false);
});

test("serialized DOM probe measures hidden UTF-8 details without retaining transcript payloads", () => {
  const dom = new JSDOM(`<div data-testid="admin-chat-driver-root"><div class="jini-message-list">
    <div data-message-id="first"><div class="op-card"><button class="op-card-head" aria-expanded="false" aria-controls="closed"></button>
    <div id="closed" class="accordion-collapsible"><pre>é🙂</pre><pre>input</pre></div></div></div>
    <div data-message-id="last"><div class="op-card"><button class="op-card-head" aria-expanded="true" aria-controls="open"></button>
    <div id="open" class="accordion-collapsible open"><pre>visible</pre></div></div></div>
    </div></div>`, { runScripts: "outside-only" });
  dom.window.TextEncoder = TextEncoder;
  try {
    const reading = dom.window.eval(TOVU_TRANSCRIPT_DOM_SOURCE);
    assert.equal(reading.messages, 2);
    assert.equal(reading.toolCards, 2);
    assert.equal(reading.collapsedToolCards, 1);
    assert.equal(reading.expandedToolCards, 1);
    assert.equal(reading.preElements, 3);
    assert.equal(reading.preTextBytes, Buffer.byteLength("é🙂inputvisible"));
    assert.equal(reading.collapsedPreElements, 2);
    assert.equal(reading.collapsedPreTextBytes, Buffer.byteLength("é🙂input"));
    assert.equal(reading.viewportWidth, dom.window.innerWidth);
    assert.equal(reading.viewportHeight, dom.window.innerHeight);
    assert.equal(reading.devicePixelRatio, dom.window.devicePixelRatio);
    assert.ok(reading.elements > 2);
    assert.equal(JSON.stringify(reading).includes("visible"), false);
    dom.window.document.querySelector("#closed")!.replaceChildren();
    const lazy = dom.window.eval(TOVU_TRANSCRIPT_DOM_SOURCE);
    assert.equal(lazy.collapsedPreElements, 0, "lazy-mounted panels should naturally measure zero");
    assert.equal(lazy.collapsedPreTextBytes, 0);
  } finally { dom.window.close(); }
});

test("packaged guest sampler uses scalar CDP reads, records the exact PID and never requests GC", async () => {
  const commands: string[] = [];
  const guest = { getType: () => "webview", getOSProcessId: () => 321,
    executeJavaScript: async (source: string) => { assert.equal(source, TOVU_TRANSCRIPT_DOM_SOURCE); return { messages: 6 }; },
    debugger: { sendCommand: async (method: string) => {
      commands.push(method);
      return method === "Runtime.getHeapUsage" ? { usedSize: 80, totalSize: 160, privateField: "MUST NOT LEAK" }
        : { documents: 1, nodes: 50, jsEventListeners: 4, privateField: "MUST NOT LEAK" };
    } } };
  const webContents = { fromId: (id: number) => { assert.equal(id, 7); return guest; } };
  const reading = await sampleTovuTranscriptGuest({ webContents }, { guestId: 7, source: TOVU_TRANSCRIPT_DOM_SOURCE });
  assert.deepEqual(commands, ["Runtime.getHeapUsage", "Memory.getDOMCounters"]);
  assert.deepEqual(reading, { pid: 321, heap: { usedSize: 80, totalSize: 160 }, dom: { documents: 1, nodes: 50, jsEventListeners: 4 }, transcript: { messages: 6 } });
  assert.equal(JSON.stringify(reading).includes("MUST NOT LEAK"), false);
  await assert.rejects(sampleTovuTranscriptGuest({ webContents: { fromId: () => undefined } }, { guestId: 7 }), /selected Tovu site guest no longer exists/);
});

test("guest PID changes during scalar sampling refuse a mixed-process reading", async () => {
  let pidReads = 0;
  const guest = { getType: () => "webview", getOSProcessId: () => ++pidReads === 1 ? 321 : 322,
    executeJavaScript: async () => ({ messages: 0 }),
    debugger: { sendCommand: async () => ({ usedSize: 80, totalSize: 160, documents: 1, nodes: 50, jsEventListeners: 4 }) } };
  await assert.rejects(sampleTovuTranscriptGuest({ webContents: { fromId: () => guest } }, { guestId: 7 }), /renderer changed during sampling/);
});

test("packaged main-process sampler survives serialization without checkout imports", async () => {
  const sample = runInNewContext(`(${sampleTovuTranscriptGuest.toString()})`) as typeof sampleTovuTranscriptGuest;
  const guest = { getType: () => "webview", getOSProcessId: () => 321,
    executeJavaScript: async () => ({ messages: 0 }),
    debugger: { sendCommand: async () => ({ usedSize: 80, totalSize: 160, documents: 1, nodes: 50, jsEventListeners: 4 }) } };
  const reading = await sample({ webContents: { fromId: () => guest } }, { guestId: 7 });
  assert.equal(reading.pid, 321);
  assert.equal(reading.heap.usedSize, 80);
  assert.equal(reading.transcript.messages, 0);
});

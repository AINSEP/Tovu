import assert from "node:assert/strict";
import { test } from "node:test";

import type { ChatKernel } from "#src/platform/db/chat-kernel";
import { createChatRunLedger, type RunRef } from "../run-ledger.js";
import { createTenantScopedChatStore } from "../tenant-scope.js";
import { describeEachChatDialect } from "./chat-dialect-matrix.js";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";
import { createNoopTracker } from "@jini-ai/diagnostics/observability";

/**
 * @file The run ledger's one Kysely body on SQLite and PGlite (storage plan §4): every method, a
 * rollback, and the two races it exists for — two settles of one run, and a browser save racing the
 * finalizer's settle.
 */

// Past 2^31: the time columns must hold epoch milliseconds on Postgres (BIGINT), not INTEGER.
const T0 = 1_790_000_000_000;
const RESTART_NOTICE = {
  kind: "status",
  label: "The assistant restarted while this answer was running, so it stopped.",
  detail: "Anything it wrote before the restart is kept above.",
};

const RUN: RunRef = { conversationId: "c1", messageId: "a1", runId: "run-1" };

interface Seed {
  id: string;
  role?: string;
  content?: string;
  events?: unknown;
  eventsJson?: string | null;
  runId?: string | null;
  runStatus?: string | null;
  position: number;
  endedAt?: number | null;
}

async function seed(kernel: ChatKernel, messages: Seed[]): Promise<void> {
  await kernel.run((db) =>
    db
      .insertInto("ai_chats")
      .values({ id: "c1", scope_id: "ws", owner_kind: "user", owner_id: "u", title: null, created_at: T0, updated_at: T0, expires_at: null })
      .execute()
  );
  for (const m of messages) {
    await kernel.run((db) =>
      db
        .insertInto("ai_chat_messages")
        .values({
          id: m.id,
          conversation_id: "c1",
          role: m.role ?? "assistant",
          content: m.content ?? "",
          agent_id: null,
          agent_name: null,
          events_json: m.eventsJson !== undefined ? m.eventsJson : m.events === undefined ? null : JSON.stringify(m.events),
          attachments_json: null,
          run_id: m.runId === undefined ? "run-1" : m.runId,
          run_status: m.runStatus === undefined ? "running" : m.runStatus,
          position: m.position,
          created_at: T0,
          started_at: null,
          ended_at: m.endedAt ?? null,
        })
        .execute()
    );
  }
}

async function row(kernel: ChatKernel, id: string) {
  const found = await kernel.run((db) =>
    db.selectFrom("ai_chat_messages").select(["content", "events_json", "run_status", "ended_at"]).where("id", "=", id).executeTakeFirstOrThrow()
  );
  return { ...found, events: found.events_json === null ? null : JSON.parse(found.events_json), ended_at: found.ended_at === null ? null : Number(found.ended_at) };
}

async function chatUpdatedAt(kernel: ChatKernel): Promise<number> {
  const found = await kernel.run((db) => db.selectFrom("ai_chats").select("updated_at").where("id", "=", "c1").executeTakeFirstOrThrow());
  return Number(found.updated_at);
}

const settlement = (content: string, overrides: Partial<RunRef> = {}) => ({
  ...RUN,
  ...overrides,
  status: "succeeded" as const,
  content,
  events: [{ kind: "text" as const, text: content }],
  endedAt: T0 + 5_000,
});

describeEachChatDialect("ChatRunLedger", (kernel) => ({ kernel, ledger: createChatRunLedger({ store: kernel }) }), (make) => {
  test("a durable settlement attributes one finish event to the saved owner and ignores duplicate settlements", async t => {
    const { kernel } = make();
    const tracker = { ...createNoopTracker({}) };
    const capture = t.mock.method(tracker, "capture");
    const errors = t.mock.method(tracker, "error");
    const ledger = createChatRunLedger({ store: kernel }, { tracker });
    const history = createTenantScopedChatStore({ db: kernel, principal: { kind: "user", workspaceId: "ws", userId: "u" } }, { ledger });
    await history.create({ id: "c1" });
    const accepted = await ledger.durable!.accept({ ...RUN, principalId: "u", workspaceId: "ws", now: T0, request: { contextRef: "{}" } }, {});
    assert.equal(accepted?.runId, "run-1");

    assert.equal(await ledger.settle(settlement("Final")), true);
    assert.equal((await row(kernel, "a1")).content, "Final");
    assert.equal((await row(kernel, "a1")).run_status, "succeeded");
    assert.deepEqual(capture.mock.calls.map(call => call.arguments), [[
      { name: "assistant_run_finished", userId: "u" },
      { properties: { chatSurface: "admin", logicalRunId: "a1", outcome: "succeeded", eventId: "assistant-finish:a1" } },
    ]]);

    assert.equal(await ledger.settle(settlement("Late overwrite")), false);
    assert.equal((await row(kernel, "a1")).content, "Final");
    assert.equal(capture.mock.callCount(), 1);
    assert.equal(errors.mock.callCount(), 0);
  });

  test("a guest settlement commits without attributing its session hash to an analytics user", async t => {
    const { kernel } = make();
    const tracker = { ...createNoopTracker({}) };
    const capture = t.mock.method(tracker, "capture");
    const errors = t.mock.method(tracker, "error");
    const ledger = createChatRunLedger({ store: kernel }, { tracker });
    await seed(kernel, [{ id: "a1", content: "Stub", position: 0 }]);
    await kernel.run(db => db.updateTable("ai_chats").set({ owner_kind: "guest", owner_id: "hashed-guest-session" }).where("id", "=", "c1").execute());
    assert.equal((await ledger.durable!.find({ runId: "run-1" }, {}))?.principalId, null);

    assert.equal(await ledger.settle(settlement("Final")), true);
    assert.deepEqual(await row(kernel, "a1"), {
      content: "Final", events_json: JSON.stringify([{ kind: "text", text: "Final" }]),
      events: [{ kind: "text", text: "Final" }], run_status: "succeeded", ended_at: T0 + 5_000,
    });
    assert.equal(capture.mock.callCount(), 0);
    assert.equal(errors.mock.callCount(), 0);
  });

  test("an attribution read failure after commit preserves the settlement and redacts its diagnostic", async t => {
    const { kernel } = make();
    await seed(kernel, [{ id: "a1", content: "Stub", position: 0 }]);
    const failure = new Error("attribution storage offline password=SETTLEMENT_CANARY");
    let committed = false;
    // Fail only reads after the real settlement transaction has committed.
    const failing: ChatKernel = {
      ...kernel,
      transaction: async body => {
        const result = await kernel.transaction(body);
        committed = true;
        return result;
      },
      run: async body => {
        if (committed) throw failure;
        return kernel.run(body);
      },
    };
    const tracker = { ...createNoopTracker({}) };
    const errors = t.mock.method(tracker, "error");
    const capture = t.mock.method(tracker, "capture");
    const ledger = createChatRunLedger({ store: failing }, { tracker });

    assert.equal(await ledger.settle(settlement("Final")), true);
    assert.equal(committed, true);
    assert.equal((await row(kernel, "a1")).content, "Final");
    assert.equal((await row(kernel, "a1")).run_status, "succeeded");
    assert.equal(errors.mock.callCount(), 1);
    const reported = errors.mock.calls[0]!.arguments[0].error;
    assert.ok(reported instanceof Error);
    assert.match(reported.message, /^Run analytics attribution lookup could not complete\./);
    assert.match(reported.message, /attribution storage offline/);
    assert.doesNotMatch(reported.message, /SETTLEMENT_CANARY/);
    assert.deepEqual(errors.mock.calls[0]!.arguments[1], { context: { operation: "assistant.run.product-event" } });
    assert.equal(capture.mock.callCount(), 0);
  });

  test("checkpoint persists repeated Claude tool IDs once and retains saved tool progress", async () => {
    const { kernel, ledger } = make();
    const call = { kind: "tool_use", id: "claude-1", name: "search_tools", input: { query: "family" } } as const;
    const distinct = { ...call, id: "claude-2" };
    const result = { kind: "tool_result", toolUseId: call.id, content: "found", isError: false } as const;
    await seed(kernel, [{ id: "a1", position: 0, events: [call, call, distinct, result] }]);
    const incoming: AgentEvent[] = [call, { ...call, input: { query: "wrapper replay" } }, { kind: "text", text: "Half" }];

    assert.equal(await ledger.checkpoint({ ...RUN, content: "Half", events: incoming }), true);
    assert.deepEqual((await row(kernel, "a1")).events, [call, incoming[2], distinct, result]);
  });

  for (const shorterReplay of [false, true]) {
    test(`settle deduplicates tool IDs after merging checkpoints (shorter replay: ${shorterReplay})`, async () => {
      const { kernel, ledger } = make();
      const call = { kind: "tool_use", id: "claude-1", name: "search_tools", input: { query: "family" } } as const;
      const replay = { ...call, input: { query: "wrapper replay" } };
      const distinct = { ...call, id: "claude-2" };
      const result = { kind: "tool_result", toolUseId: call.id, content: "found", isError: false } as const;
      const text = { kind: "text", text: "Saved answer" } as const;
      await seed(kernel, [{ id: "a1", position: 0, content: text.text, events: [text, call, replay, distinct, result] }]);
      const content = shorterReplay ? "" : text.text;
      const events: AgentEvent[] = shorterReplay ? [call, replay] : [text, call, replay, result];

      assert.equal(await ledger.settle({ ...settlement(content), events }), true);
      const saved = await row(kernel, "a1");
      assert.equal(saved.content, text.text);
      assert.equal(saved.run_status, "succeeded");
      assert.deepEqual(saved.events, shorterReplay ? [text, call, distinct, result] : [text, call, result, distinct]);
    });
  }

  test("settle writes the final state once and touches the conversation; later settles are ignored", async () => {
    const { kernel, ledger } = make();
    await seed(kernel, [{ id: "a1", content: "", position: 0 }]);

    assert.equal(await ledger.settle(settlement("Final")), true);
    assert.deepEqual(await row(kernel, "a1"), {
      content: "Final",
      events_json: JSON.stringify([{ kind: "text", text: "Final" }]),
      events: [{ kind: "text", text: "Final" }],
      run_status: "succeeded",
      ended_at: T0 + 5_000,
    });
    assert.equal(await chatUpdatedAt(kernel), T0 + 5_000);

    assert.equal(await ledger.settle({ ...settlement("Second"), endedAt: T0 + 9_000 }), false);
    assert.equal((await row(kernel, "a1")).content, "Final");
    assert.equal(await chatUpdatedAt(kernel), T0 + 5_000, "a refused settle must not touch the conversation");
  });

  test("settle refuses another run id, a user row, and an unknown row", async () => {
    const { kernel, ledger } = make();
    await seed(kernel, [
      { id: "a1", content: "stub", position: 0 },
      { id: "u1", role: "user", content: "hi", runId: "run-1", runStatus: null, position: 1 },
    ]);
    assert.equal(await ledger.settle(settlement("x", { runId: "run-2" })), false);
    assert.equal(await ledger.settle(settlement("x", { messageId: "u1" })), false);
    assert.equal(await ledger.settle(settlement("x", { messageId: "nope" })), false);
    assert.equal((await row(kernel, "a1")).content, "stub");
    assert.equal((await row(kernel, "u1")).content, "hi");
  });

  test("unlessSettled runs the write while unsettled and skips it once settled", async () => {
    const { kernel, ledger } = make();
    await seed(kernel, [{ id: "a1", content: "", position: 0 }]);

    assert.deepEqual(await ledger.unlessSettled({ run: RUN, write: async () => "wrote" }), { written: true, value: "wrote" });
    // An unknown row counts as unsettled (the browser's first save of a turn).
    assert.deepEqual(await ledger.unlessSettled({ run: { ...RUN, messageId: "new" }, write: async () => 1 }), { written: true, value: 1 });

    await ledger.settle(settlement("Final"));
    let called = false;
    assert.deepEqual(
      await ledger.unlessSettled({ run: RUN, write: async () => {
        called = true;
      } }),
      { written: false }
    );
    assert.equal(called, false);
    // A retry: the same message under a new run id is a new turn.
    assert.deepEqual(await ledger.unlessSettled({ run: { ...RUN, runId: "run-2" }, write: async () => "retry" }), { written: true, value: "retry" });
  });

  test("a write that throws inside unlessSettled rolls back everything it wrote", async () => {
    const { kernel, ledger } = make();
    await seed(kernel, [{ id: "a1", content: "stub", position: 0 }]);
    await assert.rejects(
      ledger.unlessSettled({ run: RUN, write: async () => {
        await kernel.run((db) => db.updateTable("ai_chat_messages").set({ content: "half" }).where("id", "=", "a1").execute());
        throw new Error("boom");
      } }),
      /boom/
    );
    assert.equal((await row(kernel, "a1")).content, "stub");
  });

  test("checkpoint saves progress without changing the status, and never touches a settled row", async () => {
    const { kernel, ledger } = make();
    await seed(kernel, [{ id: "a1", content: "", position: 0 }]);
    const progress = { ...RUN, content: "Half", events: [{ kind: "text" as const, text: "Half" }] };

    assert.equal(await ledger.checkpoint(progress), true);
    assert.deepEqual(await row(kernel, "a1"), {
      content: "Half",
      events_json: JSON.stringify([{ kind: "text", text: "Half" }]),
      events: [{ kind: "text", text: "Half" }],
      run_status: "running",
      ended_at: null,
    });
    assert.equal(await ledger.checkpoint({ ...progress, runId: "run-2", content: "other" }), false);

    await ledger.settle(settlement("Final"));
    assert.equal(await ledger.checkpoint({ ...progress, content: "late" }), false);
    assert.equal((await row(kernel, "a1")).content, "Final");
  });

  test("checkpoint marks a queued row running: a run that is streaming must not read as queued", async () => {
    const { kernel, ledger } = make();
    await seed(kernel, [{ id: "a1", content: "", runStatus: "queued", position: 0 }]);

    assert.equal(await ledger.checkpoint({ ...RUN, content: "Half", events: [{ kind: "text", text: "Half" }] }), true);
    assert.equal((await row(kernel, "a1")).run_status, "running");

    await ledger.settle(settlement("Final"));
    assert.equal((await row(kernel, "a1")).run_status, "succeeded");
  });

  test("boot cancels unfinished rows when a recovery port is unavailable, preserving saved work", async () => {
    const { kernel, ledger } = make();
    await seed(kernel, [
      { id: "a1", content: "Partial", events: [{ kind: "text", text: "Partial" }], position: 0 },
      { id: "a2", content: "", runStatus: "queued", runId: "byok:x", position: 1 },
      { id: "a3", content: "Done", runStatus: "succeeded", position: 2 },
      { id: "u1", role: "user", content: "hi", runStatus: "running", position: 3 },
    ]);
    assert.equal(await ledger.reconcileInterrupted({ now: T0 + 7 }), 2);
    assert.equal((await row(kernel, "a1")).run_status, "canceled");
    assert.equal((await row(kernel, "a1")).content, "Partial");
    assert.deepEqual((await row(kernel, "a1")).events, [{ kind: "text", text: "Partial" }, { kind: "status", label: "Stopped. Saved work is above." }]);
    assert.equal((await row(kernel, "a1")).ended_at, T0 + 7);
    assert.equal((await row(kernel, "a2")).run_status, "canceled");
    assert.equal(await ledger.reconcileInterrupted({ now: T0 + 8 }), 0);
    assert.equal((await row(kernel, "a3")).run_status, "succeeded");
    assert.equal((await row(kernel, "u1")).run_status, "running");
  });

  test("reconcileInterrupted offers the stored owner and stub to recovery and keeps adopted rows running", async () => {
    const { kernel, ledger } = make();
    await seed(kernel, [
      { id: "a1", content: "Partial", events: [{ kind: "text", text: "Partial" }], position: 0 },
      { id: "a2", runId: "byok:x", runStatus: "queued", position: 1 },
    ]);
    const seen: unknown[] = [];
    assert.equal(await ledger.reconcileInterrupted({ now: T0 + 7 }, { recover: async (input) => {
      seen.push(input);
      return input.message.runId === "run-1";
    } }), 2);
    assert.deepEqual(seen, [
      { principalId: "u", conversationId: "c1", message: { id: "a1", role: "assistant", content: "Partial", events: [{ kind: "text", text: "Partial" }], runId: "run-1", runStatus: "running" } },
      { principalId: "u", conversationId: "c1", message: { id: "a2", role: "assistant", content: "", events: [], runId: "byok:x", runStatus: "queued" } },
    ]);
    assert.equal((await row(kernel, "a1")).run_status, "running");
    assert.equal((await row(kernel, "a1")).content, "Partial");
    // A row the recovery port cannot adopt receives the same terminal fallback as an orphan.
    assert.deepEqual(await row(kernel, "a2"), {
      content: "", events_json: JSON.stringify([{ kind: "status", label: "Stopped. Saved work is above." }]),
      events: [{ kind: "status", label: "Stopped. Saved work is above." }], run_status: "canceled", ended_at: T0 + 7,
    });
  });

  test("reconcileInterrupted cannot cancel a retry that replaced the probed run", async () => {
    const { kernel, ledger } = make();
    await seed(kernel, [{ id: "a1", position: 0 }]);
    assert.equal(await ledger.reconcileInterrupted({ now: T0 + 7 }, { recover: async () => {
      await kernel.run((db) => db.updateTable("ai_chat_messages").set({ run_id: "run-new", content: "New answer" }).where("id", "=", "a1").execute());
      return false;
    } }), 0);
    assert.equal((await row(kernel, "a1")).run_status, "running");
    assert.equal((await row(kernel, "a1")).content, "New answer");
    assert.equal((await row(kernel, "a1")).ended_at, null);
  });

  test("reconcileInterrupted preserves a checkpoint written during the daemon probe", async () => {
    const { kernel, ledger } = make();
    await seed(kernel, [{ id: "a1", position: 0 }]);
    assert.equal(await ledger.reconcileInterrupted({ now: T0 + 7 }, { recover: async () => {
      assert.equal(await ledger.checkpoint({ ...RUN, content: "Latest", events: [{ kind: "text", text: "Latest" }] }), true);
      return false;
    } }), 1);
    assert.equal((await row(kernel, "a1")).content, "Latest");
    assert.deepEqual((await row(kernel, "a1")).events, [{ kind: "text", text: "Latest" }, { kind: "status", label: "Stopped. Saved work is above." }]);
    assert.equal((await row(kernel, "a1")).run_status, "canceled");
  });

  test("boot cancellation fences a missing run id when acceptance supplies one during discovery", async () => {
    const { kernel, ledger } = make();
    await seed(kernel, [{ id: "a1", runId: null, position: 0 }]);
    assert.equal(await ledger.reconcileInterrupted({ now: T0 + 7 }, { recover: async () => {
      await kernel.run((db) => db.updateTable("ai_chat_messages").set({ run_id: "accepted", content: "Accepted answer" }).where("id", "=", "a1").execute());
      return false;
    } }), 0);
    assert.equal((await row(kernel, "a1")).run_status, "running");
    assert.equal((await row(kernel, "a1")).content, "Accepted answer");
  });

  test("a browser restart notice cannot terminalize a live daemon row or erase its checkpoint", async () => {
    const { kernel, ledger } = make();
    await seed(kernel, [{ id: "a1", content: "Latest", events: [{ kind: "text", text: "Latest" }], position: 0 }]);
    const store = createTenantScopedChatStore({ db: kernel, principal: { kind: "user", workspaceId: "ws", userId: "u" } }, { ledger: ledger });
    const saved = await store.appendMessage({ conversationId: "c1", message: {
      id: "a1", role: "assistant", runId: "run-1", runStatus: "failed", content: "Stale", events: [{ ...RESTART_NOTICE, kind: "status" as const }], endedAt: T0 + 1,
    } });
    assert.equal(saved?.runStatus, "running");
    assert.equal(saved?.content, "Latest");
    assert.deepEqual(saved?.events, [{ kind: "text", text: "Latest" }]);
    assert.equal((await row(kernel, "a1")).ended_at, null);
    assert.equal(await ledger.settle(settlement("Recovered answer")), true);
    assert.equal((await row(kernel, "a1")).content, "Recovered answer");
    assert.equal((await row(kernel, "a1")).run_status, "succeeded");
  });

  test("two concurrent settles of one run: exactly one wins, and the row holds the winner", async () => {
    const { kernel, ledger } = make();
    await seed(kernel, [{ id: "a1", content: "", position: 0 }]);
    const results = await Promise.all([ledger.settle(settlement("From finalizer")), ledger.settle(settlement("From browser"))]);
    assert.equal(results.filter(Boolean).length, 1);
    const winner = results[0] ? "From finalizer" : "From browser";
    assert.equal((await row(kernel, "a1")).content, winner);
  });

  test("a browser save racing the finalizer's settle never overwrites the settled answer", async () => {
    const { kernel, ledger } = make();
    await seed(kernel, [{ id: "a1", content: "", position: 0 }]);
    // The browser's late save: a terminal "run forgotten" with no events, written only while unsettled.
    const browserSave = ledger.unlessSettled({ run: RUN, write: async () => {
      await kernel.run((db) =>
        db.updateTable("ai_chat_messages").set({ content: "", events_json: "[]", run_status: "failed" }).where("id", "=", "a1").execute()
      );
      return "browser";
    } });
    const finalizer = ledger.settle(settlement("The answer"));
    const [browser, settled] = await Promise.all([browserSave, finalizer]);
    // Whichever took the run's lock first wins; the other must be a no-op.
    assert.equal(browser.written !== settled, true, "exactly one of the two writes may land");
    const final = await row(kernel, "a1");
    assert.equal(final.content, settled ? "The answer" : "");
  });
});

describeEachChatDialect("Run ledger attribution failure", kernel => ({ kernel }), make => {
  test("a committed settlement retains its result after redacted attribution failure", async t => {
    const { kernel } = make();
    const runtime = await import("@jini-ai/chat/store/runtime");
    const reports: { error: Error; context: unknown }[] = [];
    t.mock.module("@jini-ai/chat/store/runtime", { namedExports: { ...runtime, createChatRunLedger: () => ({
      settle: async () => true,
      durable: { find: async () => { throw new Error("attribution context password=ATTRIBUTION_CANARY"); } },
    }) } });
    const modulePath = "../run-ledger.js?attribution-failure";
    const { createChatRunLedger: create } = await import(modulePath);
    const tracker = { error: ({ error }: { error: Error }, context: unknown) => reports.push({ error, context }) };
    const ledger = create({ store: kernel }, { tracker });
    assert.equal(await ledger.settle(settlement("Done")), true);
    assert.equal(reports.length, 1);
    assert.match(reports[0]!.error.message, /attribution context/);
    assert.doesNotMatch(reports[0]!.error.message, /ATTRIBUTION_CANARY/);
    assert.deepEqual(reports[0]!.context, { context: { operation: "assistant.run.product-event" } });
  });
});

Do not read AGENTS.md, CLAUDE.md or AI-Dev-Shop bootstrap files. Go straight to the task.

# Task: judge and apply an architect's design for Tovu feature #36 (Continue in new chat / fork from message)

Repo: AINSEP/Tovu. Fetch origin and base your work on origin/fix/jini-0715-wiring (main + Jini 0.7.15 installed); your cloud checkout may be stale. The coordinator (a Claude reviewer) reviews your diff before it is merged. Do not touch files outside this feature.

The feature brief given to the architect (Subquadratic Savant, which only read a code snapshot and could not run anything):


<brief>
#36 "Continue in new chat" (fork from message) in the Tovu admin assistant. Jini's ChatPane (in @jini-ai/chat, next release) exposes:
  onForkFromMessage?: ((input: { messageId: string; sessionId: string }) => void) | undefined
  "Shows a split-arrow fork button beside Copy on each message. The host opens a new chat seeded with a short summary and a link back to this one. Omit it and no button renders."
The admin shell (@jini-ai admin-shell) will forward this prop from the host. The turn-cap notice ("Continue in new chat") must use the same action. Tovu has no fork-from-message action today. Design and implement the Tovu side: the server action/route (or reuse of an existing chat-session API) that creates the new session seeded with a short summary of the conversation up to messageId plus a link back to the source session; the admin hook/wiring that passes onForkFromMessage and switches the dock to the new session; permission/ownership checks; tests. Keep summary generation cheap (no whole-history hot reads: bound what is read).

</brief>


The architect's answer (plan + diffs/new files): 

<design>
## 1. PLAN

```
PLAN

Where it lives, and why that layer
- Admin side, in components/AssistantDock: the source transcript is already in the dock
  (UseAssistantChats.initialMessages), so summarizing up to one message costs no extra
  history read. A server route would have to load the chat again -- the whole-history hot
  read this feature must avoid.
- The server keeps only the ordinary chat-session create through the existing
  per-principal chat store (createTenantScopedChatStore / the chats port). No bespoke route.
- Ownership reuses the dock's existing owned-chat lookup (lookupOwnedConversation), not a
  new check. The store's principal scope stays the real authority; the dock check is UX.

Data flow
1. ChatPane, or the turn-cap notice, calls onForkFromMessage({ messageId, sessionId }).
2. The dock handler resolves the source session through the owned-chat lookup.
3. planForkFromMessage reads at most FORK_SUMMARY_LIMITS.maxMessages rows ending at
   messageId from the loaded transcript, caps each row and the whole summary, and builds
   the seed text plus a chat-list title.
4. The injected opener creates the session with that seed and makes it active, so the
   dock re-renders on the new activeId. A second click while it opens is deduped.
5. The turn-cap notice calls the same handler -- one action, two entrances.

Files (this slice)
- NEW apps/admin/src/components/AssistantDock/fork-from-message.ts -- bounded summary,
  seed text, refusal copy, dedupe handler factory.
- NEW apps/admin/src/components/AssistantDock/__tests__/fork-from-message.unit.test.ts --
  vitest coverage of the bounds, refusals, seed and dedupe.

Remaining slices (each needs an API absent from the supplied text)
- S2 admin wiring: AssistantDock.tsx + hooks/fork-from-message.hooks.ts -- pass
  onForkFromMessage into the pane and bind the opener to UseAssistantChats' create+activate.
- S3 server: only if no existing chats API can create with a seed; a thin route in
  apps/website/src/server/inbound/admin-http/routes/assistant/ over the same chat store.
- S4 shell forwarding: the @jini-ai admin-shell binding that hands onForkFromMessage to
  ChatPane, and the turn-cap notice reusing it (ships with the Jini release).

Risks
- Unbounded read or prompt: three caps (rows, per row, total); tests pin each.
- Forking another admin's chat: one non-disclosing refusal, same text for foreign and gone.
- Duplicate sessions from a double click or the notice racing the button: in-flight dedupe.
- Seed injection: the summary is labelled data; the new chat keeps the same principal and
  tool policy as any other chat.
- Stale turn-cap notice: an empty session id or href is refused like a missing chat.

Must NOT change
- AssistantDock's existing exports and bindings; the chat store's principal scoping
  (createTenantScopedChatStore owns whose history it is); any publish/export path.
- No new npm dependency, no second model call for the summary.
```

## 2. FILES

No supplied file is changed. The two facts the wiring needs — the `UseAssistantChats` create/activate API and the admin-shell prop name for `onForkFromMessage` — are not in the supplied text, and editing `AssistantDock.tsx` against a guessed API would be worse than stopping at the seam. This slice is the complete, tested policy layer that the S2 binding calls.

### NEW `apps/admin/src/components/AssistantDock/fork-from-message.ts`

```ts
/**
 * @file The Tovu policy half of "Continue in new chat" (fork from one message): a bounded summary,
 * the seed text for the new chat and the refusal copy, plus the handler factory the dock's
 * `onForkFromMessage` binds to once the session create/activate call is wired.
 *
 * Why the summary is built here from messages already on screen, never on the server: the dock
 * already holds the transcript (`UseAssistantChats.initialMessages`), so reading up to one message
 * costs no extra history read. A server route would have to load the chat again -- exactly the
 * whole-history hot read this feature must avoid. The server's part stays the ordinary
 * per-principal chat-session create.
 *
 * No imports on purpose: text shaping and policy only, so it runs unchanged in the admin bundle
 * and under vitest.
 */

/** One transcript row, as much as this module reads of it. */
export interface ForkableMessage {
  readonly id: string;
  readonly role: string;
  readonly content: string;
}

/** Every bound this module applies. Exported so tests pin them instead of restating numbers. */
export const FORK_SUMMARY_LIMITS = Object.freeze({
  /** The tail ending at the forked message: the intent line plus about four turns. */
  maxMessages: 12,
  /** One pasted stack trace or document must not become the whole summary. */
  maxMessageChars: 2_000,
  /** The seed is the new chat's first message; keep it well under a prompt. */
  maxSummaryChars: 2_000,
  /** A chat-list label, not a summary. */
  maxTitleChars: 60,
  /** The opening ask, carried even when a long chat pushed it out of the tail window. */
  maxIntentChars: 300,
});
export type ForkSummaryLimits = typeof FORK_SUMMARY_LIMITS;

/** Why a fork did not happen. `not-available` covers both "not yours" and "gone" on purpose. */
export type ForkRefusalReason = "not-available" | "empty" | "busy" | "open-failed";

/**
 * One plain-language refusal per reason. Ownership and a missing message share `not-available`:
 * telling a caller "that chat exists but isn't yours" would confirm someone else's chat id (the
 * same non-disclosure posture as ADMIN_APPROVAL_EXPIRED).
 * @complexity O(1).
 */
export function forkRefusalMessage({ reason }: { reason: ForkRefusalReason }, _optional: Record<string, never> = {}): string {
  switch (reason) {
    case "empty": return "This chat has no text to carry over yet. Send a message first, then continue in a new chat.";
    case "busy": return "The new chat is already opening. Give it a moment.";
    case "open-failed": return "Couldn't open the new chat. Try again, or start one from the chat list.";
    default: return "That chat isn't available. Open it from your chat list and try again.";
  }
}

/** Cuts to at most `maxChars`, ellipsis included, so a caller's limit is a real ceiling. */
function capText({ text, maxChars }: { text: string; maxChars: number }, _optional: Record<string, never> = {}): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 1))}…`;
}

/** One message's text, whitespace collapsed and capped; null for a row with no usable text. */
function boundedText({ message, maxChars }: { message: ForkableMessage; maxChars: number }, _optional: Record<string, never> = {}): string | null {
  if (typeof message?.content !== "string") return null;
  const text = message.content.replace(/\s+/g, " ").trim();
  return text.length === 0 ? null : capText({ text, maxChars });
}

/** How a role reads inside the summary; an unknown role keeps its own name rather than vanishing. */
function roleLabel({ role }: { role: string }, _optional: Record<string, never> = {}): string {
  if (role === "user") return "Person";
  if (role === "assistant") return "Assistant";
  return role || "Message";
}

/**
 * The bounded window this module reads: at most `maxMessages` rows ending at `messageId`.
 * @returns null when the message is not in the loaded transcript (a stale notice, another chat).
 * @complexity O(n) scan of the already-loaded array, O(maxMessages) copy; no I/O.
 */
export function messagesUpTo(
  { messages, messageId }: { messages: readonly ForkableMessage[]; messageId: string },
  limits: ForkSummaryLimits = FORK_SUMMARY_LIMITS,
): { readonly read: readonly ForkableMessage[]; readonly start: number } | null {
  const target = messages.findIndex((message) => message?.id === messageId);
  if (target < 0) return null;
  const start = Math.max(0, target + 1 - limits.maxMessages);
  return { read: messages.slice(start, target + 1), start };
}

/** The chat's opening ask, found by scanning the loaded array (no extra read) and capped. */
function firstUserIntent(
  { messages, target, maxChars }: { messages: readonly ForkableMessage[]; target: number; maxChars: number },
  _optional: Record<string, never> = {},
): { readonly index: number; readonly text: string } | null {
  for (let index = 0; index <= target; index += 1) {
    const message = messages[index];
    if (message?.role !== "user") continue;
    const text = boundedText({ message, maxChars });
    if (text) return { index, text };
  }
  return null;
}

export type ForkSummaryResult =
  | { readonly ok: true; readonly summary: string; readonly title: string; readonly messageCount: number }
  | { readonly ok: false; readonly reason: "not-available" | "empty" };

/**
 * A short, deterministic summary of the chat up to (and including) `messageId`.
 * Cheap by construction: only the bounded tail is read in full, the intent line is capped, and the
 * joined text is capped again. No model call, no history read.
 * @complexity O(n) scan of the loaded array plus O(maxMessages * maxMessageChars) text work.
 */
export function summarizeUpToMessage(
  { messages, messageId }: { messages: readonly ForkableMessage[]; messageId: string },
  limits: ForkSummaryLimits = FORK_SUMMARY_LIMITS,
): ForkSummaryResult {
  const window = messagesUpTo({ messages, messageId }, limits);
  if (!window) return { ok: false, reason: "not-available" };
  const lines = window.read.flatMap((message) => {
    const text = boundedText({ message, maxChars: limits.maxMessageChars });
    return text ? [`${roleLabel({ role: message.role })}: ${text}`] : [];
  });
  const intent = firstUserIntent({ messages, target: window.start + window.read.length - 1, maxChars: limits.maxIntentChars });
  if (lines.length === 0 && !intent) return { ok: false, reason: "empty" };
  // A long chat's opening ask falls out of the tail; carry it once. Inside the window it already
  // has its own line, so repeating it would only cost tokens.
  const intentLine = intent && intent.index < window.start ? `Started with: ${intent.text}` : null;
  const summary = capText({ text: [intentLine, ...lines].filter(Boolean).join("\n"), maxChars: limits.maxSummaryChars });
  const title = capText({ text: intent ? `Continue: ${intent.text}` : "Continued chat", maxChars: limits.maxTitleChars });
  return { ok: true, summary, title, messageCount: window.read.length };
}

/**
 * The new chat's first message: the short summary plus one link back to where it came from.
 * `sourceHref` is passed in already built by the host's deep-link owner -- this module never
 * invents an admin route. The summary is quoted as data, not instructions.
 * @complexity O(summary length).
 */
export function buildForkSeed(
  { summary, sourceSessionId, sourceHref }: { summary: string; sourceSessionId: string; sourceHref: string },
  _optional: Record<string, never> = {},
): string {
  return [
    "This chat continues an earlier conversation, forked from one of its messages.",
    "Summary of the earlier chat up to that point:",
    summary,
    "",
    `Earlier chat: ${sourceHref}`,
    `Earlier session id: ${sourceSessionId}`,
  ].join("\n");
}

/** Everything a fork needs from the dock: the loaded transcript, the clicked message and the
 *  host's owned-chat answer. */
export interface ForkRequest {
  readonly messages: readonly ForkableMessage[];
  readonly messageId: string;
  readonly sessionId: string;
  /** Built by the host's existing deep-link helper from the source session. */
  readonly sourceHref: string;
  /** True only when the dock's owned-chat lookup says this session is the caller's. */
  readonly owned: boolean;
}

export type ForkPlan =
  | { readonly ok: true; readonly title: string; readonly seedText: string; readonly sourceSessionId: string; readonly messageCount: number }
  | { readonly ok: false; readonly reason: ForkRefusalReason; readonly message: string };

/**
 * Decides and prepares one fork. Never creates anything: the handler below does that.
 * @complexity The summary's own cost, once.
 */
export function planForkFromMessage(request: ForkRequest, limits: ForkSummaryLimits = FORK_SUMMARY_LIMITS): ForkPlan {
  // One refusal for "not yours" and "gone": never confirm another person's chat id. A blank
  // session or href means the notice is stale, which reads the same way to the person.
  if (!request.owned || !request.sessionId.trim() || !request.sourceHref.trim()) {
    return { ok: false, reason: "not-available", message: forkRefusalMessage({ reason: "not-available" }) };
  }
  const summarized = summarizeUpToMessage({ messages: request.messages, messageId: request.messageId }, limits);
  if (!summarized.ok) return { ok: false, reason: summarized.reason, message: forkRefusalMessage({ reason: summarized.reason }) };
  return {
    ok: true,
    title: summarized.title,
    seedText: buildForkSeed({ summary: summarized.summary, sourceSessionId: request.sessionId, sourceHref: request.sourceHref }),
    sourceSessionId: request.sessionId,
    messageCount: summarized.messageCount,
  };
}

/** Opens the new chat and makes it the dock's active one; the dock supplies the real one. */
export interface ForkSessionOpener {
  open(required: { title: string; seedText: string; sourceSessionId: string }, optional?: Record<string, never>): Promise<{ sessionId: string } | null>;
}

export type ForkOutcome = { readonly ok: true; readonly sessionId: string } | { readonly ok: false; readonly reason: ForkRefusalReason; readonly message: string };

/**
 * The handler the dock's `onForkFromMessage` binds to.
 *
 * One in-flight fork per (session, message): the button can be double-clicked, and the turn-cap
 * notice can fire while a fork is opening, but a second identical request must not create a
 * second chat. `open` is injected so this policy never depends on the chats API's shape; the dock
 * binds it to create-then-activate, which is also what switches the pane to the new session.
 * @complexity O(plan cost) once per request; the in-flight set holds one key per click path.
 */
export function createForkFromMessageHandler(
  { open, plan = planForkFromMessage }: { open: ForkSessionOpener["open"]; plan?: typeof planForkFromMessage },
  _optional: Record<string, never> = {},
): (request: ForkRequest) => Promise<ForkOutcome> {
  const inFlight = new Set<string>();
  return async (request) => {
    const key = JSON.stringify([request.sessionId, request.messageId]);
    if (inFlight.has(key)) return { ok: false, reason: "busy", message: forkRefusalMessage({ reason: "busy" }) };
    inFlight.add(key);
    try {
      const planned = plan(request);
      if (!planned.ok) return { ok: false, reason: planned.reason, message: planned.message };
      const opened = await open({ title: planned.title, seedText: planned.seedText, sourceSessionId: planned.sourceSessionId });
      if (opened) return { ok: true, sessionId: opened.sessionId };
      return { ok: false, reason: "open-failed", message: forkRefusalMessage({ reason: "open-failed" }) };
    } catch (error) {
      // A click handler must not reject: report the cause where operators look and tell the person
      // what to do instead.
      console.error("[AssistantDock] opening the forked chat failed", error);
      return { ok: false, reason: "open-failed", message: forkRefusalMessage({ reason: "open-failed" }) };
    } finally {
      inFlight.delete(key);
    }
  };
}
```

### NEW `apps/admin/src/components/AssistantDock/__tests__/fork-from-message.unit.test.ts`

```ts
import { describe, expect, it, vi } from "vitest";

import {
  FORK_SUMMARY_LIMITS,
  createForkFromMessageHandler,
  forkRefusalMessage,
  messagesUpTo,
  planForkFromMessage,
  summarizeUpToMessage,
  type ForkableMessage,
} from "../fork-from-message";

const line = (id: string, role: string, content: string): ForkableMessage => ({ id, role, content });

/** A chat long enough that the target sits far past the tail window. */
const longChat = (count: number): ForkableMessage[] =>
  Array.from({ length: count }, (_, index) => line(`m${index}`, index % 2 === 0 ? "user" : "assistant", `turn ${index} ${"x".repeat(2_500)}`));

/** Stand-in for the host's deep link; this module never builds one. */
const sourceHref = "https://admin.example/assistant/chat-1";

describe("messagesUpTo", () => {
  it("returns null for a message that is not in the loaded transcript", () => {
    expect(messagesUpTo({ messages: [line("a", "user", "hi")], messageId: "missing" })).toBeNull();
  });

  it("reads at most the bounded tail ending at the message", () => {
    const bounded = messagesUpTo({ messages: longChat(40), messageId: "m30" });
    expect(bounded?.read).toHaveLength(FORK_SUMMARY_LIMITS.maxMessages);
    expect(bounded?.read.at(-1)?.id).toBe("m30");
    expect(bounded?.start).toBe(31 - FORK_SUMMARY_LIMITS.maxMessages);
  });
});

describe("summarizeUpToMessage", () => {
  it("never reads past the forked message", () => {
    const messages = [line("a", "user", "Build a store"), line("b", "assistant", "Done"), line("c", "user", "AFTER-FORK"), line("d", "assistant", "later")];
    const result = summarizeUpToMessage({ messages, messageId: "b" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.summary).not.toContain("AFTER-FORK");
    expect(result.summary).not.toContain("later");
  });

  it("keeps the opening ask when a long chat pushed it out of the tail", () => {
    const messages = [line("first", "user", "Build a bookstore"), ...longChat(40)];
    const result = summarizeUpToMessage({ messages, messageId: "m39" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.summary).toContain("Started with: Build a bookstore");
  });

  it("caps the whole summary and the number of rows read", () => {
    const result = summarizeUpToMessage({ messages: longChat(80), messageId: "m79" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.summary.length).toBeLessThanOrEqual(FORK_SUMMARY_LIMITS.maxSummaryChars);
    expect(result.messageCount).toBeLessThanOrEqual(FORK_SUMMARY_LIMITS.maxMessages);
  });

  it("caps one long message instead of pasting it whole", () => {
    const result = summarizeUpToMessage(
      { messages: [line("a", "user", "y".repeat(9_000))], messageId: "a" },
      { ...FORK_SUMMARY_LIMITS, maxSummaryChars: 10_000 },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.summary).toContain("…");
    expect(result.summary).not.toContain("y".repeat(FORK_SUMMARY_LIMITS.maxMessageChars));
  });

  it("refuses an empty window instead of seeding an empty chat", () => {
    expect(summarizeUpToMessage({ messages: [line("a", "user", "   ")], messageId: "a" })).toEqual({ ok: false, reason: "empty" });
  });

  it("names the chat from the opening ask, capped", () => {
    const ask = "Build a bookstore with events and a blog and a shop and more and more and more";
    const result = summarizeUpToMessage({ messages: [line("a", "user", ask)], messageId: "a" });
    expect(result.ok && result.title.startsWith("Continue: Build a bookstore")).toBe(true);
    expect(result.ok && result.title.length).toBeLessThanOrEqual(FORK_SUMMARY_LIMITS.maxTitleChars);
  });
});

describe("planForkFromMessage", () => {
  const request = { messages: [line("a", "user", "Build a store")], messageId: "a", sessionId: "chat-1", sourceHref };

  it("refuses another person's chat exactly like one that is gone", () => {
    const foreign = planForkFromMessage({ ...request, owned: false });
    const missing = planForkFromMessage({ ...request, owned: true, messageId: "missing" });
    expect(foreign).toEqual({ ok: false, reason: "not-available", message: forkRefusalMessage({ reason: "not-available" }) });
    expect(missing.ok ? null : missing.message).toBe(foreign.ok ? null : foreign.message);
  });

  it("seeds the new chat with the summary and a link back", () => {
    const plan = planForkFromMessage({ ...request, owned: true });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.seedText).toContain(sourceHref);
    expect(plan.seedText).toContain("chat-1");
    expect(plan.seedText).toContain("Build a store");
    expect(plan.title).toContain("Build a store");
  });
});

describe("createForkFromMessageHandler", () => {
  const request = { messages: [line("a", "user", "Build a store")], messageId: "a", sessionId: "chat-1", sourceHref, owned: true };

  it("opens one chat even when the button and the turn-cap notice fire together", async () => {
    let release: (value: { sessionId: string } | null) => void = () => {};
    const open = vi.fn(() => new Promise<{ sessionId: string } | null>((resolve) => { release = resolve; }));
    const fork = createForkFromMessageHandler({ open });
    const first = fork(request);
    await expect(fork(request)).resolves.toEqual({ ok: false, reason: "busy", message: forkRefusalMessage({ reason: "busy" }) });
    release({ sessionId: "chat-2" });
    await expect(first).resolves.toEqual({ ok: true, sessionId: "chat-2" });
    expect(open).toHaveBeenCalledTimes(1);
    // The key is released once the fork settles, so a later fork of the same message works.
    const third = fork(request);
    release({ sessionId: "chat-3" });
    await expect(third).resolves.toEqual({ ok: true, sessionId: "chat-3" });
  });

  it("reports a null open as a plain failure", async () => {
    const fork = createForkFromMessageHandler({ open: async () => null });
    await expect(fork(request)).resolves.toEqual({ ok: false, reason: "open-failed", message: forkRefusalMessage({ reason: "open-failed" }) });
  });

  it("turns a throwing open into the same failure instead of rejecting the click", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const fork = createForkFromMessageHandler({ open: async () => { throw new Error("network"); } });
    await expect(fork(request)).resolves.toEqual({ ok: false, reason: "open-failed", message: forkRefusalMessage({ reason: "open-failed" }) });
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  it("never opens a chat for a refused plan", async () => {
    const open = vi.fn(async () => ({ sessionId: "chat-2" }));
    await createForkFromMessageHandler({ open })({ ...request, owned: false });
    expect(open).not.toHaveBeenCalled();
  });
});
```

## 3. OPEN QUESTIONS

- **Chats create/activate API.** The supplied text shows only `conversations`, `activeId` and `initialMessages` on `UseAssistantChats`. I assumed an opener can create a session with a title and first message and set it active; the S2 hook binds it. If no such method exists, S3 adds a route over the same principal-scoped chat store.
- **Deep link shape.** I assumed the host already has a conversation deep link (`lookupOwnedConversation` is wired in the dock) and passes the built href in. I deliberately did not invent a URL.
- **Turn-cap notice input.** Assumed it supplies the id of the message the cap stopped at plus the active session id, so it can call the same `onForkFromMessage` handler.
- **Admin-shell prop name.** The feature text says the shell forwards the prop; the exact key on the dock binding is not in the supplied text.
- **Session scoping.** Assumed the chat store's principal scope remains the real authorization boundary, with the dock's owned-chat lookup as defense in depth.
- **Seed delivery.** Assumed the seed is the new chat's first user message in the create call, not a later append.
- **Server summary.** None: the summary is built from the already-loaded transcript, so no server read is added at all.
</design>


Do this:
1. JUDGE first, against the real code (read the files it touches and their callers): is each part correct, does it fit existing patterns, does it duplicate an existing helper, is it over-engineered, are paths/APIs real (check node_modules/@jini-ai/*/dist for Jini APIs)? Write a verdict per file: APPLY / APPLY-WITH-CHANGES / REJECT, one line why.
2. APPLY the good parts. Treat the diffs as a draft: adapt them to the real code rather than forcing them. Fix anything wrong. Keep the change minimal; no re-export shims; plain-language user messages; short why-comments.
3. Tests: keep/adjust the architect's tests so they would fail without the change. Do NOT run full test suites (CI runs them). You may run oxlint, the typecheck, and the single new/changed test files.
4. If the feature needs something from Jini that is not published, do not patch node_modules: list it.

Final message: (1) verdict table; (2) files changed; (3) what is left of the feature (next slices); (4) Jini asks; (5) risks the coordinator should check in review.

Note: Jini's onForkFromMessage forwarding is on Jini main and ships in 0.7.16 (not published yet). Build the Tovu side so it works once 0.7.16 lands; list exactly what you need from Jini.

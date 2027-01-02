import assert from "node:assert/strict";
import test from "node:test";
import { redactAdminRunContextRef, redactChatText } from "../credential-chat-intake.js";
import { parseRunStartContextRef } from "../run-start-context.js";
import { CREDENTIAL_PASTE_MODEL_NOTE } from "../credential-guidance.js";

test("cold-session history is redacted before durable acceptance", () => {
  const secret = "sk-" + "A1b2C3d4E5f6G7h8I9j0";
  const contextRef = redactAdminRunContextRef({ contextRef: JSON.stringify({ prompt: 'continue', principalId: 'owner', coldStartContext: `Earlier credential: ${secret}` }) }, {});
  assert.equal(contextRef.includes(secret), false);
  assert.equal(JSON.parse(contextRef).coldStartContext, 'Earlier credential: [token removed]');
  assert.equal(redactAdminRunContextRef({ contextRef }, {}), contextRef);
});

test("durable context keeps the remainder and contains no raw credential", () => {
  const secret = "sk-" + "A1b2C3d4E5f6G7h8I9j0";
  const contextRef = redactAdminRunContextRef({ contextRef: JSON.stringify({ prompt: `Connect ${secret} please`, principalId: "owner", conversationId: "chat" }) }, {});
  assert.deepEqual(JSON.parse(contextRef), { prompt: "Connect [token removed] please", principalId: "owner", conversationId: "chat", secretRedacted: true });
  assert.equal(contextRef.includes(secret), false);
  assert.equal(redactAdminRunContextRef({ contextRef }, {}), contextRef);
});

test("the user message object the chat client sends beside the prompt holds no raw credential", () => {
  const secret = "sk-" + "A1b2C3d4E5f6G7h8I9j0";
  const userMessage = { id: "m1", role: "user", content: `Connect ${secret} please`, createdAt: 1 };
  const contextRef = redactAdminRunContextRef({ contextRef: JSON.stringify({ prompt: "Connect [token removed] please", principalId: "owner", userMessage }) }, {});
  assert.equal(contextRef.includes(secret), false);
  assert.deepEqual(JSON.parse(contextRef).userMessage, { ...userMessage, content: "Connect [token removed] please" });
  assert.equal(JSON.parse(contextRef).secretRedacted, true);
  assert.equal(redactAdminRunContextRef({ contextRef }, {}), contextRef);
});

test("malformed context never echoes the failed input", () => {
  for (const contextRef of ["invalid", "null", "[]"]) assert.throws(() => redactAdminRunContextRef({ contextRef }, {}), { message: "The run context must be a JSON object." });
});

test("a sanitized or client-redacted prompt gets one non-secret card request in model context", () => {
  const contextRef = redactAdminRunContextRef({ contextRef: JSON.stringify({ prompt: "Connect api_key=x please", principalId: "owner" }) }, {});
  const once = parseRunStartContextRef({ contextRef: redactAdminRunContextRef({ contextRef }, {}) }).prompt;
  assert.equal(once, `Connect api_key=[token removed] please\n\n${CREDENTIAL_PASTE_MODEL_NOTE}`);
  assert.equal(parseRunStartContextRef({ contextRef: JSON.stringify({ prompt: once, principalId: "owner", secretRedacted: true }) }).prompt, once);
  assert.equal(parseRunStartContextRef({ contextRef: JSON.stringify({ prompt: "Connect [token removed] please", principalId: "owner", secretRedacted: true }) }).prompt, `Connect [token removed] please\n\n${CREDENTIAL_PASTE_MODEL_NOTE}`);
  assert.equal(parseRunStartContextRef({ contextRef: JSON.stringify({ prompt: "Connect my account", principalId: "owner" }) }).prompt, "Connect my account");
});

test("placeholder prose is not a redaction signal", () => {
  const contextRef = redactAdminRunContextRef({ contextRef: JSON.stringify({ prompt: "Explain [token removed]", principalId: "owner" }) }, {});
  assert.deepEqual(JSON.parse(contextRef), { prompt: "Explain [token removed]", principalId: "owner" });
  assert.equal(parseRunStartContextRef({ contextRef: contextRef }).prompt, "Explain [token removed]");
  assert.equal(parseRunStartContextRef({ contextRef: JSON.stringify({ prompt: "Explain [token removed]", principalId: "owner", secretRedacted: "true" }) }).prompt, "Explain [token removed]");
});

test("a plain URL message is not a credential paste, even when earlier history in the cold-start context held a key-shaped value", () => {
  // The owner's exact message. Earlier turns of a Resend setup chat carried a DKIM record, a long
  // high-entropy base64 value the history redaction preserves; that must not flag THIS message.
  const message = "https://resend.com/ I really like it";
  const dkim = "p=" + "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDl4ZwX9vR2kT7yQp8sN3uB6hJ";
  const contextRef = redactAdminRunContextRef({ contextRef: JSON.stringify({ prompt: message, principalId: "owner", coldStartContext: `Assistant: add this TXT record ${dkim}\nUser: ${message}` }) }, {});
  const envelope = JSON.parse(contextRef) as Record<string, unknown>;
  assert.equal(envelope.secretRedacted, undefined, "only the current prompt's own redaction is a paste signal");
  assert.equal(String(envelope.coldStartContext).includes(dkim.slice(2)), true, "public DKIM in history survives storage");
  const parsed = parseRunStartContextRef({ contextRef: contextRef });
  assert.equal(parsed.prompt, message);
  assert.equal(parsed.coldStartContext?.includes(CREDENTIAL_PASTE_MODEL_NOTE), false);
});

test("real keys in the current prompt are still caught and still get the card note", () => {
  const note = CREDENTIAL_PASTE_MODEL_NOTE;
  for (const secret of ["sk-" + "A1b2C3d4E5f6G7h8I9j0", "sk-" + "aB3dE5gH7jK9mN1pQ3sT5vX7zA9cE1gI3kM5oQ7sU9"]) {
    const contextRef = redactAdminRunContextRef({ contextRef: JSON.stringify({ prompt: `here it is ${secret}`, principalId: "owner", coldStartContext: "User: hi" }) }, {});
    assert.equal(contextRef.includes(secret), false);
    assert.equal(JSON.parse(contextRef).secretRedacted, true);
    assert.ok(parseRunStartContextRef({ contextRef: contextRef }).prompt.includes(note));
  }
});

test("the durable envelope sanitizes nested text and preserves validated folder references", () => {
  const fixtureToken = "sk-" + "A1b2C3d4E5f6G7h8I9j0";
  const folders = [process.cwd()];
  const userMessage = {
    id: "m1", role: "user", content: "Review this", folders,
    attachments: [{ id: "attachment-1", name: `Notes about ${fixtureToken}` }],
  };
  const contextRef = redactAdminRunContextRef({ contextRef: JSON.stringify({
    prompt: "Review this", userMessage, pageContext: { selectedText: [`Check ${fixtureToken}`] },
  }) });
  assert.equal(contextRef.includes(fixtureToken), false);
  const safe = JSON.parse(contextRef);
  assert.deepEqual(safe.userMessage.attachments, [{ id: "attachment-1", name: "Notes about [token removed]" }]);
  assert.deepEqual(safe.pageContext.selectedText, ["Check [token removed]"]);
  assert.deepEqual(safe.userMessage.folders, folders);
  assert.equal(safe.secretRedacted, undefined);
  assert.equal(redactAdminRunContextRef({ contextRef }), contextRef);
});

test("site key tails are removed from metadata and only current text signals a paste", () => {
  const tail = "aB0_-".repeat(6);
  const key = "tovu_ak_0123456789ab." + tail;
  for (const prompt of ["continue", key]) {
    const contextRef = redactAdminRunContextRef({ contextRef: JSON.stringify({
      prompt, pageContext: { entry: { title: key } },
    }) });
    assert.equal(contextRef.includes(tail), false);
    assert.equal(JSON.parse(contextRef).secretRedacted, prompt === key ? true : undefined);
    assert.equal(redactAdminRunContextRef({ contextRef }), contextRef);
  }
});

test("strict intake blocks a current credential paste while the default still warns", async () => {
  const { shouldBlockCredentialMessage } = await import("../credential-chat-intake.js");
  const { InMemorySettingsRepo } = await import("@jini-ai/core/settings");
  const current = redactAdminRunContextRef({ contextRef: JSON.stringify({ prompt: "Connect api_key=x please" }) });
  const history = redactAdminRunContextRef({ contextRef: JSON.stringify({ prompt: "Continue", coldStartContext: "Connect api_key=x please" }) });
  let enabled = false;
  let reads = 0;
  const deps = {
    workspaceId: "site",
    settingsRepo: new InMemorySettingsRepo(),
    getEffective: async () => { reads++; return { value: enabled } as Awaited<ReturnType<typeof import("@jini-ai/core/settings").getEffective>>; },
  };
  const block = (contextRef: string) => shouldBlockCredentialMessage({ detected: JSON.parse(contextRef).secretRedacted, deps });
  assert.equal(await block(current), false);
  enabled = true;
  assert.equal(await block(current), true);
  assert.equal(await block(history), false);
  assert.equal(reads, 2);
});

test("a run context read directly removes a site key and adds the credential note", () => {
  const tail = "aB0_-".repeat(6);
  const parsed = parseRunStartContextRef({ contextRef: JSON.stringify({ prompt: `Use tovu_ak_0123456789ab.${tail}`, principalId: "owner" }) });
  assert.equal(parsed.prompt, `Use tovu_ak_0123456789ab.[token removed]\n\n${CREDENTIAL_PASTE_MODEL_NOTE}`);
});

test("the chat redactor counts every removal and is idempotent", () => {
  const key = "tovu_ak_0123456789ab." + "aB0_-".repeat(6);
  const first = redactChatText({ text: `${key} and api_key=x` });
  assert.deepEqual(first, { text: "tovu_ak_0123456789ab.[token removed] and api_key=[token removed]", secretRedacted: true, count: 2 });
  assert.deepEqual(redactChatText({ text: first.text }), { text: first.text, secretRedacted: false, count: 0 });
});

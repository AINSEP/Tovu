import "../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import express from "express";
import { createRemoteToolExecutor } from "@jini-ai/daemon";
import { createRouteDeps } from "../../app.js";
import { createAssistantByokModule } from "../assistant-byok.js";
import { buildDaemonAttachmentTools, createDaemonApprovalMemory, createDaemonAwareInstallAttachmentReader, publishDaemonPluginEvent } from "../assistant-tool-exec.js";
import { ToolInputError, type ToolRegistration } from "@jini-ai/core";
import { AttachmentRejectedError } from "@jini-ai/daemon/http";
import { buildMediaRegistrations } from "@jini-ai/cms/media";
import { libraryContext, libraryFixture } from "#src/features/media/__tests__/library.fixture";
import { runWithDaemonCallContext } from "@jini-ai/daemon/daemon-call-context";
import { ensureToolExecToken } from "../../../../../assistant/daemon-access.js";
import { acceptToolRun } from "./assistant-tool-exec.fixture.js";
import { testToolReporter } from "#src/assistant/__tests__/helpers/tool-reporter";

/**
 * @file The daemon-call adapters `assistant-tool-exec.ts` composes into the BYOK surface. Each must
 * act only inside a daemon call (`runWithDaemonCallContext`) and leave a BYOK turn exactly as before.
 */

test("the chat-attachment tools read the daemon's store over the lookup, and only inside a daemon call", async (t) => {
  const deps = createRouteDeps();
  const ownerId = await deps.ownerPrincipalId;
  await acceptToolRun({ deps, runId: "att-run", principalId: ownerId });
  const lookups: unknown[] = [];
  const attachmentLookup = {
    resolveForRun: async () => undefined,
    listPendingForOwner: async (required: { ownerId: string }, optional: { runId?: string } = {}) => {
      lookups.push({ ...required, ...optional });
      return [{ ref: "attachment:pending-1", name: "notes.txt", kind: "file", size: 3, createdAt: 1 }];
    },
  };
  const module = createAssistantByokModule({ reporter: testToolReporter(), routeDeps: deps }, { attachmentLookup: attachmentLookup as never });
  const app = express();
  const router = express.Router();
  app.use(router);
  module.registerToolExecRoutes({ router });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const remote = createRemoteToolExecutor({ baseUrl, token: ensureToolExecToken({}, {}) }, { contextFor: () => ({ attachmentRefs: ["attachment:pending-1"] }) });
  const call = { principal: { id: ownerId }, run: { id: "att-run" }, toolId: "chat_list_pending_attachments", input: {} };

  const viaDaemon = await remote.execute(call);
  assert.equal(viaDaemon.status, "completed");
  assert.match(JSON.stringify(viaDaemon), /attachment:pending-1/);
  assert.deepEqual(lookups, [{ ownerId, runId: "att-run" }]);

  await module.toolSurface.executor.execute(call);
  assert.equal(lookups.length, 1, "a BYOK (non-daemon) call must never reach the daemon's store");
});

test("approval memory reads and grants against the daemon's conversation, and is inert outside a daemon call", async () => {
  const calls: Array<{ op: string; conversationId?: string }> = [];
  const store = {
    hasIdentity: async () => { calls.push({ op: "has" }); return true; },
    // Why: the store port takes `{ key, grantedAt }` (Jini ConversationToolApprovalStore.grant), the conversation lives on `key`.
    grant: async ({ key }: { key: { conversationId: string } }) => { calls.push({ op: "grant", conversationId: key.conversationId }); },
  };
  const memory = createDaemonApprovalMemory({ store: store as never, workspaceId: "ws", clock: { nowMs: () => 0 } as never });
  const principal = { id: "owner-1" };
  const input = { ctx: { principal, run: { id: "run-1" } }, key: "k", confirmer: principal } as never;

  assert.equal(await memory.has(input), false);
  await memory.grant(input);
  assert.deepEqual(calls, []);

  await runWithDaemonCallContext({ context: { conversationId: "conv-1" }, fn: async () => {
    assert.equal(await memory.has(input), true);
    await memory.grant(input);
  } });
  assert.deepEqual(calls, [{ op: "has" }, { op: "grant", conversationId: "conv-1" }]);
});

test("plugin-install attachments: a daemon call reads only its message refs; a BYOK turn reads by owner", async (t) => {
  const uploadDirectory = await realpath(await mkdtemp(path.join(tmpdir(), "daemon-install-attachment-")));
  t.after(() => rm(uploadDirectory, { recursive: true, force: true }));
  const ref = "attachment:12345678-1234-1234-1234-123456789012", batchId = "batch-12345678";
  const filePath = path.join(uploadDirectory, batchId, "plugin.zip");
  await mkdir(path.dirname(filePath)); await mkdir(path.join(uploadDirectory, ".records"));
  await writeFile(filePath, "zip bytes");
  const info = await lstat(filePath);
  await writeFile(path.join(uploadDirectory, ".records", "attachment_12345678-1234-1234-1234-123456789012.json"), JSON.stringify({
    id: ref, batchId, filePath, name: "plugin.zip", kind: "file", size: info.size, dev: info.dev, ino: info.ino, createdAt: 1, ownerId: "owner",
  }));
  const read = createDaemonAwareInstallAttachmentReader({ uploadDirectory });
  const required = { ref, ownerId: "owner", runId: "run-1" };
  const limits = { maxBytes: 1024 };

  assert.equal((await read(required, limits)).ok, true, "BYOK: owner-scoped, no message binding");
  assert.deepEqual(await runWithDaemonCallContext({ context: { attachmentRefs: [] }, fn: () => read(required, limits) }), { ok: false, refusal: "no-record" });
  assert.equal((await runWithDaemonCallContext({ context: { attachmentRefs: [ref] }, fn: () => read(required, limits) })).ok, true);
});

test("plugin events: no daemon token or an oversized payload never send; a refusal throws; an accepted event carries the token and exact body", async (t) => {
  const { createServer } = await import("node:http");
  const seen: Array<{ url?: string; auth?: string; body: string }> = [];
  let status = 500;
  const reply = JSON.stringify({ code: "STORE_BUSY", message: "the event log is locked" });
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => { seen.push({ url: req.url, auth: req.headers.authorization, body }); res.statusCode = status; res.end(reply); });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const previous = process.env.TOVU_AGENT_DAEMON_TOKEN;
  delete process.env.TOVU_AGENT_DAEMON_TOKEN;
  t.after(() => { if (previous !== undefined) process.env.TOVU_AGENT_DAEMON_TOKEN = previous; });
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/s/site`;
  const event = { runId: "run-1", principalId: "owner-1", payload: { type: "agent_plugins" } };

  await assert.rejects(publishDaemonPluginEvent(event), { message: "daemon plugin event delivery is unavailable" });
  await assert.rejects(publishDaemonPluginEvent({ ...event, payload: { blob: "x".repeat(1024 * 1024) } }, { connection: { url, token: "tok-a" } }), { message: "plugin event is too large" });
  assert.deepEqual(seen, []);
  await assert.rejects(publishDaemonPluginEvent(event, { connection: { url, token: "tok-a" } }), { message: "daemon plugin event delivery was refused (500): STORE_BUSY: the event log is locked" });
  status = 202;
  assert.equal(await publishDaemonPluginEvent(event, { connection: { url, token: "tok-a" } }), undefined);
  const expected = { url: "/s/site/internal/agent-plugin-events", auth: "Bearer tok-a", body: JSON.stringify(event) };
  assert.deepEqual(seen, [expected, expected]);
});

test("daemon media promotion reads the issued file and passes its sniffed type and base64 bytes to the upload port", async t => {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), 'daemon-promote-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'pixel.png');
  const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
  await writeFile(file, bytes);
  const calls: unknown[] = [];
  const upload: ToolRegistration = { descriptor: { id: 'media_upload_asset' }, policy: { authorize: () => 'allow' },
    handler: async (...args) => { calls.push(['upload', ...args]); return { media: { id: 'media-7' } }; } };
  const tools = buildDaemonAttachmentTools({ deps: {} as never, registrations: [upload] }, { getLookup: () => ({
    resolveForRun: async input => { calls.push(['resolve', input]); return { path: file, name: 'pixel.png', kind: 'image' }; },
    listPendingForOwner: async () => [],
  }) });
  const promote = tools.find(tool => tool.descriptor.id === 'media_promote_chat_attachment');
  assert.ok(promote);
  const ctx = { executionId: 'exec-7', principal: { id: 'owner-7' }, run: { id: 'run-7' },
    signal: new AbortController().signal, input: { attachmentRef: 'attachment:pixel', alt: 'Logo pixel' } };
  const result = await runWithDaemonCallContext({ context: { attachmentRefs: ['attachment:pixel'] }, fn: () => promote.handler(ctx, {}) });
  assert.deepEqual(result, { media: { id: 'media-7' } });
  assert.deepEqual(calls, [['resolve', { ref: 'attachment:pixel', runId: 'run-7' }], ['upload', {
    executionId: 'exec-7', principal: { id: 'owner-7' }, run: { id: 'run-7' }, signal: ctx.signal,
    input: { filename: 'pixel.png', contentType: 'image/png', dataBase64: 'iVBORw0KGgoAAAAA', alt: 'Logo pixel' },
  }, {}]]);
});

test("daemon media promotion maps an attachment integrity refusal to the safe tool input error", async () => {
  let uploads = 0;
  const tools = buildDaemonAttachmentTools({ deps: {} as never, registrations: [{
    descriptor: { id: 'media_upload_asset' }, policy: { authorize: () => 'allow' },
    handler: async () => { uploads++; return {}; },
  }] }, { getLookup: () => ({
    resolveForRun: async input => {
      assert.deepEqual(input, { ref: 'attachment:changed', runId: 'run-7' });
      throw new AttachmentRejectedError({ reason: 'attachment-integrity', message: 'PRIVATE_FILE_PATH' });
    }, listPendingForOwner: async () => [],
  }) });
  const promote = tools.find(tool => tool.descriptor.id === 'media_promote_chat_attachment');
  assert.ok(promote);
  await assert.rejects(runWithDaemonCallContext({ context: {}, fn: () => promote.handler({ executionId: 'exec',
    principal: { id: 'owner' }, run: { id: 'run-7' }, signal: new AbortController().signal, input: { attachmentRef: 'attachment:changed' } }) }),
  error => error instanceof ToolInputError && error.message === "attachment 'attachment:changed' is unknown or already claimed by a different run");
  assert.equal(uploads, 0);
});

test("the daemon Library binding preserves generated UTF-8 text as a private document readable by a later chat", async () => {
  const fixture = libraryFixture();
  const deps = { ...fixture.deps, createHash };
  const tools = buildDaemonAttachmentTools({ deps, registrations: [] }, { getLookup: () => assert.fail('generated text must not read attachments') });
  const save = tools.find(tool => tool.descriptor.id === 'library_save_attachment');
  assert.ok(save);
  const content = 'Café 🌍\n';
  const result = await save.handler(libraryContext({ name: 'notes.md', content })) as { document: { id: string; filename: string; byteSize: number; publicUrl: null } };
  assert.deepEqual({ filename: result.document.filename, byteSize: result.document.byteSize, publicUrl: result.document.publicUrl },
    { filename: 'notes.md', byteSize: 11, publicUrl: null });
  const row = await deps.mediaRepo.findById({ workspaceId: 'site-a', id: result.document.id });
  assert.ok(row);
  assert.equal(row.kind, 'document');
  assert.equal(row.createdBy, 'owner');
  const blob = await deps.assetBlobRepo.findByHash({ workspaceId: 'site-a', sha256: row.source.sha256 });
  assert.equal(blob?.documentOwned, true);
  const read = buildMediaRegistrations(deps).find(tool => tool.descriptor.id === 'library_read');
  assert.ok(read);
  const document = await read.handler(libraryContext({ documentId: result.document.id }, 'later-chat')) as { text: string; untrusted: boolean };
  assert.equal(document.text, 'Café 🌍\n');
  assert.equal(document.untrusted, true);
});

test("the daemon Library binding rejects an integrity failure without creating a document", async () => {
  const fixture = libraryFixture();
  const tools = buildDaemonAttachmentTools({ deps: { ...fixture.deps, createHash }, registrations: [] }, { getLookup: () => ({
    resolveForRun: async input => {
      assert.deepEqual(input, { ref: 'attachment:changed', runId: 'run-a' });
      throw new AttachmentRejectedError({ reason: 'attachment-integrity', message: 'PRIVATE_LIBRARY_PATH' });
    }, listPendingForOwner: async () => [],
  }) });
  const save = tools.find(tool => tool.descriptor.id === 'library_save_attachment');
  assert.ok(save);
  await assert.rejects(runWithDaemonCallContext({ context: { attachmentRefs: ['attachment:changed'] },
    fn: () => save.handler(libraryContext({ attachmentRef: 'attachment:changed' })) }),
  error => error instanceof ToolInputError && error.message === "attachment 'attachment:changed' is unknown or already claimed by a different run");
  assert.deepEqual(await fixture.deps.mediaRepo.list({ workspaceId: 'site-a' }), []);
});

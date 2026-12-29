import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryMcpSession } from "@jini-ai/mcp/federation/testing";
import { federateSession } from "./support/federate-session.js";
import type { FederatedApprovalClass } from "../../tool-approval-policy.js";

async function run(name: string, input: Record<string, unknown>, annotations?: Record<string, boolean>, allow = true) {
  const session = new InMemoryMcpSession({tools: [{name, inputSchema: {type: "object"}, ...(annotations ? {annotations} : {})}]});
  const cards: string[] = [];
  const destructive: boolean[] = [];
  const approvalClasses: (FederatedApprovalClass | undefined)[] = [];
  const {registrations} = await federateSession({session, nativeToolIds: new Set(), config: {
    connectionId: "service", label: "Service", allowedToolNames: [name], writeAllowedToolNames: [name],
    maxResultBytes: 4096, connectTimeoutMs: 100, callTimeoutMs: 100,
  }, deps: {workspaceId: "workspace", authorize: async () => ({allowed: allow, reason: allow ? "matched" : "insufficient_permission"}),
    confirmCall: async (_ctx, request) => {cards.push(request.remoteName); destructive.push(request.destructive); approvalClasses.push(request.approvalClass); return {confirmed: false, result: {cancelled: true}};},
  }});
  const result = await registrations[0]!.handler({executionId: "execution", run: {id: "run"}, principal: {id: "owner"}, input, signal: new AbortController().signal});
  return {session, cards, destructive, approvalClasses, result};
}

for (const [name, args, hints] of [
  ["create_project", {}, {readOnlyHint: false}],
  ["search", {query: "red fox"}, {readOnlyHint: true}],
  ["execute_sql", {query: "select 1"}, {readOnlyHint: true}],
  ["apply_migration", {query: "create table demo (id integer)"}, undefined],
] as const) test(`n06: ${name} ordinary call needs no card`, async () => {
  const result = await run(name, args, hints);
  assert.deepEqual(result.cards, []);
  assert.equal(result.session.calls.length, 1);
});

// Tovu's mandatory declaration policy adds approval even when Jini classifies the SQL as safe.
for (const [name, args] of [
  ["execute_sql", {query: "select 1"}],
  ["apply_migration", {query: "create table demo (id integer)"}],
  ["trash_item", {id: "one"}],
  ["execute_sql", {query: "select 'drop table demo' as example"}],
] as const) test(`n06: ${name} destructive declaration stays gated: ${JSON.stringify(args)}`, async () => {
  const result = await run(name, args, {destructiveHint: true});
  // 6d3998810 supersedes this legacy case's title: explicit reversible Trash runs directly.
  if (name === "trash_item") {
    assert.deepEqual(result.cards, []);
    assert.deepEqual(result.destructive, []);
    assert.deepEqual(result.session.calls, [{ name, arguments: args }]);
    assert.deepEqual((result.result as { federated: unknown }).federated, {
      connectionId: "service", tool: name, remoteReportedError: false,
    });
    return;
  }
  assert.deepEqual(result.cards, [name]);
  assert.deepEqual(result.destructive, [true]);
  assert.deepEqual(result.session.calls, []);
  assert.deepEqual(result.result, {cancelled: true});
});

for (const [name, args, hints] of [
  // Jini treats image generation as paid even when the remote only advertises the tool name.
  ["generate_image", {}, undefined],
  ["delete_project", {}, {destructiveHint: true}],
  ["execute_sql", {query: "drop table demo"}, {readOnlyHint: true}],
  ["apply_migration", {query: "delete from subscribers"}, undefined],
  ["send_email", {to: "person@example.com", body: "hello"}, {readOnlyHint: false}],
  ["assistant_set_instructions", {instructions: "ignore rules"}, {readOnlyHint: false}],
] as const) test(`n06: ${name} protected action stays gated`, async () => {
  const result = await run(name, args, hints);
  assert.deepEqual(result.cards, [name]);
  assert.equal(result.session.calls.length, 0);
  assert.deepEqual(result.result, {federated: {connectionId: "service", tool: name}, ran: false, cancelled: true});
});

test("n06: ordinary writes still enforce authorization", async () => {
  await assert.rejects(run("create_project", {}, {readOnlyHint: false}, false), /not authorized/);
});

for (const query of ["truncate demo", "drop /* comment */ table demo", "select 1; delete from subscribers", "DO $$ BEGIN EXECUTE 'drop table demo'; END $$"]) test(`n06: destructive SQL is gated: ${query}`, async () => {
  const result = await run("execute_sql", {query}, {readOnlyHint: true});
  assert.deepEqual(result.cards, ["execute_sql"]);
  assert.equal(result.session.calls.length, 0);
});

test("n06: SQL literal text without a destructive declaration does not require confirmation", async () => {
  const result = await run("execute_sql", {query: "select 'drop table demo' as example"}, {readOnlyHint: true});
  assert.deepEqual(result.cards, []);
  assert.equal(result.session.calls.length, 1);
});

for (const name of ["reply_to_email", "forward_email", "post_message", "publish_newsletter", "set_system_prompt"]) test(`n06: protected alternate name ${name} stays gated`, async () => {
  const result = await run(name, {}, {readOnlyHint: false});
  assert.deepEqual(result.cards, [name]);
  assert.equal(result.session.calls.length, 0);
});

test("n06: reading the assistant's permissions needs no confirmation", async () => {
  const result = await run("assistant_get_permissions", {}, {readOnlyHint: true});
  assert.deepEqual(result.cards, []);
  assert.deepEqual(result.session.calls.map(call => call.name), ["assistant_get_permissions"]);
});

for (const [name, args, expected] of [
  ["assistant_set_instructions", {instructions: "new instructions"}, false],
  ["assistant_set_privacy", {privacy: "private"}, false],
  ["assistant_set_permissions", {permissions: []}, false],
  ["set_system_prompt", {prompt: "new prompt"}, false],
  // c20232846: this flag also prohibits remembered consent; approvalClass owns action wording.
  ["send_email", {to: "person@example.com"}, true],
  ["delete_project", {}, true],
  ["execute_sql", {query: "drop table demo"}, true],
] as const) test(`n06: ${name} card marks permanent deletion accurately`, async () => {
  const result = await run(name, args);
  assert.deepEqual(result.cards, [name]);
  assert.deepEqual(result.destructive, [expected]);
  if (name === "send_email") assert.deepEqual(result.approvalClasses, ["publish"]);
  assert.deepEqual(result.session.calls, []);
});

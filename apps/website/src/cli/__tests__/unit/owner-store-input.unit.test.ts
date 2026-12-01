import assert from "node:assert/strict";
import test from "node:test";
import { runOwnerStoreCommand, type OwnerStoreAction } from "../../commands/owner-store.js";

test("invalid owner-store requests return one safe reply and exit 1", async () => {
  const cases: { action: OwnerStoreAction; text: string }[] = [
    { action: "status", text: '{"secret":"private-canary"' },
    { action: "status", text: "" },
    ...[null, [], true, {}, { userDataDir: "relative" }, { userDataDir: "/profile/../other" },
      { userDataDir: "/profile/..\\other" }, { userDataDir: "/profile", extra: "private-canary" },
    ].map(value => ({ action: "status" as const, text: JSON.stringify(value) })),
    { action: "list", text: JSON.stringify({ userDataDir: "/profile", store: "owner" }) },
  ];
  for (const { action, text } of cases) {
    const output: string[] = [], exitCodes: number[] = [];
    const expected = { version: 1, ok: false, action,
      error: { code: "invalid-input", message: "Provide a valid owner-store JSON request on stdin." } };
    assert.deepEqual(await runOwnerStoreCommand({ action }, {
      readRequest: async () => text, output: line => { output.push(line); }, setExitCode: code => { exitCodes.push(code); },
    }), expected);
    assert.deepEqual(output, [`${JSON.stringify(expected)}\n`]);
    assert.deepEqual(exitCodes, [1]);
  }
});

test("the default owner-store output writes one safe JSON line and sets the process exit code", async t => {
  const previous = process.exitCode;
  t.after(() => { process.exitCode = previous; });
  const output: string[] = [];
  const writeThrough = process.stdout.write.bind(process.stdout) as (chunk: unknown) => boolean;
  t.mock.method(process.stdout, "write", (chunk: unknown) => {
    if (typeof chunk !== "string") return writeThrough(chunk);
    output.push(chunk);
    return true;
  });
  await runOwnerStoreCommand({ action: "status" }, { readRequest: async () => "[" });
  assert.deepEqual(output, ['{"version":1,"ok":false,"action":"status","error":{"code":"invalid-input","message":"Provide a valid owner-store JSON request on stdin."}}\n']);
  assert.equal(process.exitCode, 1);
});

test("unexpected stdin failures produce a fixed operation error without private diagnostics", async () => {
  const output: string[] = [], exitCodes: number[] = [];
  const expected = { version: 1, ok: false, action: "status", error: { code: "operation-failed",
    message: "Shared Keys could not finish this request. Reopen Shared Keys and retry the selected action. Details: OWNER_STORE_OPERATION_FAILED; secret values omitted.",
  } };
  assert.deepEqual(await runOwnerStoreCommand({ action: "status" }, {
    readRequest: async () => { throw new TypeError("password=private-stdin-failure"); },
    output: line => { output.push(line); }, setExitCode: code => { exitCodes.push(code); },
  }), expected);
  assert.deepEqual(output, [`${JSON.stringify(expected)}\n`]);
  assert.deepEqual(exitCodes, [1]);
});

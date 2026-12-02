import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { runInitCommand, type RunInitCommandInput } from "../../commands/init.js";

for (const flag of ["createInputStdin", "agentPluginTokensStdin"] as const) {
  test(`init refuses shared Postgres stdin for ${flag} before reading`, async () => {
    await assert.rejects(runInitCommand({ dir: "/unused", storage: "postgres", [flag]: true,
      readCreateInput: async () => assert.fail("must not read"), readAgentPluginTokens: async () => assert.fail("must not read"),
    }), { name: "ValidationError", message: `init: ${flag === "createInputStdin" ? "--create-input-stdin" : "--agent-plugin-tokens-stdin"} cannot share stdin with a Postgres connection string; use --storage-env` });
  });
}
for (const mode of ["none", "tokens", "envelope", "empty-envelope"] as const) {
  test(`init ${mode} checks before creation and seals after success output`, async t => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-l149-init-"));
    t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
    const dir = path.join(parent, "site");
    const stdout: string[] = [];
    // why: under `node --test` the runner reports to its parent over this same stdout as serialized
    // Buffer frames; swallowing them dropped sibling results and polluted `stdout`. The CLI writes strings.
    const writeThrough = process.stdout.write.bind(process.stdout) as (chunk: unknown) => boolean;
    t.mock.method(process.stdout, "write", (chunk: unknown) => typeof chunk === "string" ? (stdout.push(chunk), true) : writeThrough(chunk));
    let checked = 0, sealed = 0;
    const token = "fixture-token";
    const input: RunInitCommandInput = { dir, name: "Pinned name",
      checkAgentPluginToken: async ({ token: actual }) => {
        assert.equal(actual, token); assert.equal(fs.existsSync(dir), false); checked++; return "ok";
      },
      sealAgentPluginTokens: async ({ siteDir, tokens }) => {
        assert.equal(siteDir, dir); assert.deepEqual(tokens, { supabase: token });
        assert.deepEqual(stdout, [`created site 'Pinned name' at ${dir}\n`, `next: tovu serve ${dir}\n`]); sealed++;
      },
    };
    if (mode === "tokens") { input.agentPluginTokensStdin = true; input.readAgentPluginTokens = async () => JSON.stringify({ supabase: token }); }
    if (mode === "envelope" || mode === "empty-envelope") {
      input.createInputStdin = true;
      input.readCreateInput = async () => JSON.stringify(mode === "envelope" ? { adminPassword: "chosen-password", agentPluginTokens: { supabase: token } } : {});
    }
    await runInitCommand(input);
    const expected = mode === "tokens" || mode === "envelope" ? 1 : 0;
    assert.equal(checked, expected); assert.equal(sealed, expected);
    assert.equal(fs.existsSync(path.join(dir, "config.json")), true);
    assert.deepEqual(stdout, [`created site 'Pinned name' at ${dir}\n`, `next: tovu serve ${dir}\n`, ...(expected ? ["agent-plugin-tokens: saved supabase\n"] : [])]);
  });
}

test("init refuses conflicting credential inputs before reading stdin or creating the site", async t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-init-credentials-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const dir = path.join(parent, "site");
  for (const conflict of [{ adminPassword: "fixture-password" }, { agentPluginTokensStdin: true }]) {
    let reads = 0;
    await assert.rejects(runInitCommand({ dir, createInputStdin: true, ...conflict,
      readCreateInput: async () => { reads++; return "{}"; },
    }), { name: "ValidationError", message: "init: --create-input-stdin cannot be combined with --admin-password or --agent-plugin-tokens-stdin" });
    assert.equal(reads, 0);
    assert.equal(fs.existsSync(dir), false);
  }
});

test("init rejects malformed or non-object credential envelopes before creating the site", async t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-init-envelope-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const dir = path.join(parent, "site");
  for (const raw of ['{"adminPassword":"fixture-password"', "null", "[]", "42"]) {
    let reads = 0;
    await assert.rejects(runInitCommand({ dir, createInputStdin: true,
      readCreateInput: async () => { reads++; return raw; },
    }), { name: "ValidationError", message: "init: --create-input-stdin expects a JSON object on stdin" });
    assert.equal(reads, 1);
    assert.equal(fs.existsSync(dir), false);
  }
});

test("init reads the default create-input stdin before validating the password and creates no partial site", async t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-init-default-stdin-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const descriptor = Object.getOwnPropertyDescriptor(process, "stdin")!;
  const input = new PassThrough();
  Object.defineProperty(process, "stdin", { configurable: true, value: input });
  t.after(() => { Object.defineProperty(process, "stdin", descriptor); input.destroy(); });
  const dir = path.join(parent, "site");
  const pending = runInitCommand({ dir, createInputStdin: true });
  input.end('{"adminPassword":42}');
  await assert.rejects(pending, { name: "ValidationError", message: "Admin password must be a string." });
  assert.equal(fs.existsSync(dir), false);
});

test("init turns a failed create-input read into safe guidance without exposing the reader's secret", async t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-init-read-failure-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const dir = path.join(parent, "site");
  let reads = 0;
  await assert.rejects(runInitCommand({ dir, createInputStdin: true, readCreateInput: async () => {
    reads++; throw new Error("secret-from-stdin-reader");
  } }), { name: "ValidationError", message: "init: --create-input-stdin expects a JSON object on stdin" });
  assert.equal(reads, 1);
  assert.equal(fs.existsSync(dir), false);
});

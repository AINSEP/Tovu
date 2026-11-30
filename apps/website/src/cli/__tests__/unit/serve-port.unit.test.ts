import assert from "node:assert/strict";
import test from "node:test";
import { ValidationError } from "#src/platform/site-dir/errors";
import { resolveServePort } from "../../commands/serve-port.js";

/** SEC-003-06 / BR-02: keep port precedence and range; make file selection and privilege visible. */
const CONFIG_NOTICE = "port 4000 was selected by config.json.port; use --port to choose a different port for this run";
const privilegedNotice = ({ port }: { port: number }, _optional = {}) => `port ${port} is privileged on some systems; choose a port of at least 1024 if binding is denied`;

for (const source of ["flag", "config", "environment"] as const) {
  for (const port of [1, 80, 1023]) {
    test(`SEC-003-06: ${source} port ${port} warns about privileged binding`, () => {
      const warnings: string[] = [];
      const input = source === "flag" ? { port: String(port) } : {};
      const config = { port: source === "config" ? port : null };
      assert.equal(resolveServePort({ input, config, envPort: port }, { warn: ({ message }) => { warnings.push(message); } }), port);
      const expected = source === "config" ? [
        `port ${port} was selected by config.json.port; use --port to choose a different port for this run`,
        privilegedNotice({ port }),
      ] : [privilegedNotice({ port })];
      assert.deepEqual(warnings, expected);
    });
  }
}

test("SEC-003-06: a selected config port is announced even when the environment selects a different port", () => {
  const warnings: string[] = [];
  assert.equal(resolveServePort({ input: {}, config: { port: 4000 }, envPort: 5000 }, {
    warn: ({ message }) => { warnings.push(message); },
  }), 4000);
  assert.deepEqual(warnings, [CONFIG_NOTICE]);
});

test("SEC-003-06: an explicit flag wins over config and environment without a misleading file notice", () => {
  const warnings: string[] = [];
  assert.equal(resolveServePort({ input: { port: "6000" }, config: { port: 80 }, envPort: 81 }, {
    warn: ({ message }) => { warnings.push(message); },
  }), 6000);
  assert.deepEqual(warnings, []);
});

for (const port of [1024, 65535]) {
  test(`SEC-003-06: flag and environment port ${port} do not warn about privilege`, () => {
    const warn = () => assert.fail("a non-privileged operator-selected port needs no notice");
    assert.equal(resolveServePort({ input: { port: String(port) }, config: { port: null }, envPort: 80 }, { warn }), port);
    assert.equal(resolveServePort({ input: {}, config: { port: null }, envPort: port }, { warn }), port);
  });
}

test("BR-02: absent flag/config/environment retains the quiet 3000 default", () => {
  assert.equal(resolveServePort({ input: {}, config: { port: null }, envPort: undefined }, {
    warn: () => assert.fail("the default port needs no warning"),
  }), 3000);
});

for (const raw of ["", "bad", "1.5", "-1", "0", "65536", "1e3", "0x50"]) {
  test(`BR-02: invalid flag ${JSON.stringify(raw)} refuses before warnings or fallback`, () => {
    assert.throws(() => resolveServePort({ input: { port: raw }, config: { port: 80 }, envPort: 81 }, {
      warn: () => assert.fail("an invalid port must not announce a selected port"),
    }), ValidationError);
  });
}

test("BR-02: invalid config refuses before warnings or environment fallback", () => {
  assert.throws(() => resolveServePort({ input: {}, config: { port: 0 }, envPort: 4000 }, {
    warn: () => assert.fail("an invalid config must not announce a selected port"),
  }), ValidationError);
});

test("SEC-003-06: default notices go to stderr with the existing CLI warning prefix", (t) => {
  const writes: string[] = [];
  t.mock.method(process.stderr, "write", (chunk: string | Uint8Array) => { writes.push(String(chunk)); return true; });
  assert.equal(resolveServePort({ input: {}, config: { port: 80 }, envPort: undefined }), 80);
  assert.deepEqual(writes, [
    "tovu: warning: port 80 was selected by config.json.port; use --port to choose a different port for this run\n",
    `tovu: warning: ${privilegedNotice({ port: 80 })}\n`,
  ]);
});

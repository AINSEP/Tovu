import assert from "node:assert/strict";
import test from "node:test";
import { createServerLogger } from "./server-logger.js";

test("server logs emit one JSON record with a safe error code and metadata", (t) => {
  const warn = t.mock.method(console, "warn", (_line: string) => undefined);
  const error = Object.assign(new Error("private diagnostic"), { code: "ENOENT" });
  const logger = createServerLogger({ event: "store.open" });
  logger.warn({ message: "Could not open\nRetrying" }, { error, meta: { count: 2, cause: error } });

  assert.equal(warn.mock.callCount(), 1);
  const [line] = warn.mock.calls[0]!.arguments;
  assert.doesNotMatch(line, /[\n\r]|private diagnostic/);
  assert.deepEqual(JSON.parse(line), {
    level: "warn", event: "store.open", errorCode: "ENOENT", message: "Could not open\nRetrying",
    error: "Error(ENOENT)", meta: { count: 2, cause: "Error(ENOENT)" },
  });
});

test("private diagnostics retain the original error without leaking sink failures", (t) => {
  const info = t.mock.method(console, "info", (_line: string) => undefined);
  const failure = t.mock.method(console, "error", (_line: string) => undefined);
  const error = new Error("private");
  const diagnostics = t.mock.fn(() => { throw new TypeError("private sink detail"); });
  const logger = createServerLogger({ event: "store.open" }, { diagnostics });

  logger.info({ message: "Recovered" }, { error });
  assert.equal(diagnostics.mock.callCount(), 1);
  assert.deepEqual(diagnostics.mock.calls[0]!.arguments, [{ level: "info", message: "Recovered", error }]);
  assert.equal(info.mock.callCount(), 1);
  assert.equal(JSON.parse(info.mock.calls[0]!.arguments[0]).errorCode, null);
  assert.equal(failure.mock.callCount(), 1);
  assert.deepEqual(JSON.parse(failure.mock.calls[0]!.arguments[0]), {
    level: "error", event: "diagnostics.sink", errorCode: null, message: "Diagnostics sink failed", error: "TypeError",
  });
});

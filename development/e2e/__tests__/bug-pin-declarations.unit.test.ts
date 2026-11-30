import assert from "node:assert/strict";
import test from "node:test";
import { inspectBugPinDeclarations } from "./support/bug-pin-declarations.js";

const inspect = ({ source }: { source: string }, _optional = {}) => inspectBugPinDeclarations({ source, name: "sample.spec.ts" });

test("pin declarations follow block-scoped helpers in registration order", () => {
  const result = inspect({ source: `{
    function registerFirst() { test("first", async () => {}); }
    test.describe("Bug pin: sample", () => {
      registerFirst();
      test.describe("nested", () => { registerLast(); });
    });
    function registerLast() { test("last", async () => {}); }
  }` });
  assert.equal(result.wrappers, 1);
  assert.deepEqual(result.titles, ['"first"', '"last"']);
});

test("pin declarations resolve factory returns without counting unused closures or runtime callbacks", () => {
  const result = inspect({ source: `
    function makeRegister() {
      return function register() { test("factory pin", async () => { test("runtime", () => {}); }); };
    }
    const register = makeRegister();
    function unused() { test("unused", () => {}); }
    test.describe("Bug pin: sample", () => {
      function uncalled() { test("uncalled", () => {}); }
      makeRegister();
      test.beforeEach(() => { test("hook runtime", () => {}); });
      register();
      test("inline", () => { unused(); });
    });
  ` });
  assert.deepEqual(result.titles, ['"factory pin"', '"inline"']);
});

test("pin declarations resolve lexical shadows and preserve repeated helper registrations", () => {
  const result = inspect({ source: `
    function register() { test("wrong scope", () => {}); }
    {
      const register = () => { test("right scope", () => {}); };
      test.describe("Bug pin: sample", () => { register(); register(); });
    }
  ` });
  assert.deepEqual(result.titles, ['"right scope"', '"right scope"']);
});

test("pin declarations expose missing and duplicate wrappers instead of selecting one", () => {
  assert.deepEqual(inspect({ source: 'test.describe("different", () => {});' }), { wrappers: 0, titles: [] });
  const result = inspect({ source: `
    test.describe("Bug pin: sample", () => { test("one", () => {}); });
    { test.describe("Bug pin: sample", () => { test("two", () => {}); }); }
  ` });
  assert.deepEqual(result, { wrappers: 2, titles: ['"one"', '"two"'] });
});

test("pin declarations retain focused and quarantined declarations for exact intent comparison", () => {
  const result = inspect({ source: `test.describe("Bug pin: sample", () => {
    test.only("focused", () => {});
    test.skip("skipped", () => {});
    test.fixme("quarantined", () => {});
    test("conditional", () => { test.skip(true, "runtime condition"); });
  });` });
  assert.deepEqual(result.titles, ['"focused"', '"skipped"', '"quarantined"', '"conditional"']);
});

test("pin declarations refuse recursive registration helpers with a source location", () => {
  assert.throws(() => inspect({ source: `
    function register() { register(); }
    test.describe("Bug pin: sample", () => { register(); });
  ` }), /Recursive bug-pin registration.*sample\.spec\.ts/);
});

test("pin declarations follow a named function returned by a factory", () => {
  const result = inspect({ source: `
    function makeRegister() {
      function register() { test("named return", () => {}); }
      return register;
    }
    const register = makeRegister();
    test.describe("Bug pin: sample", () => { register(); });
  ` });
  assert.deepEqual(result.titles, ['"named return"']);
});

test("pin declarations refuse a factory that can return a registration function or nothing", () => {
  assert.throws(() => inspect({ source: `
    function makeRegister(enabled) {
      if (!enabled) return;
      return () => { test("conditional registration", () => {}); };
    }
    const register = makeRegister(true);
    test.describe("Bug pin: sample", () => { register(); });
  ` }), /Ambiguous bug-pin registration factory.*sample\.spec\.ts/);
});

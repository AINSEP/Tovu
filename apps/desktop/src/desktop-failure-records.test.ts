import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createNoopObservabilityPort } from "@jini-ai/core/contracts/observability";
import { bootInstalledDesktopFailureRecords } from "./desktop-failure-records.ts";

test("uses the installed payload to open and close local failure recording", async () => {
  const payloadRoot = path.resolve("payload");
  const dataDir = path.resolve("profile");
  let closed = false;
  const port = createNoopObservabilityPort({});
  const recorder = await bootInstalledDesktopFailureRecords({ payloadRoot, dataDir, enabled: false }, {
    load: async (url) => {
      assert.equal(fileURLToPath(url), path.join(payloadRoot, "dist", "src", "server", "runtime", "composition", "local-failure-records.js"));
      return {
        openLocalFailureRecords: (input) => {
          assert.equal(input.dataDir, dataDir);
          assert.equal(input.enabled, false);
          assert.equal(input.env, process.env);
          return { port, close: async () => { closed = true; } };
        },
      };
    },
    warn: (message) => assert.fail(message),
  });

  assert.equal(recorder?.port, port);
  await recorder?.close();
  assert.equal(closed, true);
});

test("reports unavailable installed recording and allows desktop launch to continue", async () => {
  const warnings: string[] = [];
  const recorder = await bootInstalledDesktopFailureRecords({ payloadRoot: "payload", dataDir: "profile", enabled: true }, {
    load: async () => { throw new Error("payload unavailable"); },
    warn: (message) => warnings.push(message),
  });

  assert.equal(recorder, undefined);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0] ?? "", /could not start local failure recording/i);
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import test from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createNoopObservabilityPort } from "@jini-ai/core/contracts/observability";
import { bootInstalledDesktopFailureRecords } from "./desktop-failure-records.ts";
import { readLocalFailureRecord } from "../../website/src/cli/commands/failure-record.ts";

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

test("an early desktop process exit leaves the displayed failure reference on disk", async t => {
  const dir = mkdtempSync(path.join(tmpdir(), "tovu-desktop-failure-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Use the desktop test pass's native loader so V8 coverage sees one transform for this source.
  const result = spawnSync(process.execPath, ["--import", "./apps/desktop/scripts/resolve-ts-ext.ts", "--input-type=module", "-e", `
    import { createTracker } from "@jini-ai/observability/node";
    import { bootInstalledDesktopFailureRecords } from "./apps/desktop/src/desktop-failure-records.ts";
    import { reportBootFailure } from "./apps/desktop/src/main/boot/boot-failure.ts";
    import { createTovuErrorReporter } from "./apps/website/src/server/runtime/composition/error-reporter.ts";
    const records = await bootInstalledDesktopFailureRecords({ payloadRoot: ".", dataDir: process.argv[1], enabled: true }, {
      load: () => import("./apps/website/src/server/runtime/composition/local-failure-records.ts"),
    });
    if (!records) throw new Error("Missing recorder");
    const reporter = createTovuErrorReporter({
      tracker: createTracker({ observability: records.port }), clock: { nowMs: Date.now },
      versions: { app: "test", jini: "test" }, logger: { error() {}, warn() {} },
    });
    await reportBootFailure({ error: new Error("Desktop fixture failed"), ports: {
      selftest: false, isUnattended: () => false, reporter,
      showError: ({ content }) => console.log(content), openSiteCount: () => 0,
      setExitCode: ({ code }) => { process.exitCode = code; },
      quit: () => { throw new Error("Unexpected graceful quit"); },
      exit: ({ code }) => process.exit(code), closeFailureRecords: records.close,
    } });
  `, dir], { cwd: fileURLToPath(new URL("../../..", import.meta.url)), encoding: "utf8" });
  assert.equal(result.status, 1, result.stderr);
  const errorId = result.stdout.match(/ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}/)?.[0];
  assert.ok(errorId, result.stderr);
  const found = await readLocalFailureRecord({ dir, errorId });
  assert.equal(found.outcome, "found");
  assert.equal(found.row?.operation, "desktop.boot");
  assert.match(found.row?.message ?? "", /Desktop fixture failed/);
});

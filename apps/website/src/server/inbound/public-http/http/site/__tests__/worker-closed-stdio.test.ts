import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

/**
 * Fd 0 is never closed inside the running Node process: its own threads could take the free number,
 * and libuv aborts the process when it later closes a descriptor in the stdio range. The first test
 * starts Node with stdin already closed; the second makes only the check of fd 0 answer as if it was lost.
 */
const RENDER_BOTH_ENGINES = `
  const { renderInWorkerSandbox } = await import(${JSON.stringify(new URL("../worker-sandbox.ts", import.meta.url).href)});
  const ctx = {
    siteTitle: "Detached fixture", route: "home", posts: [], products: [], themeName: "test",
    widgetRegions: {}, widgetInlineResolved: new Map(), mediaTransformVersions: new Map(),
    mediaAssetMetadata: new Map(), assignedTerms: [],
  };
  for (const [worker, label, disallowed, expected] of [
    ["liquid-worker", "Liquid", '{% include "leak" %}', /disallowed Liquid usage.*disallowed tag "include"/],
    ["handlebars-worker", "Handlebars", "{{> leak}}", /disallowed Handlebars usage.*disallowed partial "leak"/],
  ]) {
    assert.equal(await renderInWorkerSandbox({ workerBasename: worker, errorLabel: label, input: { source: "<h1>{{site.title}}</h1>", ctx } }), "<h1>Detached fixture</h1>");
    await assert.rejects(renderInWorkerSandbox({ workerBasename: worker, errorLabel: label, input: { source: disallowed, ctx } }), expected);
  }
`;

/** Runs one module script through the real TS loader in a process whose stdin is closed from the start. */
function runDetached({ script }: { script: string }): void {
  const result = spawnSync("/bin/sh", ["-c", 'exec "$0" "$@" <&-', process.execPath, "--import", "tsx", "--input-type=module", "--eval", script], {
    cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", timeout: 60_000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /closed stdin: verified/);
}

test("both theme engines render and enforce their allowlists in a process started with stdin closed", () => {
  runDetached({ script: `
    import assert from "node:assert/strict";
    ${RENDER_BOTH_ENGINES}
    console.log("closed stdin: verified");
  ` });
});

test("a process that lost fd 0 reserves it once, before the theme workers are compiled", () => {
  runDetached({ script: `
    import assert from "node:assert/strict";
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const { fstatSync, openSync, mkdtempSync } = fs;
    const steps = [];
    fs.fstatSync = (fd, ...rest) => {
      if (fd === 0) throw Object.assign(new Error("EBADF: bad file descriptor, fstat"), { code: "EBADF" });
      return fstatSync(fd, ...rest);
    };
    fs.openSync = (file, ...rest) => {
      if (file === "/dev/null") steps.push("reserve");
      return openSync(file, ...rest);
    };
    fs.mkdtempSync = (prefix, ...rest) => {
      if (String(prefix).includes("tovu-theme-workers-")) steps.push("compile");
      return mkdtempSync(prefix, ...rest);
    };
    syncBuiltinESMExports();
    ${RENDER_BOTH_ENGINES}
    assert.deepEqual(steps, ["reserve", "compile"]);
    console.log("closed stdin: verified");
  ` });
});

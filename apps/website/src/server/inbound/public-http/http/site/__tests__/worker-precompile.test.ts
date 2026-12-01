/** rr10a: concurrent TS-source renders share emitted JS and never bootstrap tsx in a worker. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

test("cold concurrent source renders compile both theme workers once and start plain JS with the product root", (t) => {
  // The writer investigation must cover module evaluation too: workers inherit cwd, but compilation
  // and preview rendering must never recreate a cwd-relative sites/tovu-dev/themes tree.
  const cwd = mkdtempSync(path.join(tmpdir(), "stalecard-worker-cwd-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  // A fresh parent makes this a cold-start race even when another suite already rendered.
  const script = `
    import assert from "node:assert/strict";
    import { readdirSync } from "node:fs";
    import path from "node:path";
    import { Worker } from "node:worker_threads";
    import { createNodeWorkerFactory } from ${JSON.stringify(import.meta.resolve("@jini-ai/sandbox/node-worker"))};
    import { renderInWorkerSandbox, resolveDefaultTimeoutMs } from ${JSON.stringify(new URL("../worker-sandbox.ts", import.meta.url).href)};
    import { resolveProductRoot } from ${JSON.stringify(new URL("../../../../../../platform/site-dir/product-root.ts", import.meta.url).href)};
    delete process.env.TOVU_THEME_RENDER_TIMEOUT_MS;
    assert.equal(resolveDefaultTimeoutMs(), 5000);
    const productRoot = resolveProductRoot({});
    const entries = [];
    const threads = new Set();
    const exits = [];
    const workerFactory = createNodeWorkerFactory({ env: {
      ...process.env, ESBUILD_BINARY_PATH: "/nonexistent/rr10a-worker-must-not-spawn-esbuild",
    } }, {
      createWorker: ({ entry, options }) => {
        assert.equal(options.eval, undefined, "no eval/tsx bootstrap");
        assert.deepEqual(options.execArgv, [], "no inherited TS loader");
        assert.equal(path.extname(entry), ".js");
        assert.equal(options.workerData.productRoot, productRoot);
        assert.notEqual(path.dirname(entry), path.resolve(${JSON.stringify(new URL("..", import.meta.url).pathname)}));
        entries.push(entry);
        const worker = new Worker(entry, options);
        exits.push(new Promise((resolve) => worker.once("exit", resolve)));
        threads.add(worker.threadId);
        return worker;
      },
    });
    const ctx = {
      siteTitle: "Precompiled fixture", route: "home", posts: [], products: [], themeName: "test",
      widgetRegions: {}, widgetInlineResolved: new Map(), mediaTransformVersions: new Map(),
      mediaAssetMetadata: new Map(), assignedTerms: [],
    };
    const render = ([worker, label]) => renderInWorkerSandbox({ workerBasename: worker, errorLabel: label, input: {
      source: "<h1>{{site.title}}</h1>", ctx,
    } }, { workerFactory });
    const engines = [["handlebars-worker", "Handlebars"], ["liquid-worker", "Liquid"]];
    for (let round = 0; round < 4; round++) {
      const html = await Promise.all(engines.map(render));
      assert.deepEqual(html, Array(2).fill("<h1>Precompiled fixture</h1>"));
      // Capacity is held through native teardown, not merely through the render reply.
      await Promise.all(exits);
    }
    assert.equal(entries.length, 8);
    assert.equal(threads.size, 8, "each render retains a fresh isolation boundary");
    const dirs = new Set(entries.map((entry) => path.dirname(entry)));
    assert.equal(dirs.size, 1, "both engines and concurrent/repeated calls share one build");
    assert.deepEqual(readdirSync([...dirs][0]).filter((file) => file.endsWith(".js")).sort(), ["handlebars-worker.js", "liquid-worker.js"]);
    console.log("precompiled workers: cold race, reuse, root and plain JS verified");
  `;
  const env = { ...process.env };
  // The cold parent runs outside the repository; tsx still needs the runner's JSX config.
  if (env.TSX_TSCONFIG_PATH) env.TSX_TSCONFIG_PATH = path.resolve(import.meta.dirname, "../../../../../../../../..", env.TSX_TSCONFIG_PATH);
  const result = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), "--input-type=module", "--eval", script], {
    cwd, env, encoding: "utf8", timeout: 60_000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /precompiled workers: cold race, reuse, root and plain JS verified/);
  assert.equal(existsSync(path.join(cwd, "sites")), false, "rr10a precompile/render leaves cwd site data untouched");
});

test("HTTP preparation compiles once before the first render, which reuses the prepared entries", () => {
  // A cold module and an injected compiler make the readiness ordering deterministic. This
  // subprocess performs no compilation and starts no native worker.
  const script = `
    import assert from "node:assert/strict";
    import { EventEmitter } from "node:events";
    import { mock } from "node:test";
    let releaseBuild;
    const held = new Promise(resolve => { releaseBuild = resolve; });
    let builds = 0;
    let signalBuild;
    const buildStarted = new Promise(resolve => { signalBuild = resolve; });
    mock.module("esbuild", { namedExports: { build: async () => { builds++; signalBuild(); await held; } } });
    const { prepareThemeRenderWorkers, renderInWorkerSandbox } = await import(${JSON.stringify(new URL("../worker-sandbox.ts", import.meta.url).href)});
    let prepared = false;
    const preparation = prepareThemeRenderWorkers({}, {}).then(() => { prepared = true; });
    await buildStarted;
    assert.equal(builds, 1, "boot starts the shared preparation before any render");
    assert.equal(prepared, false);
    releaseBuild();
    await preparation;
    const entries = [];
    const workerFactory = { spawn: ({ entry }) => {
      entries.push(entry);
      const events = new EventEmitter();
      setImmediate(() => events.emit("message", { ok: true, html: "ready" }));
      return {
        once: ({ event, listener }) => { events.once(event, value => listener(event === "message" ? { message: value } : event === "error" ? { error: value } : { code: value })); },
        terminate: async () => 0,
      };
    } };
    for (const workerBasename of ["liquid-worker", "handlebars-worker"]) {
      assert.equal(await renderInWorkerSandbox({ workerBasename, errorLabel: workerBasename, input: { source: "", ctx: {} } }, { workerFactory }), "ready");
    }
    assert.equal(builds, 1, "neither first request starts another compiler");
    assert.equal(path.dirname(entries[0]), path.dirname(entries[1]));
    console.log("HTTP preparation reused by both theme engines");
  `;
  const result = spawnSync(process.execPath, ["--experimental-test-module-mocks", "--import", import.meta.resolve("tsx"), "--input-type=module", "--eval", `import path from "node:path";\n${script}`], {
    encoding: "utf8", timeout: 30_000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /HTTP preparation reused by both theme engines/);
});

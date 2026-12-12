import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { PassThrough } from "node:stream";
import { finishDevStartup, waitForDevApi, observeDevApiAttachment, classifyChildExit } from "../dev.mjs";

test("the dev entrypoint gates its admin startup through the API readiness result", () => {
  const source = fs.readFileSync(new URL("../dev.mjs", import.meta.url), "utf8");
  assert.match(source, /await finishDevStartup\(\{ apiPort: API_PORT,.*\bchild\b/);
  assert.match(source, /waitForReady: \(\{ child \}\) => waitForDevApi\(\{ apiPort: API_PORT, scheme, child \}/);
  assert.equal(source.includes("starting the admin anyway"), false);
});

test("a failed API boot never announces success or leaves admin Vite running", async () => {
  const events = [];
  const ready = await finishDevStartup({ apiPort: 3002, vitePort: 5175, scheme: "http" }, {
    waitForReady: async () => false, isShuttingDown: () => false,
    log: message => events.push(message), warn: message => events.push(message),
    stop: code => events.push(code), startAdmin: () => events.push("Vite started"),
  });
  assert.equal(ready, false);
  assert.equal(events.at(-1), 1);
  assert.match(events[0], /API did not become ready/);
  assert.equal(events.some(event => String(event).includes("API is up")), false);
  assert.equal(events.includes("Vite started"), false);
});

test("admin Vite starts and success is announced only after API readiness", async () => {
  const events = [];
  assert.equal(await finishDevStartup({ apiPort: 3002, vitePort: 5175, scheme: "https" }, {
    waitForReady: async () => { events.push("ready"); return true; }, isShuttingDown: () => false,
    log: message => events.push(message), stop: () => events.push("stopped"),
    startAdmin: input => events.push(input),
  }), true);
  assert.equal(events[0], "ready");
  assert.match(events[1], /API is up.*https:\/\/localhost:3002\/admin\//);
  assert.deepEqual(events[2], { apiPort: 3002, vitePort: 5175, apiScheme: "https", extraCaCerts: undefined });
});

test("an API that exits during readiness cannot start admin Vite", async () => {
  assert.equal(await finishDevStartup({ apiPort: 3002, vitePort: 5175, scheme: "http" }, {
    waitForReady: async () => true, isShuttingDown: () => true,
    log: () => assert.fail("must not announce success"), startAdmin: () => assert.fail("must not start Vite"),
  }), false);
});

test("an API child that exits during a pending probe stops the stack immediately", async () => {
  const child = Object.assign(new EventEmitter(), { pid: 123, exitCode: null, signalCode: null });
  const input = { apiPort: 3002, vitePort: 5175, scheme: "http", child };
  const probe = Promise.withResolvers();
  const events = [];
  const startup = finishDevStartup(input, {
    waitForReady: (required, options) => waitForDevApi(required, { ...options,
      probe: () => probe.promise,
      wait: async ({ url }, options) => {
        if (!await options.probe({ url, timeoutMs: 1500 })) throw new Error("not ready");
      },
    }),
    isShuttingDown: () => false, warn: line => events.push(line), stop: code => events.push(code),
    startAdmin: () => events.push("Vite started"), log: line => events.push(line),
  });
  child.exitCode = 7;
  child.emit("exit", 7, null);
  try {
    assert.equal(await Promise.race([startup, new Promise(resolve => setImmediate(() => resolve("still waiting")))]), false);
    assert.match(events[0], /API exited before it was ready.*code 7/);
    assert.deepEqual(events.slice(1), [7]);
  } finally {
    probe.resolve(true);
    await startup;
  }
  assert.deepEqual(events.slice(1), [7], "a late 200 must not start Vite after exit");
});

test("a bound API socket cannot announce readiness until readyz accepts the configured TLS leaf", async () => {
  const calls = [];
  const certificate = Buffer.from("configured leaf");
  const ready = await waitForDevApi({ apiPort: 3002, scheme: "https" }, { certificate, env: {},
    wait: async ({ url }, options) => {
      assert.equal(url, "https://127.0.0.1:3002/readyz");
      assert.equal(options.timeoutMs, 300_000);
      assert.equal(await options.probe({ url, timeoutMs: 2000 }), false);
      assert.equal(await options.probe({ url, timeoutMs: 50 }), true);
      return true;
    },
    probe: async (required, optional) => { calls.push({ required, optional }); return calls.length === 2; },
  });
  assert.equal(ready, true);
  assert.deepEqual(calls.map(call => call.optional), [
    { certificate, servername: "localhost", timeoutMs: 1500 },
    { certificate, servername: "localhost", timeoutMs: 50 },
  ]);
});

test("failed HTTP readiness returns false to the dev stack shutdown owner", async () => {
  assert.equal(await waitForDevApi({ apiPort: 3002, scheme: "http" }, {
    wait: async () => { throw new Error("timed out waiting for readyz"); },
  }), false);
});

test("an API that binds before boot completes must answer readyz successfully before dev reports success", async t => {
  const paths = [];
  const server = createServer((request, response) => {
    paths.push(request.url);
    if (paths.length === 1) response.writeHead(503).end("Server is starting");
    else response.writeHead(200).end();
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  assert.equal(await waitForDevApi({ apiPort: server.address().port, scheme: "http" }), true);
  assert.deepEqual(paths, ["/readyz", "/readyz"]);
});


test("a split attachment line adopts only the launched site's verified lease", async () => {
  const stdout = new PassThrough();
  const record = { pid: 123, port: 4328, scheme: "https", app: "Desktop", token: "owner" };
  const adopted = [], reads = [];
  observeDevApiAttachment({ stdout, dir: "/sites/alpha" }, {
    readRunning: ({ dir }) => { reads.push(dir); return record; },
    adopt: input => adopted.push(input), mirror: new PassThrough(),
  });
  stdout.write("Using the site already run");
  assert.deepEqual(adopted, []);
  stdout.end("ning in Desktop: https://localhost:4328/admin/\n");
  assert.deepEqual(reads, ["/sites/alpha"]);
  assert.deepEqual(adopted, [{ dir: "/sites/alpha", record }]);
  assert.equal(classifyChildExit({ shuttingDown: false, planned: false, code: 0, attached: true }), "attached");
  assert.equal(classifyChildExit({ shuttingDown: false, planned: false, code: 1, attached: true }), "crash");
  assert.equal(classifyChildExit({ shuttingDown: false, planned: false, code: 0, attached: false }), "crash");
});

test("a URL line without a lease for the selected site cannot attach to a different site or foreign process", () => {
  const stdout = new PassThrough();
  observeDevApiAttachment({ stdout, dir: "/sites/alpha" }, {
    readRunning: () => null, adopt: () => assert.fail("no verified owner"), mirror: new PassThrough(),
  });
  stdout.end("Using the site already running in Web: http://localhost:4328/admin/\n");
});

test("readiness follows an attached site's address and startup continues without a second admin", async () => {
  const record = { pid: 123, port: 4328, scheme: "https", app: "Desktop", token: "owner" };
  const child = Object.assign(new EventEmitter(), { pid: 456, exitCode: null, signalCode: null });
  let attached;
  const readAttachment = () => attached;
  const probed = [], lines = [];
  assert.equal(await waitForDevApi({ apiPort: 4327, scheme: "http", child }, {
    readAttachment, wait: async ({ url }, options) => {
      child.exitCode = 0;
      child.emit("exit", 0, null);
      attached = record;
      child.emit("close", 0, null);
      assert.equal(await options.probe({ url, timeoutMs: 100 }), true);
    },
    probe: async ({ url }) => { probed.push(url); return true; },
  }), true);
  assert.deepEqual(probed, ["https://127.0.0.1:4328/readyz"]);
  assert.equal(await finishDevStartup({ apiPort: 4327, vitePort: 5327, scheme: "http" }, {
    waitForReady: async () => true, readAttachment, isShuttingDown: () => false,
    log: line => lines.push(line), stop: () => assert.fail("attachment is success"),
    startAdmin: () => assert.fail("the running site already serves its admin"),
  }), true);
  assert.match(lines.join("\n"), /https:\/\/localhost:4328\/admin\//);
});


test("public LAN dev starts without an admin Vite child", async () => {
  const lines = [];
  assert.equal(await finishDevStartup({
    apiPort: 4327, vitePort: 5327, scheme: "http", localAdmin: false,
  }, {
    waitForReady: async () => true, readAttachment: () => null, isShuttingDown: () => false,
    log: line => lines.push(line), stop: () => assert.fail("the public site is ready"),
    startAdmin: () => assert.fail("LAN dev does not run the admin"),
  }), true);
  assert.match(lines.join("\n"), /public site ready on port 4327/);
});

test("an unreadable selected-site lease refuses attachment with a recovery step", () => {
  const stdout = new PassThrough(), warnings = [];
  observeDevApiAttachment({ stdout, dir: "/sites/alpha" }, {
    readRunning: () => { throw new Error("fixture invalid record"); },
    adopt: () => assert.fail("invalid ownership cannot attach"), mirror: new PassThrough(),
    warn: line => warnings.push(line),
  });
  stdout.end("Using the site already running in Web: http://localhost:4328/admin/\n");
  assert.match(warnings.join("\n"), /could not verify.*selected site's running record/);
  assert.match(warnings.join("\n"), /Stop it in the other Tovu app.*npm run dev/);
});

test("an attachment still starting cannot probe the requested port or report success early", async () => {
  let record = { app: "Desktop", scheme: "http", port: 0 };
  const probed = [];
  assert.equal(await waitForDevApi({ apiPort: 4327, scheme: "http" }, {
    readAttachment: () => record,
    wait: async ({ url }, options) => {
      assert.equal(await options.probe({ url, timeoutMs: 100 }), false);
      assert.deepEqual(probed, []);
      record = { ...record, port: 4328 };
      assert.equal(await options.probe({ url, timeoutMs: 100 }), true);
    },
    probe: async ({ url }) => { probed.push(url); return true; },
  }), true);
  assert.deepEqual(probed, ["http://127.0.0.1:4328/readyz"]);
});

for (const [raw, expected] of [[undefined, 300_000], ['360000', 300_000], ['240000', 240_000], ['1', 1],
  ['', 300_000], ['-1', 300_000], ['Infinity', 300_000], ['2.5', 300_000], ['oops', 300_000]]) {
  test(`dev readiness timeout validates ${raw}`, async () => {
    let actual;
    await waitForDevApi({ apiPort: 3002, scheme: 'http' }, {
      env: { TOVU_DEV_READY_TIMEOUT_MS: raw },
      wait: async (_required, options) => { actual = options.timeoutMs; },
    });
    assert.equal(actual, expected);
  });
}

test('a live API that still answers 503 past 90 seconds eventually starts Vite and prints one cold-boot notice', async t => {
  let elapsed = 0;
  const events = [];
  const server = createServer((_request, response) => {
    if (elapsed < 240_000) response.writeHead(503).end('Server is starting');
    else response.writeHead(200).end();
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const child = Object.assign(new EventEmitter(), { pid: 123, exitCode: null, signalCode: null });
  const ready = await finishDevStartup({ apiPort: server.address().port, vitePort: 5175, scheme: 'http', child }, {
    waitForReady: (required, options) => waitForDevApi(required, { ...options,
      env: {}, now: () => elapsed,
      wait: async ({ url }, options) => {
        for (elapsed of [0, 10_000, 30_000, 72_000, 90_000, 95_000, 240_000]) {
          if (elapsed >= options.timeoutMs) throw new Error('timed out waiting for readyz');
          if (await options.probe({ url, timeoutMs: 1500 })) return;
        }
        assert.fail('API should become ready');
      },
    }),
    isShuttingDown: () => false, log: message => events.push([elapsed, message]),
    stop: code => events.push([elapsed, code]), startAdmin: () => events.push([elapsed, 'Vite started']),
  });
  assert.equal(ready, true);
  assert.deepEqual(events.map(([time]) => time), [30_000, 240_000, 240_000]);
  assert.match(events[0][1], /first boot after an update can take a few minutes/i);
  assert.match(events[1][1], /API is up/);
  assert.equal(events[2][1], 'Vite started');
});

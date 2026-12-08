import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const exec = promisify(execFile);
const failure = "injected composition import failure after listening";
const preload = `data:text/javascript,${encodeURIComponent(`
  import { registerHooks } from "node:module";
  registerHooks({ resolve(specifier, context, nextResolve) {
    if (specifier === "../runtime/composition/app.js") throw new Error(${JSON.stringify(failure)});
    return nextResolve(specifier, context);
  } });
`)}`;

// Both route suites previously held their stand-in daemon in a setup promise. A dynamic import
// rejection meant the process still owned a listening socket after every test had reported failure.
for (const [file, firstTest] of [
  ["admin-mcp-ui-tool-calls-route.test.ts", "requires an admin session"],
  ["assistant-ag-ui-routes.test.ts", "the route is session-gated"],
]) {
  test(`${file}: a failed composition import reaches process exit`, async () => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    await assert.rejects(exec(process.execPath, ["--import", "tsx", "--import", preload, "--test", "--test-isolation=none",
      `--test-name-pattern=${firstTest}`, path.join(import.meta.dirname, file)], { env, timeout: 25_000 }), (error: unknown) => {
      const child = error as { code?: unknown; killed?: boolean; stdout?: string; stderr?: string };
      assert.equal(child.killed, false, `${file} kept its daemon listener alive after the import failed`);
      assert.equal(child.code, 1);
      assert.match(`${child.stdout ?? ""}\n${child.stderr ?? ""}`, new RegExp(failure));
      return true;
    });
  });
}

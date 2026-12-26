import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createAgentRuntimeBindings, createNativeAgentRuntime } from "@jini-ai/agent-runtime";
import { codexSessionStoreDirectory } from "../agent-daemon-scope-runtime.js";
import { daemonInitializer, evaluateDaemonExpression, statementsFor } from "./helpers/daemon-source.js";

type Bindings = ReturnType<typeof createAgentRuntimeBindings>;

test("a site's Codex store is ops/codex-state beside its databases", () => {
  const contentDbPath = join(tmpdir(), "site-a", "data.nosync", "content.db");
  assert.equal(codexSessionStoreDirectory({ contentDbPath }), join(tmpdir(), "site-a", "data.nosync", "ops", "codex-state"));
  assert.notEqual(
    codexSessionStoreDirectory({ contentDbPath }),
    codexSessionStoreDirectory({ contentDbPath: join(tmpdir(), "site-b", "data.nosync", "content.db") }),
    "one daemon hosts several sites, so each needs its own store",
  );
});

test("the daemon scope derives the store from the site's database and hands it to the executor", () => {
  const contentDbPath = join(tmpdir(), "site-wired", "data.nosync", "content.db");
  const scope = statementsFor("agent-daemon-scope.ts", "createSiteScope.try");
  const dir = evaluateDaemonExpression<string>(daemonInitializer("codexSessionStoreDir", scope), {
    codexSessionStoreDirectory, routeDeps: { siteStoragePaths: { contentDbPath } },
  });
  assert.equal(dir, join(tmpdir(), "site-wired", "data.nosync", "ops", "codex-state"));
  const executorCall = scope.map(statement => statement.getText(statement.getSourceFile())).find(text => text.includes("= createScopeAgentExecutor("));
  assert.match(executorCall ?? "", /createScopeAgentExecutor\(\{[^}]*\bcodexSessionStoreDir\b/);
});

/** The daemon's real `agentRuntime` binding, built over a real native runtime. Only file reads and writes of the staged config are fake. */
function daemonBindings({ nativeHome, store }: { nativeHome: string; store: string }): { bindings: Bindings; hostEnv: NodeJS.ProcessEnv } {
  const assistantRuntime = createNativeAgentRuntime({ env: { PATH: process.env.PATH ?? "", HOME: nativeHome, CODEX_HOME: nativeHome } });
  const expression = daemonInitializer("agentRuntime", statementsFor("agent-daemon-scope-runtime.ts", "createScopeAgentExecutor"));
  const bindings = evaluateDaemonExpression<Bindings>(expression, { createAgentRuntimeBindings, assistantRuntime, codexSessionStoreDir: store });
  return { bindings, hostEnv: assistantRuntime.hostEnv };
}

// Regression: with no app-private store, Jini refuses every Codex turn that carries a resume id, so a second chat message failed.
test("the daemon's runtime stages a resumed Codex turn from the site's private store", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tovu-daemon-codex-store-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const nativeHome = join(root, "native-codex");
  await mkdir(nativeHome);
  const store = codexSessionStoreDirectory({ contentDbPath: join(root, "site", "data.nosync", "content.db") });
  const { bindings, hostEnv } = daemonBindings({ nativeHome, store });
  const def = bindings.defs.get({ id: "codex" });
  assert.ok(def, "the daemon exposes the requested tool definition");
  const writes = new Map<string, string>();
  const { mcpHome } = bindings.strategies.for({ def });
  assert.ok(mcpHome, "Codex declares a staged home");
  const staged = await mcpHome.stage({
    runId: "resume-turn", resumeSessionId: "thread-from-first-turn", hostEnv,
    io: { readFile: async () => "", writeFile: async ({ path, content }) => { writes.set(path, content); } },
  });
  assert.equal(staged.kind, "staged", staged.kind === "refused" ? staged.message : "");
  if (staged.kind !== "staged") return;
  assert.ok(staged.home.path.startsWith(join(resolve(store), "run-homes")), staged.home.path);
  assert.match(writes.get(join(staged.home.path, "config.toml")) ?? "", /^sqlite_home\s*=.*codex-state/m);
  // Jini creates the store lazily and owner-only, because it holds chat transcripts.
  if (process.platform !== "win32") assert.equal((await stat(store)).mode & 0o077, 0);
  await staged.home.cleanup();
});

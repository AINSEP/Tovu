import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");

// The consumers only match a marked result when they hold the same instance, so the scope must create it once.
test("one delegated-result correlation is created and reaches the lifecycle, executor and routes", () => {
  const scope = read("agent-daemon-scope.ts");
  assert.equal(scope.match(/createDelegatedResultCorrelation\(/g)?.length, 1);
  assert.match(scope, /createRunLifecycle\(\{ eventLog \}, \{[^}]*delegatedResultCorrelation,/);
  assert.match(scope, /createScopeAgentExecutor\(\{\s*lifecycle[^}]*delegatedResultCorrelation/);
  assert.match(scope, /createScopeApp\(\{[^}]*delegatedResultCorrelation, toolResultMediaStore \}\)/);
  assert.match(read("agent-daemon-scope-runtime.ts"), /promptAugmenter: assistantPromptAugmenter,\s*delegatedResultCorrelation,/);
  assert.match(read("agent-daemon-scope-http.ts"), /resolvePrincipal,\s*delegatedResultCorrelation,\s*toolRegistry/);
});

// maxBytesPerRun/maxTotalBytes drop output the finalizer re-reads without a cursor, so they stay unset.
test("the event log keeps its byte budgets off", () => {
  assert.match(read("agent-daemon-scope.ts"), /createInMemoryEventLog\(\{\}\)/);
});
